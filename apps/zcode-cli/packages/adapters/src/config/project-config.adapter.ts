import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { McpServerConfig, RuntimeConfigPatch } from "@zcode/contracts";
import {
  createWorkspaceHookSourceInput,
  discoverWorkspaceHookConfigPaths,
  workspaceHooksConfigSchema,
  type WorkspaceHookSourceInput,
} from "@zcode/shared/workspace-hook-discovery";
import { loadFileConfig, type LoadedConfig } from "./file-config.adapter.js";
import { parseMcpServersConfigFileWithDiagnostics } from "./schema.js";

const CURRENT_DIRECTORY = ".";

export interface ProjectConfigFile extends LoadedConfig {
  baseDir: string;
  hookCandidate?: WorkspaceHookSourceInput;
  /**
   * 项目 `plugins.dirs` 解析成的绝对目录，只是待信任候选，不在 config 里。
   * 插件发现按用户域信任记录逐个准入（docs/plugins/workspace-plugin-dir-trust.md）。
   */
  pluginDirCandidates?: string[];
}

export interface ProjectConfigDiscovery {
  files: ProjectConfigFile[];
  diagnostics: LoadedConfig["diagnostics"];
  hookCandidates: WorkspaceHookSourceInput[];
  loaded: boolean;
  paths: string[];
  mcpServerNames: string[];
}

export function loadProjectConfigs(
  workingDirectory?: string,
  explicitProjectConfigPath?: string,
): ProjectConfigDiscovery {
  const resolvedWorkingDirectory = resolve(workingDirectory ?? process.cwd());
  const files = discoverWorkspaceHookConfigPaths({
    workingDirectory: resolvedWorkingDirectory,
    ...(explicitProjectConfigPath ? { explicitProjectConfigPath } : {}),
  }).map((ref, discoveryOrder) =>
    loadProjectConfigFile(ref.path, {
      discoveryOrder,
      explicitProjectConfig: ref.explicitProjectConfig,
      workingDirectory: resolvedWorkingDirectory,
    }),
  );

  return summarizeProjectConfigs(files);
}

export function loadProjectConfigFile(
  path: string,
  options: {
    discoveryOrder?: number;
    explicitProjectConfig?: boolean;
    workingDirectory?: string;
  } = {},
): ProjectConfigFile {
  const result = loadFileConfig(path, { scope: "project" });
  const baseDir = getProjectConfigBaseDir(result.path);
  const diagnostics = [...result.diagnostics];
  const hooks = result.loaded ? result.config.hooks : undefined;
  const pluginDirCandidates = result.loaded
    ? (result.config.plugins?.dirs ?? []).map((dir) =>
        isAbsolute(dir) ? resolve(dir) : resolve(baseDir, dir),
      )
    : [];

  if (hooks) {
    diagnostics.push({
      code: "config_project_hooks_pending_trust",
      filePath: result.path,
      message: "Project hooks are pending workspace trust and remain blocked",
      path: "hooks",
      severity: "warning",
    });
  }

  return {
    baseDir,
    config: result.loaded ? normalizeProjectConfig(result.config, baseDir) : {},
    diagnostics,
    ...(hooks
      ? {
          hookCandidate: createWorkspaceHookSourceInput({
            path: result.path,
            workingDirectory: resolve(options.workingDirectory ?? baseDir),
            // hooks 字段已由 loadFileConfig 经 ZCodeConfigFileSchema（shared 单源
            // schema）完成运行时校验；这里的 parse 仅做类型桥接——HooksRuntimeConfigPatch
            // 与 WorkspaceHooksConfig 是两个领域类型（执行 side vs 配置 side，字段语义有
            // 微差），不共享 TS 结构。禁止改成 as 断言绕过校验。
            hooks: workspaceHooksConfigSchema.parse(hooks),
            discoveryOrder: options.discoveryOrder ?? 0,
            explicitProjectConfig: options.explicitProjectConfig,
          }),
        }
      : {}),
    loaded: result.loaded,
    path: result.path,
    ...(pluginDirCandidates.length > 0 ? { pluginDirCandidates } : {}),
    ...(result.pendingVisualizeMigration ? { pendingVisualizeMigration: true } : {}),
  };
}

export function summarizeProjectConfigs(files: ProjectConfigFile[]): ProjectConfigDiscovery {
  const loadedFiles = files.filter((file) => file.loaded);
  const mcpServerNames = new Set<string>();

  for (const file of loadedFiles) {
    for (const name of Object.keys(file.config.mcp?.servers ?? {})) {
      mcpServerNames.add(name);
    }
  }

  return {
    diagnostics: files.flatMap((file) => file.diagnostics),
    files: loadedFiles,
    hookCandidates: loadedFiles.flatMap((file) => (file.hookCandidate ? [file.hookCandidate] : [])),
    loaded: loadedFiles.length > 0,
    paths: loadedFiles.map((file) => file.path),
    mcpServerNames: [...mcpServerNames],
  };
}

export function getProjectConfigBaseDir(path: string): string {
  const configDirectory = dirname(path);
  return basename(configDirectory) === ".agents" ? dirname(configDirectory) : configDirectory;
}

/** 仅读取 `<workspace>/.agents/mcp.json` 作为项目级 MCP 声明来源。 */
export function loadProjectMcpConfigFile(workingDirectory: string): ProjectConfigFile {
  const baseDir = resolve(workingDirectory);
  const path = join(baseDir, ".agents", "mcp.json");
  if (!existsSync(path)) {
    return {
      baseDir,
      config: {},
      diagnostics: [],
      loaded: false,
      path,
    };
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
    const result = parseMcpServersConfigFileWithDiagnostics(parsed, path);
    const config = result.config.mcp?.servers
      ? {
          ...result.config,
          mcp: {
            ...result.config.mcp,
            servers: normalizeProjectMcpServers(result.config.mcp.servers, baseDir),
          },
        }
      : result.config;
    return {
      baseDir,
      config,
      diagnostics: result.diagnostics,
      loaded: true,
      path,
    };
  } catch (error) {
    return {
      baseDir,
      config: {},
      diagnostics: [
        {
          code: "config_file_invalid",
          filePath: path,
          message: error instanceof Error ? error.message : "Unable to parse MCP config file.",
          severity: "error",
        },
      ],
      loaded: false,
      path,
    };
  }
}

export function normalizeProjectConfig(
  config: RuntimeConfigPatch,
  _baseDir: string,
): RuntimeConfigPatch {
  const normalized: RuntimeConfigPatch = config.hooks
    ? (() => {
        const { hooks: _hooks, ...safeConfig } = config;
        // Project Hook declarations are retained only in the immutable candidate side-channel.
        // The executable RuntimeConfigPatch remains hook-free until a later admission phase.
        return safeConfig;
      })()
    : { ...config };

  if (normalized.plugins?.dirs) {
    // 工作区目录插件曾绕过用户安装直接注册 Hook/MCP；项目目录只作为待信任候选
    // （ProjectConfigFile.pluginDirCandidates），可执行配置里永远没有项目插件根目录。
    const { dirs: _dirs, ...plugins } = normalized.plugins;
    normalized.plugins = plugins;
  }

  if (normalized.mcp?.servers !== undefined) {
    // 项目级 MCP 单一真源为 <workspace>/.agents/mcp.json，项目配置文件中的内联声明一律忽略。
    const { servers: _servers, ...mcp } = normalized.mcp;
    if (Object.keys(mcp).length > 0) normalized.mcp = mcp;
    else delete normalized.mcp;
  }

  return normalized;
}

function normalizeProjectMcpServers(
  servers: Record<string, McpServerConfig>,
  baseDir: string,
): Record<string, McpServerConfig> {
  return Object.fromEntries(
    Object.entries(servers).map(([name, server]) => [
      name,
      normalizeProjectMcpServer(server, baseDir),
    ]),
  );
}

export function normalizeProjectMcpServer(
  server: McpServerConfig,
  baseDir: string,
): McpServerConfig {
  if (server.type !== "stdio") return server;

  const cwd = server.cwd ?? CURRENT_DIRECTORY;
  return {
    ...server,
    cwd: isAbsolute(cwd) ? cwd : resolve(baseDir, cwd),
  };
}
