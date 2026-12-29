import { lstat, mkdir, readFile, readdir } from "node:fs/promises";
import { isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { DATA_PORTABILITY_UNSAFE_PATH, type DataPortabilityConflictStrategy } from "@zcode/shared";
import { readJsonObjectFileForUpdate, writeFileAtomically } from "#src/fs/atomicFileUtils.js";
import { DataPortabilityError } from "./errors.js";

const REMOVED_OFFICIAL_PLUGIN_NAMES = new Set([
  "zcode-site",
  "zcode-site-plugin",
  "image-search",
  "image-search-plugin",
]);

const EXCLUDED_PLUGIN_RUNTIME_DIRS = new Set(["data", "cache"]);
const AGENT_ASSET_DIRS = ["skills", "commands", "agents"] as const;

export type AssetCollectionKind = "agentAssets" | "memories";

export interface AssetMergeSummary {
  willAdd: number;
  willSkip: number;
  willOverwrite: number;
  addedPaths: string[];
  skippedPaths: string[];
  overwrittenPaths: string[];
  warnings: string[];
}

export interface CliConfigMergeResult {
  merged: Record<string, unknown>;
  willAdd: number;
  willSkip: number;
  willOverwrite: number;
  filteredPluginIds: string[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cloneJson<T>(value: T): T {
  return structuredClone(value);
}

function isNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

/**
 * 识别已从 Harnex 移除的官方插件 ID（含 `@marketplace` 后缀及 `-plugin` 变体）。
 */
export function isRemovedOfficialPluginId(pluginId: string): boolean {
  const normalized = pluginId.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  const atIndex = normalized.indexOf("@");
  const baseName = atIndex >= 0 ? normalized.slice(0, atIndex) : normalized;
  return REMOVED_OFFICIAL_PLUGIN_NAMES.has(baseName);
}

function ensureSafeRelativePathWithinRoot(rootDir: string, relPosixPath: string): string {
  const resolvedRoot = resolve(rootDir);
  const parts = relPosixPath.split("/");
  if (
    relPosixPath.length === 0 ||
    relPosixPath.includes("\0") ||
    relPosixPath.includes("\\") ||
    parts.some((part) => !part || part === "." || part === "..")
  ) {
    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      `Unsafe relative asset path: ${relPosixPath}`,
    );
  }
  const resolvedTarget = resolve(resolvedRoot, ...parts);
  const rel = relative(resolvedRoot, resolvedTarget);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      `Asset path escapes root directory: ${relPosixPath}`,
    );
  }
  return resolvedTarget;
}

async function assertNoSymlinkChain(rootDir: string, relPosixPath: string): Promise<void> {
  const resolvedRoot = resolve(rootDir);
  try {
    const rootInfo = await lstat(resolvedRoot);
    if (rootInfo.isSymbolicLink()) {
      throw new DataPortabilityError(
        DATA_PORTABILITY_UNSAFE_PATH,
        `Refusing symlink root directory: ${resolvedRoot}`,
      );
    }
  } catch (error) {
    if (isNotFoundError(error)) {
      return;
    }
    throw error;
  }

  let current = resolvedRoot;
  for (const part of relPosixPath.split("/")) {
    current = join(current, part);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink()) {
        throw new DataPortabilityError(
          DATA_PORTABILITY_UNSAFE_PATH,
          `Refusing symlink path: ${current}`,
        );
      }
    } catch (error) {
      if (isNotFoundError(error)) {
        return;
      }
      throw error;
    }
  }
}

async function collectDirectoryFilesSafe(
  rootDir: string,
  baseRelativePosix: string,
  options?: { excludePluginRuntimeDirs?: boolean },
): Promise<string[]> {
  const absDir = ensureSafeRelativePathWithinRoot(rootDir, baseRelativePosix);
  await assertNoSymlinkChain(rootDir, baseRelativePosix);

  let dirInfo;
  try {
    dirInfo = await lstat(absDir);
  } catch (error) {
    if (isNotFoundError(error)) {
      return [];
    }
    throw error;
  }
  if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) {
    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      `Asset directory must be a regular directory: ${absDir}`,
    );
  }

  const collected: string[] = [];
  const walk = async (
    currentAbs: string,
    currentRelPosix: string,
    depth: number,
  ): Promise<void> => {
    const entries = await readdir(currentAbs);
    entries.sort();
    for (const name of entries) {
      if (
        options?.excludePluginRuntimeDirs &&
        (depth === 0 || depth === 1) &&
        EXCLUDED_PLUGIN_RUNTIME_DIRS.has(name)
      ) {
        continue;
      }
      const nextAbs = join(currentAbs, name);
      const nextRel = posix.join(currentRelPosix, name);
      const info = await lstat(nextAbs);
      if (info.isSymbolicLink()) {
        throw new DataPortabilityError(
          DATA_PORTABILITY_UNSAFE_PATH,
          `Refusing symlink in data portability path: ${nextAbs}`,
        );
      }
      if (info.isDirectory()) {
        await walk(nextAbs, nextRel, depth + 1);
      } else if (info.isFile()) {
        collected.push(nextRel);
      } else {
        throw new DataPortabilityError(
          DATA_PORTABILITY_UNSAFE_PATH,
          `Refusing special file in data portability path: ${nextAbs}`,
        );
      }
    }
  };

  await walk(absDir, baseRelativePosix, 0);
  return collected;
}

/**
 * 枚举 `agentAssets`（不含 `cli/config.json`，由专用合并函数处理）或 `memories` 下的安全相对文件路径。
 * 全程执行 `lstat`，遇到任意符号链接即抛出 `DATA_PORTABILITY_UNSAFE_PATH`。
 */
export async function collectPortableAssetFiles(
  dataRootDir: string,
  kind: AssetCollectionKind,
): Promise<string[]> {
  const resolvedRoot = resolve(dataRootDir);
  try {
    const rootInfo = await lstat(resolvedRoot);
    if (rootInfo.isSymbolicLink()) {
      throw new DataPortabilityError(
        DATA_PORTABILITY_UNSAFE_PATH,
        `Refusing symlink data root directory: ${resolvedRoot}`,
      );
    }
  } catch (error) {
    if (isNotFoundError(error)) {
      return [];
    }
    throw error;
  }

  if (kind === "agentAssets") {
    const files: string[] = [];
    const agentsMdAbs = ensureSafeRelativePathWithinRoot(resolvedRoot, "AGENTS.md");
    try {
      const info = await lstat(agentsMdAbs);
      if (info.isSymbolicLink() || !info.isFile()) {
        throw new DataPortabilityError(
          DATA_PORTABILITY_UNSAFE_PATH,
          `Refusing non-regular AGENTS.md: ${agentsMdAbs}`,
        );
      }
      files.push("AGENTS.md");
    } catch (error) {
      if (!isNotFoundError(error)) {
        throw error;
      }
    }
    for (const dirName of AGENT_ASSET_DIRS) {
      files.push(...(await collectDirectoryFilesSafe(resolvedRoot, dirName)));
    }
    files.push(
      ...(await collectDirectoryFilesSafe(resolvedRoot, "cli/plugins", {
        excludePluginRuntimeDirs: true,
      })),
    );
    return files.sort();
  }

  const projectsRel = "cli/memories/projects";
  const projectsAbs = ensureSafeRelativePathWithinRoot(resolvedRoot, projectsRel);
  await assertNoSymlinkChain(resolvedRoot, projectsRel);
  let projectsEntries: string[];
  try {
    const info = await lstat(projectsAbs);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new DataPortabilityError(
        DATA_PORTABILITY_UNSAFE_PATH,
        `Project memories root must be a regular directory: ${projectsAbs}`,
      );
    }
    projectsEntries = (await readdir(projectsAbs)).sort();
  } catch (error) {
    if (isNotFoundError(error)) {
      return [];
    }
    throw error;
  }

  const files: string[] = [];
  for (const workspaceDir of projectsEntries) {
    const workspaceRel = posix.join(projectsRel, workspaceDir);
    const workspaceAbs = ensureSafeRelativePathWithinRoot(resolvedRoot, workspaceRel);
    const workspaceInfo = await lstat(workspaceAbs);
    if (workspaceInfo.isSymbolicLink()) {
      throw new DataPortabilityError(
        DATA_PORTABILITY_UNSAFE_PATH,
        `Refusing symlink memory workspace directory: ${workspaceAbs}`,
      );
    }
    if (!workspaceInfo.isDirectory()) {
      continue;
    }

    const indexRel = posix.join(workspaceRel, "MEMORY.md");
    const indexAbs = ensureSafeRelativePathWithinRoot(resolvedRoot, indexRel);
    try {
      const indexInfo = await lstat(indexAbs);
      if (indexInfo.isSymbolicLink()) {
        throw new DataPortabilityError(
          DATA_PORTABILITY_UNSAFE_PATH,
          `Refusing symlink memory file: ${indexAbs}`,
        );
      }
      if (indexInfo.isFile()) {
        files.push(indexRel);
      }
    } catch (error) {
      if (!isNotFoundError(error)) {
        throw error;
      }
    }

    const memoryDirRel = posix.join(workspaceRel, "memory");
    const memoryDirAbs = ensureSafeRelativePathWithinRoot(resolvedRoot, memoryDirRel);
    let memoryEntries: string[];
    try {
      const memoryDirInfo = await lstat(memoryDirAbs);
      if (memoryDirInfo.isSymbolicLink()) {
        throw new DataPortabilityError(
          DATA_PORTABILITY_UNSAFE_PATH,
          `Refusing symlink memory directory: ${memoryDirAbs}`,
        );
      }
      if (!memoryDirInfo.isDirectory()) {
        continue;
      }
      memoryEntries = (await readdir(memoryDirAbs)).sort();
    } catch (error) {
      if (isNotFoundError(error)) {
        continue;
      }
      throw error;
    }

    for (const fileName of memoryEntries) {
      const fileRel = posix.join(memoryDirRel, fileName);
      const fileAbs = ensureSafeRelativePathWithinRoot(resolvedRoot, fileRel);
      const fileInfo = await lstat(fileAbs);
      if (fileInfo.isSymbolicLink()) {
        throw new DataPortabilityError(
          DATA_PORTABILITY_UNSAFE_PATH,
          `Refusing symlink memory file: ${fileAbs}`,
        );
      }
      if (fileInfo.isFile() && fileName.endsWith(".md")) {
        files.push(fileRel);
      }
    }
  }
  return files.sort();
}

async function readRegularFileIfExists(
  rootDir: string,
  relPosixPath: string,
): Promise<{
  bytes: Buffer;
  mode: number;
} | null> {
  await assertNoSymlinkChain(rootDir, relPosixPath);
  const absPath = ensureSafeRelativePathWithinRoot(rootDir, relPosixPath);
  try {
    const info = await lstat(absPath);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new DataPortabilityError(
        DATA_PORTABILITY_UNSAFE_PATH,
        `Refusing non-regular file: ${absPath}`,
      );
    }
    return {
      bytes: await readFile(absPath),
      mode: info.mode & 0o755,
    };
  } catch (error) {
    if (isNotFoundError(error)) {
      return null;
    }
    throw error;
  }
}

/**
 * 预演目录型资产（`agentAssets` 或 `memories`）合并统计，零写入且拒绝所有符号链接。
 */
export async function previewDirectoryAssetsMerge(
  sourceDataRootDir: string,
  targetDataRootDir: string,
  kind: AssetCollectionKind,
  strategy: DataPortabilityConflictStrategy,
): Promise<AssetMergeSummary> {
  const sourceFiles = await collectPortableAssetFiles(sourceDataRootDir, kind);
  const addedPaths: string[] = [];
  const skippedPaths: string[] = [];
  const overwrittenPaths: string[] = [];
  const warnings: string[] = [];

  for (const relPath of sourceFiles) {
    const sourceEntry = await readRegularFileIfExists(sourceDataRootDir, relPath);
    if (!sourceEntry) {
      continue;
    }
    const targetEntry = await readRegularFileIfExists(targetDataRootDir, relPath);
    if (!targetEntry) {
      addedPaths.push(relPath);
      continue;
    }
    if (targetEntry.bytes.equals(sourceEntry.bytes)) {
      skippedPaths.push(relPath);
      continue;
    }
    if (strategy === "overwrite") {
      overwrittenPaths.push(relPath);
    } else {
      skippedPaths.push(relPath);
    }
  }

  return {
    willAdd: addedPaths.length,
    willSkip: skippedPaths.length,
    willOverwrite: overwrittenPaths.length,
    addedPaths,
    skippedPaths,
    overwrittenPaths,
    warnings,
  };
}

/**
 * 安全合入目录型资产（`agentAssets` 或 `memories`）到目标数据目录，采用临时文件 + `rename` 原子落盘，
 * 全程拒绝符号链接，绝不触碰任何项目仓库根目录。
 */
export async function applyDirectoryAssetsMerge(
  sourceDataRootDir: string,
  targetDataRootDir: string,
  kind: AssetCollectionKind,
  strategy: DataPortabilityConflictStrategy,
): Promise<AssetMergeSummary> {
  const sourceFiles = await collectPortableAssetFiles(sourceDataRootDir, kind);
  const addedPaths: string[] = [];
  const skippedPaths: string[] = [];
  const overwrittenPaths: string[] = [];
  const warnings: string[] = [];

  for (const relPath of sourceFiles) {
    const sourceEntry = await readRegularFileIfExists(sourceDataRootDir, relPath);
    if (!sourceEntry) {
      continue;
    }
    const targetEntry = await readRegularFileIfExists(targetDataRootDir, relPath);
    if (!targetEntry) {
      const targetAbs = ensureSafeRelativePathWithinRoot(targetDataRootDir, relPath);
      await assertNoSymlinkChain(targetDataRootDir, relPath);
      await mkdir(join(targetAbs, ".."), { recursive: true });
      await writeFileAtomically(targetAbs, sourceEntry.bytes, sourceEntry.mode || 0o644);
      addedPaths.push(relPath);
      continue;
    }
    if (targetEntry.bytes.equals(sourceEntry.bytes)) {
      skippedPaths.push(relPath);
      continue;
    }
    if (strategy === "overwrite") {
      const targetAbs = ensureSafeRelativePathWithinRoot(targetDataRootDir, relPath);
      await assertNoSymlinkChain(targetDataRootDir, relPath);
      await writeFileAtomically(targetAbs, sourceEntry.bytes, sourceEntry.mode || 0o644);
      overwrittenPaths.push(relPath);
    } else {
      skippedPaths.push(relPath);
    }
  }

  return {
    willAdd: addedPaths.length,
    willSkip: skippedPaths.length,
    willOverwrite: overwrittenPaths.length,
    addedPaths,
    skippedPaths,
    overwrittenPaths,
    warnings,
  };
}

/**
 * 从源 `cli/config.json` 中仅抽取 `mcp`、`hooks` 与过滤掉已删官方插件后的 `plugins.enabledPlugins`。
 */
export function extractPortableCliConfig(rawConfig: Record<string, unknown>): {
  extracted: {
    mcp?: Record<string, unknown>;
    hooks?: Record<string, unknown>;
    enabledPlugins: Record<string, boolean>;
  };
  filteredPluginIds: string[];
} {
  const mcp = isPlainRecord(rawConfig.mcp) ? cloneJson(rawConfig.mcp) : undefined;
  const hooks = isPlainRecord(rawConfig.hooks) ? cloneJson(rawConfig.hooks) : undefined;
  const plugins = isPlainRecord(rawConfig.plugins) ? rawConfig.plugins : {};
  const rawEnabledPlugins = isPlainRecord(plugins.enabledPlugins) ? plugins.enabledPlugins : {};

  const enabledPlugins: Record<string, boolean> = {};
  const filteredPluginIds: string[] = [];
  for (const [pluginId, enabled] of Object.entries(rawEnabledPlugins)) {
    if (typeof enabled !== "boolean") {
      continue;
    }
    if (isRemovedOfficialPluginId(pluginId)) {
      filteredPluginIds.push(pluginId);
      continue;
    }
    enabledPlugins[pluginId] = enabled;
  }

  return {
    extracted: {
      ...(mcp ? { mcp } : {}),
      ...(hooks ? { hooks } : {}),
      enabledPlugins,
    },
    filteredPluginIds: filteredPluginIds.sort(),
  };
}

/**
 * 合并 `cli/config.json` 的便携段（`mcp`、`hooks`、过滤后的 `plugins.enabledPlugins`），
 * 完整保留目标端其余配置字段。
 */
export function mergeCliConfigObjects(
  sourceRaw: Record<string, unknown>,
  targetRaw: Record<string, unknown>,
  strategy: DataPortabilityConflictStrategy,
): CliConfigMergeResult {
  const { extracted, filteredPluginIds } = extractPortableCliConfig(sourceRaw);
  const merged = cloneJson(targetRaw);
  let willAdd = 0;
  let willSkip = 0;
  let willOverwrite = 0;

  if (extracted.mcp && isPlainRecord(extracted.mcp.servers)) {
    const targetMcp = isPlainRecord(merged.mcp) ? cloneJson(merged.mcp) : {};
    const targetServers = isPlainRecord(targetMcp.servers) ? cloneJson(targetMcp.servers) : {};
    const existingNameByLower = new Map<string, string>();
    for (const key of Object.keys(targetServers)) {
      existingNameByLower.set(key.toLowerCase(), key);
    }

    for (const [name, serverConfig] of Object.entries(extracted.mcp.servers)) {
      const lower = name.toLowerCase();
      const existingKey = existingNameByLower.get(lower);
      if (existingKey === undefined) {
        targetServers[name] = cloneJson(serverConfig);
        existingNameByLower.set(lower, name);
        willAdd += 1;
      } else if (isDeepStrictEqual(targetServers[existingKey], serverConfig)) {
        willSkip += 1;
      } else if (strategy === "overwrite") {
        targetServers[existingKey] = cloneJson(serverConfig);
        willOverwrite += 1;
      } else {
        willSkip += 1;
      }
    }
    targetMcp.servers = targetServers;
    merged.mcp = targetMcp;
  }

  if (extracted.hooks) {
    const targetHooks = isPlainRecord(merged.hooks) ? cloneJson(merged.hooks) : {};
    if (typeof extracted.hooks.enabled === "boolean") {
      if (typeof targetHooks.enabled !== "boolean") {
        targetHooks.enabled = extracted.hooks.enabled;
        willAdd += 1;
      } else if (targetHooks.enabled === extracted.hooks.enabled) {
        willSkip += 1;
      } else if (strategy === "overwrite") {
        targetHooks.enabled = extracted.hooks.enabled;
        willOverwrite += 1;
      } else {
        willSkip += 1;
      }
    }

    if (isPlainRecord(extracted.hooks.events)) {
      const targetEvents = isPlainRecord(targetHooks.events) ? cloneJson(targetHooks.events) : {};
      for (const [eventName, eventGroups] of Object.entries(extracted.hooks.events)) {
        if (!Array.isArray(eventGroups)) {
          continue;
        }
        if (!Object.hasOwn(targetEvents, eventName) || !Array.isArray(targetEvents[eventName])) {
          targetEvents[eventName] = cloneJson(eventGroups);
          willAdd += 1;
        } else if (isDeepStrictEqual(targetEvents[eventName], eventGroups)) {
          willSkip += 1;
        } else if (strategy === "overwrite") {
          targetEvents[eventName] = cloneJson(eventGroups);
          willOverwrite += 1;
        } else {
          willSkip += 1;
        }
      }
      targetHooks.events = targetEvents;
    }
    merged.hooks = targetHooks;
  }

  const pluginEntries = Object.entries(extracted.enabledPlugins);
  if (pluginEntries.length > 0) {
    const targetPlugins = isPlainRecord(merged.plugins) ? cloneJson(merged.plugins) : {};
    const targetEnabledPlugins = isPlainRecord(targetPlugins.enabledPlugins)
      ? cloneJson(targetPlugins.enabledPlugins)
      : {};
    for (const [pluginId, enabled] of pluginEntries) {
      if (!Object.hasOwn(targetEnabledPlugins, pluginId)) {
        targetEnabledPlugins[pluginId] = enabled;
        willAdd += 1;
      } else if (targetEnabledPlugins[pluginId] === enabled) {
        willSkip += 1;
      } else if (strategy === "overwrite") {
        targetEnabledPlugins[pluginId] = enabled;
        willOverwrite += 1;
      } else {
        willSkip += 1;
      }
    }
    targetPlugins.enabledPlugins = targetEnabledPlugins;
    merged.plugins = targetPlugins;
  }

  return { merged, willAdd, willSkip, willOverwrite, filteredPluginIds };
}

async function assertRegularConfigPathIfExists(filePath: string): Promise<void> {
  try {
    const info = await lstat(filePath);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new DataPortabilityError(
        DATA_PORTABILITY_UNSAFE_PATH,
        `Refusing non-regular cli config file: ${filePath}`,
      );
    }
  } catch (error) {
    if (!isNotFoundError(error)) {
      throw error;
    }
  }
}

/**
 * 预演 `cli/config.json` 便携段合并，零写入且拒绝符号链接。
 */
export async function previewCliConfigMerge(
  sourceCliConfigPath: string,
  targetCliConfigPath: string,
  strategy: DataPortabilityConflictStrategy,
): Promise<Omit<CliConfigMergeResult, "merged">> {
  await assertRegularConfigPathIfExists(sourceCliConfigPath);
  await assertRegularConfigPathIfExists(targetCliConfigPath);
  const sourceRaw = await readJsonObjectFileForUpdate(sourceCliConfigPath);
  const targetRaw = await readJsonObjectFileForUpdate(targetCliConfigPath);
  const { merged: _merged, ...summary } = mergeCliConfigObjects(sourceRaw, targetRaw, strategy);
  return summary;
}

/**
 * 原子合并并写回目标 `cli/config.json`（权限 `0600`），保留目标其余非便携字段。
 */
export async function applyCliConfigMerge(
  sourceCliConfigPath: string,
  targetCliConfigPath: string,
  strategy: DataPortabilityConflictStrategy,
): Promise<Omit<CliConfigMergeResult, "merged">> {
  await assertRegularConfigPathIfExists(sourceCliConfigPath);
  await assertRegularConfigPathIfExists(targetCliConfigPath);
  const sourceRaw = await readJsonObjectFileForUpdate(sourceCliConfigPath);
  const targetRaw = await readJsonObjectFileForUpdate(targetCliConfigPath);
  const { merged, ...summary } = mergeCliConfigObjects(sourceRaw, targetRaw, strategy);
  if (summary.willAdd > 0 || summary.willOverwrite > 0) {
    await mkdir(join(resolve(targetCliConfigPath), ".."), { recursive: true });
    await writeFileAtomically(
      resolve(targetCliConfigPath),
      Buffer.from(`${JSON.stringify(merged, null, 2)}\n`, "utf-8"),
      0o600,
    );
  }
  return summary;
}
