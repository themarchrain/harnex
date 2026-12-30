import { lstat, mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { DATA_PORTABILITY_UNSAFE_PATH, type DataPortabilityConflictStrategy } from "@zcode/shared";
import { readJsonObjectFileForUpdate, writeFileAtomically } from "#src/fs/atomicFileUtils.js";
import {
  assertNoSymlinkChain,
  collectPortableAssetEntries,
  collectPortableAssetFiles,
  ensureSafeRelativePathWithinRoot,
  formatMaterializedSymlinkWarning,
  type AssetCollectionKind,
  type CollectedPortableAssets,
  type PortableAssetFileEntry,
} from "./assetCollection.js";
import { DataPortabilityError } from "./errors.js";

export {
  collectPortableAssetEntries,
  collectPortableAssetFiles,
  formatMaterializedSymlinkWarning,
  type AssetCollectionKind,
  type CollectedPortableAssets,
  type PortableAssetFileEntry,
};

const REMOVED_OFFICIAL_PLUGIN_NAMES = new Set([
  "zcode-site",
  "zcode-site-plugin",
  "image-search",
  "image-search-plugin",
]);

export interface AssetMergeSummary {
  willAdd: number;
  willSkip: number;
  willOverwrite: number;
  addedPaths: string[];
  skippedPaths: string[];
  overwrittenPaths: string[];
  symlinkSources: Array<{ archivePath: string; targetPath: string }>;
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

async function readResolvedSourceFileIfExists(
  resolvedPath: string,
  relPosixPath: string,
  warnings: string[],
): Promise<{
  bytes: Buffer;
  mode: number;
} | null> {
  try {
    const info = await lstat(resolvedPath);
    if (info.isSymbolicLink() || !info.isFile()) {
      warnings.push(
        `Skipped non-regular resolved asset file "${relPosixPath}" -> "${resolvedPath}"`,
      );
      return null;
    }
    return {
      bytes: await readFile(resolvedPath),
      mode: info.mode & 0o755,
    };
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") {
      warnings.push(
        `Skipped missing or unreadable asset file "${relPosixPath}" -> "${resolvedPath}"`,
      );
      return null;
    }
    throw error;
  }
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
 * 预演目录型资产（`agentAssets` 或 `memories`）合并统计，零写入。
 * 源端跟随有效符号链接 / Windows Junction 并记录来源与 warnings，目标端仍严格拒绝符号链接。
 */
export async function previewDirectoryAssetsMerge(
  sourceDataRootDir: string,
  targetDataRootDir: string,
  kind: AssetCollectionKind,
  strategy: DataPortabilityConflictStrategy,
): Promise<AssetMergeSummary> {
  const collected = await collectPortableAssetEntries(sourceDataRootDir, kind);
  const addedPaths: string[] = [];
  const skippedPaths: string[] = [];
  const overwrittenPaths: string[] = [];
  const warnings = [...collected.warnings];

  for (const entry of collected.files) {
    const sourceEntry = await readResolvedSourceFileIfExists(
      entry.resolvedPath,
      entry.relativePath,
      warnings,
    );
    if (!sourceEntry) {
      continue;
    }
    const targetEntry = await readRegularFileIfExists(targetDataRootDir, entry.relativePath);
    if (!targetEntry) {
      addedPaths.push(entry.relativePath);
      continue;
    }
    if (targetEntry.bytes.equals(sourceEntry.bytes)) {
      skippedPaths.push(entry.relativePath);
      continue;
    }
    if (strategy === "overwrite") {
      overwrittenPaths.push(entry.relativePath);
    } else {
      skippedPaths.push(entry.relativePath);
    }
  }

  return {
    willAdd: addedPaths.length,
    willSkip: skippedPaths.length,
    willOverwrite: overwrittenPaths.length,
    addedPaths,
    skippedPaths,
    overwrittenPaths,
    symlinkSources: collected.symlinkSources,
    warnings,
  };
}

/**
 * 安全合入目录型资产（`agentAssets` 或 `memories`）到目标数据目录，采用临时文件 + `rename` 原子落盘。
 * 源端有效符号链接统一读取真实实体字节并在目标端以普通文件落盘，目标端绝不创建或跟随符号链接。
 */
export async function applyDirectoryAssetsMerge(
  sourceDataRootDir: string,
  targetDataRootDir: string,
  kind: AssetCollectionKind,
  strategy: DataPortabilityConflictStrategy,
): Promise<AssetMergeSummary> {
  const collected = await collectPortableAssetEntries(sourceDataRootDir, kind);
  const addedPaths: string[] = [];
  const skippedPaths: string[] = [];
  const overwrittenPaths: string[] = [];
  const warnings = [...collected.warnings];

  for (const entry of collected.files) {
    const sourceEntry = await readResolvedSourceFileIfExists(
      entry.resolvedPath,
      entry.relativePath,
      warnings,
    );
    if (!sourceEntry) {
      continue;
    }
    const targetEntry = await readRegularFileIfExists(targetDataRootDir, entry.relativePath);
    if (!targetEntry) {
      const targetAbs = ensureSafeRelativePathWithinRoot(targetDataRootDir, entry.relativePath);
      await assertNoSymlinkChain(targetDataRootDir, entry.relativePath);
      await mkdir(join(targetAbs, ".."), { recursive: true });
      await writeFileAtomically(targetAbs, sourceEntry.bytes, sourceEntry.mode || 0o644);
      addedPaths.push(entry.relativePath);
      continue;
    }
    if (targetEntry.bytes.equals(sourceEntry.bytes)) {
      skippedPaths.push(entry.relativePath);
      continue;
    }
    if (strategy === "overwrite") {
      const targetAbs = ensureSafeRelativePathWithinRoot(targetDataRootDir, entry.relativePath);
      await assertNoSymlinkChain(targetDataRootDir, entry.relativePath);
      await writeFileAtomically(targetAbs, sourceEntry.bytes, sourceEntry.mode || 0o644);
      overwrittenPaths.push(entry.relativePath);
    } else {
      skippedPaths.push(entry.relativePath);
    }
  }

  return {
    willAdd: addedPaths.length,
    willSkip: skippedPaths.length,
    willOverwrite: overwrittenPaths.length,
    addedPaths,
    skippedPaths,
    overwrittenPaths,
    symlinkSources: collected.symlinkSources,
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
