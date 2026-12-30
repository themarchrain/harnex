import type { Stats } from "node:fs";
import { lstat, readdir, readlink, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { BACKUP_INVALID_ARCHIVE, DATA_PORTABILITY_UNSAFE_PATH } from "@zcode/shared";
import { DataPortabilityError } from "./errors.js";
import {
  DEFAULT_ZIP_MAX_ENTRIES,
  DEFAULT_ZIP_MAX_SINGLE_FILE_BYTES,
  DEFAULT_ZIP_MAX_TOTAL_BYTES,
  type ZipSafetyLimits,
} from "./zipArchive.js";

const EXCLUDED_PLUGIN_RUNTIME_DIRS = new Set(["data", "cache"]);
const AGENT_ASSET_DIRS = ["skills", "commands", "agents"] as const;

export type AssetCollectionKind = "agentAssets" | "memories";

export interface PortableAssetFileEntry {
  /** 相对于数据根目录的 POSIX 路径（用于归档条目与目标端落盘）。 */
  relativePath: string;
  /** 解析后的真实实体文件绝对路径（供读取与封包）。 */
  resolvedPath: string;
  /** 链路包含符号链接或 Windows Junction 时对应的真实目标路径。 */
  symlinkTargetPath?: string;
}

export interface CollectedPortableAssets {
  files: PortableAssetFileEntry[];
  symlinkSources: Array<{ archivePath: string; targetPath: string }>;
  warnings: string[];
}

interface ResolvedCollectionLimits {
  maxEntries: number;
  maxSingleFileBytes: number;
  maxTotalBytes: number;
}

function getErrorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

function isNotFoundError(error: unknown): boolean {
  return getErrorCode(error) === "ENOENT";
}

function isDanglingSymlinkError(error: unknown): boolean {
  const code = getErrorCode(error);
  return code === "ENOENT" || code === "ENOTDIR";
}

function isSymlinkLoopError(error: unknown): boolean {
  return getErrorCode(error) === "ELOOP";
}

function canonicalDirKey(dirPath: string): string {
  const resolved = resolve(dirPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function resolveCollectionLimits(limits?: ZipSafetyLimits): ResolvedCollectionLimits {
  return {
    maxEntries: limits?.maxEntries ?? DEFAULT_ZIP_MAX_ENTRIES,
    maxSingleFileBytes: limits?.maxSingleFileBytes ?? DEFAULT_ZIP_MAX_SINGLE_FILE_BYTES,
    maxTotalBytes: limits?.maxTotalBytes ?? DEFAULT_ZIP_MAX_TOTAL_BYTES,
  };
}

/**
 * 格式化符号链接实体化提示，保留相对路径与原目标路径。
 */
export function formatMaterializedSymlinkWarning(archivePath: string, targetPath: string): string {
  return `Materialized symlink "${archivePath}" from target "${targetPath}"`;
}

export function ensureSafeRelativePathWithinRoot(rootDir: string, relPosixPath: string): string {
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

export async function assertNoSymlinkChain(rootDir: string, relPosixPath: string): Promise<void> {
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

async function readLinkTargetLabel(linkPath: string): Promise<string> {
  try {
    return await readlink(linkPath);
  } catch {
    return "<unreadable target>";
  }
}

async function tryResolveSymlink(
  linkAbs: string,
  relPosix: string,
  warnings: string[],
): Promise<{ realPath: string; targetStat: Stats } | null> {
  try {
    const realPath = await realpath(linkAbs);
    const targetStat = await stat(realPath);
    return { realPath, targetStat };
  } catch (error) {
    if (isSymlinkLoopError(error)) {
      const linkTarget = await readLinkTargetLabel(linkAbs);
      warnings.push(`Skipped cyclic symlink "${relPosix}" -> "${linkTarget}"`);
      return null;
    }
    if (isDanglingSymlinkError(error)) {
      const linkTarget = await readLinkTargetLabel(linkAbs);
      warnings.push(`Skipped dangling symlink "${relPosix}" -> "${linkTarget}"`);
      return null;
    }
    throw error;
  }
}

class AssetCollectorState {
  readonly files: PortableAssetFileEntry[] = [];
  readonly symlinkSources: Array<{ archivePath: string; targetPath: string }> = [];
  readonly warnings: string[] = [];
  private totalBytes = 0;

  constructor(private readonly limits: ResolvedCollectionLimits) {}

  recordFile(relativePath: string, resolvedPath: string, size: number, fromSymlink: boolean): void {
    if (this.files.length + 1 > this.limits.maxEntries) {
      throw new DataPortabilityError(
        BACKUP_INVALID_ARCHIVE,
        `Asset collection exceeds max entry limit (${this.limits.maxEntries})`,
      );
    }
    if (size > this.limits.maxSingleFileBytes) {
      throw new DataPortabilityError(
        BACKUP_INVALID_ARCHIVE,
        `Asset file exceeds single file limit: ${relativePath}`,
      );
    }
    this.totalBytes += size;
    if (this.totalBytes > this.limits.maxTotalBytes) {
      throw new DataPortabilityError(
        BACKUP_INVALID_ARCHIVE,
        "Asset collection exceeds total uncompressed size limit",
      );
    }
    if (fromSymlink) {
      this.files.push({ relativePath, resolvedPath, symlinkTargetPath: resolvedPath });
      this.symlinkSources.push({ archivePath: relativePath, targetPath: resolvedPath });
      this.warnings.push(formatMaterializedSymlinkWarning(relativePath, resolvedPath));
    } else {
      this.files.push({ relativePath, resolvedPath });
    }
  }
}

interface ResolvedDirChain {
  absDir: string;
  enteredSymlink: boolean;
  addedKeys: string[];
}

async function resolveDirectoryChain(
  resolvedRoot: string,
  baseRelativePosix: string,
  activeRealDirs: Set<string>,
  warnings: string[],
): Promise<ResolvedDirChain | null> {
  ensureSafeRelativePathWithinRoot(resolvedRoot, baseRelativePosix);
  const addedKeys: string[] = [];
  let currentAbs = resolvedRoot;
  let currentRel = "";
  let enteredSymlink = false;

  const cleanup = () => {
    for (const key of addedKeys) {
      activeRealDirs.delete(key);
    }
  };

  for (const part of baseRelativePosix.split("/")) {
    currentAbs = join(currentAbs, part);
    currentRel = currentRel ? posix.join(currentRel, part) : part;

    let info: Stats;
    try {
      info = await lstat(currentAbs);
    } catch (error) {
      cleanup();
      if (isNotFoundError(error)) {
        return null;
      }
      throw error;
    }

    if (info.isSymbolicLink()) {
      const resolved = await tryResolveSymlink(currentAbs, currentRel, warnings);
      if (!resolved) {
        cleanup();
        return null;
      }
      if (!resolved.targetStat.isDirectory()) {
        warnings.push(`Skipped non-directory symlink "${currentRel}" -> "${resolved.realPath}"`);
        cleanup();
        return null;
      }
      const key = canonicalDirKey(resolved.realPath);
      if (activeRealDirs.has(key)) {
        warnings.push(`Skipped cyclic symlink "${currentRel}" -> "${resolved.realPath}"`);
        cleanup();
        return null;
      }
      activeRealDirs.add(key);
      addedKeys.push(key);
      currentAbs = resolved.realPath;
      enteredSymlink = true;
      continue;
    }

    if (!info.isDirectory()) {
      cleanup();
      throw new DataPortabilityError(
        DATA_PORTABILITY_UNSAFE_PATH,
        `Asset directory must be a regular directory: ${currentAbs}`,
      );
    }

    const key = canonicalDirKey(currentAbs);
    if (!activeRealDirs.has(key)) {
      activeRealDirs.add(key);
      addedKeys.push(key);
    }
  }

  return { absDir: currentAbs, enteredSymlink, addedKeys };
}

function releaseDirKeys(activeRealDirs: Set<string>, keys: readonly string[]): void {
  for (const key of keys) {
    activeRealDirs.delete(key);
  }
}

async function collectFileEntry(
  absPath: string,
  relPosix: string,
  fromSymlink: boolean,
  state: AssetCollectorState,
): Promise<void> {
  let info: Stats;
  try {
    info = await lstat(absPath);
  } catch (error) {
    if (isNotFoundError(error)) {
      return;
    }
    throw error;
  }

  if (info.isSymbolicLink()) {
    const resolved = await tryResolveSymlink(absPath, relPosix, state.warnings);
    if (!resolved) {
      return;
    }
    if (!resolved.targetStat.isFile()) {
      state.warnings.push(
        `Skipped non-regular symlink target "${relPosix}" -> "${resolved.realPath}"`,
      );
      return;
    }
    state.recordFile(relPosix, resolved.realPath, resolved.targetStat.size, true);
    return;
  }

  if (!info.isFile()) {
    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      `Refusing non-regular file in data portability path: ${absPath}`,
    );
  }
  state.recordFile(relPosix, absPath, info.size, fromSymlink);
}

async function walkAssetDirectory(
  currentAbs: string,
  currentRelPosix: string,
  depth: number,
  enteredSymlink: boolean,
  activeRealDirs: Set<string>,
  state: AssetCollectorState,
  options?: { excludePluginRuntimeDirs?: boolean },
): Promise<void> {
  const entries = (await readdir(currentAbs)).sort();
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
      const resolved = await tryResolveSymlink(nextAbs, nextRel, state.warnings);
      if (!resolved) {
        continue;
      }
      if (resolved.targetStat.isDirectory()) {
        const targetKey = canonicalDirKey(resolved.realPath);
        if (activeRealDirs.has(targetKey)) {
          state.warnings.push(`Skipped cyclic symlink "${nextRel}" -> "${resolved.realPath}"`);
          continue;
        }
        activeRealDirs.add(targetKey);
        try {
          await walkAssetDirectory(
            resolved.realPath,
            nextRel,
            depth + 1,
            true,
            activeRealDirs,
            state,
            options,
          );
        } finally {
          activeRealDirs.delete(targetKey);
        }
      } else if (resolved.targetStat.isFile()) {
        state.recordFile(nextRel, resolved.realPath, resolved.targetStat.size, true);
      } else {
        state.warnings.push(
          `Skipped non-regular symlink target "${nextRel}" -> "${resolved.realPath}"`,
        );
      }
      continue;
    }

    if (info.isDirectory()) {
      const dirKey = canonicalDirKey(nextAbs);
      if (activeRealDirs.has(dirKey)) {
        state.warnings.push(`Skipped cyclic directory "${nextRel}" -> "${nextAbs}"`);
        continue;
      }
      activeRealDirs.add(dirKey);
      try {
        await walkAssetDirectory(
          nextAbs,
          nextRel,
          depth + 1,
          enteredSymlink,
          activeRealDirs,
          state,
          options,
        );
      } finally {
        activeRealDirs.delete(dirKey);
      }
      continue;
    }

    if (info.isFile()) {
      state.recordFile(nextRel, nextAbs, info.size, enteredSymlink);
      continue;
    }

    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      `Refusing special file in data portability path: ${nextAbs}`,
    );
  }
}

async function collectDirectoryFilesWithSymlinks(
  resolvedRoot: string,
  baseRelativePosix: string,
  activeRealDirs: Set<string>,
  state: AssetCollectorState,
  options?: { excludePluginRuntimeDirs?: boolean },
): Promise<void> {
  const chain = await resolveDirectoryChain(
    resolvedRoot,
    baseRelativePosix,
    activeRealDirs,
    state.warnings,
  );
  if (!chain) {
    return;
  }
  try {
    await walkAssetDirectory(
      chain.absDir,
      baseRelativePosix,
      0,
      chain.enteredSymlink,
      activeRealDirs,
      state,
      options,
    );
  } finally {
    releaseDirKeys(activeRealDirs, chain.addedKeys);
  }
}

async function collectMemoryFilesWithSymlinks(
  resolvedRoot: string,
  activeRealDirs: Set<string>,
  state: AssetCollectorState,
): Promise<void> {
  const projectsRel = "cli/memories/projects";
  const projectsChain = await resolveDirectoryChain(
    resolvedRoot,
    projectsRel,
    activeRealDirs,
    state.warnings,
  );
  if (!projectsChain) {
    return;
  }

  try {
    const workspaceNames = (await readdir(projectsChain.absDir)).sort();
    for (const workspaceName of workspaceNames) {
      const workspaceRel = posix.join(projectsRel, workspaceName);
      const workspaceAbs = join(projectsChain.absDir, workspaceName);
      const workspaceInfo = await lstat(workspaceAbs);

      let workspaceRealDir = workspaceAbs;
      let workspaceEnteredSymlink = projectsChain.enteredSymlink;
      let workspaceKey: string | null = null;

      if (workspaceInfo.isSymbolicLink()) {
        const resolved = await tryResolveSymlink(workspaceAbs, workspaceRel, state.warnings);
        if (!resolved) {
          continue;
        }
        if (!resolved.targetStat.isDirectory()) {
          state.warnings.push(
            `Skipped non-directory symlink "${workspaceRel}" -> "${resolved.realPath}"`,
          );
          continue;
        }
        const key = canonicalDirKey(resolved.realPath);
        if (activeRealDirs.has(key)) {
          state.warnings.push(`Skipped cyclic symlink "${workspaceRel}" -> "${resolved.realPath}"`);
          continue;
        }
        workspaceRealDir = resolved.realPath;
        workspaceEnteredSymlink = true;
        workspaceKey = key;
      } else if (workspaceInfo.isDirectory()) {
        const key = canonicalDirKey(workspaceAbs);
        if (activeRealDirs.has(key)) {
          state.warnings.push(`Skipped cyclic directory "${workspaceRel}" -> "${workspaceAbs}"`);
          continue;
        }
        workspaceKey = key;
      } else {
        continue;
      }

      activeRealDirs.add(workspaceKey);
      try {
        await collectFileEntry(
          join(workspaceRealDir, "MEMORY.md"),
          posix.join(workspaceRel, "MEMORY.md"),
          workspaceEnteredSymlink,
          state,
        );

        const memoryDirRel = posix.join(workspaceRel, "memory");
        const memoryDirAbs = join(workspaceRealDir, "memory");
        let memoryDirInfo: Stats;
        try {
          memoryDirInfo = await lstat(memoryDirAbs);
        } catch (error) {
          if (isNotFoundError(error)) {
            continue;
          }
          throw error;
        }

        let memoryRealDir = memoryDirAbs;
        let memoryEnteredSymlink = workspaceEnteredSymlink;
        let memoryKey: string | null = null;

        if (memoryDirInfo.isSymbolicLink()) {
          const resolved = await tryResolveSymlink(memoryDirAbs, memoryDirRel, state.warnings);
          if (!resolved) {
            continue;
          }
          if (!resolved.targetStat.isDirectory()) {
            state.warnings.push(
              `Skipped non-directory symlink "${memoryDirRel}" -> "${resolved.realPath}"`,
            );
            continue;
          }
          const key = canonicalDirKey(resolved.realPath);
          if (activeRealDirs.has(key)) {
            state.warnings.push(
              `Skipped cyclic symlink "${memoryDirRel}" -> "${resolved.realPath}"`,
            );
            continue;
          }
          memoryRealDir = resolved.realPath;
          memoryEnteredSymlink = true;
          memoryKey = key;
        } else if (memoryDirInfo.isDirectory()) {
          const key = canonicalDirKey(memoryDirAbs);
          if (activeRealDirs.has(key)) {
            state.warnings.push(`Skipped cyclic directory "${memoryDirRel}" -> "${memoryDirAbs}"`);
            continue;
          }
          memoryKey = key;
        } else {
          continue;
        }

        activeRealDirs.add(memoryKey);
        try {
          const memoryEntries = (await readdir(memoryRealDir)).sort();
          for (const fileName of memoryEntries) {
            if (!fileName.endsWith(".md")) {
              continue;
            }
            const fileRel = posix.join(memoryDirRel, fileName);
            const fileAbs = join(memoryRealDir, fileName);
            const fileInfo = await lstat(fileAbs);
            if (fileInfo.isSymbolicLink() || fileInfo.isFile()) {
              await collectFileEntry(fileAbs, fileRel, memoryEnteredSymlink, state);
            }
          }
        } finally {
          activeRealDirs.delete(memoryKey);
        }
      } finally {
        activeRealDirs.delete(workspaceKey);
      }
    }
  } finally {
    releaseDirKeys(activeRealDirs, projectsChain.addedKeys);
  }
}

/**
 * 枚举 `agentAssets`（不含 `cli/config.json`，由专用合并函数处理）或 `memories` 下的可移植资产实体：
 * - 拒绝本身为符号链接或非目录的源根目录；
 * - 对子目录与文件内的有效符号链接 / Windows Junction 跟随解析至真实实体路径并记录来源；
 * - 通过当前递归栈的规范目录路径集合与 `ELOOP` 拦截循环链接，对断链跳过并写入 warnings；
 * - 对解析后的真实实体强制校验条目数、单文件字节与总未压缩字节上限。
 */
export async function collectPortableAssetEntries(
  dataRootDir: string,
  kind: AssetCollectionKind,
  limits?: ZipSafetyLimits,
): Promise<CollectedPortableAssets> {
  const resolvedRoot = resolve(dataRootDir);
  let rootInfo: Stats;
  try {
    rootInfo = await lstat(resolvedRoot);
  } catch (error) {
    if (isNotFoundError(error)) {
      return { files: [], symlinkSources: [], warnings: [] };
    }
    throw error;
  }
  if (rootInfo.isSymbolicLink()) {
    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      `Source data root directory cannot be a symbolic link: ${resolvedRoot}`,
    );
  }
  if (!rootInfo.isDirectory()) {
    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      `Source data root directory is not a directory: ${resolvedRoot}`,
    );
  }

  const rootReal = await realpath(resolvedRoot);
  const activeRealDirs = new Set<string>([canonicalDirKey(rootReal)]);
  const state = new AssetCollectorState(resolveCollectionLimits(limits));

  if (kind === "agentAssets") {
    await collectFileEntry(join(rootReal, "AGENTS.md"), "AGENTS.md", false, state);
    for (const dirName of AGENT_ASSET_DIRS) {
      await collectDirectoryFilesWithSymlinks(rootReal, dirName, activeRealDirs, state);
    }
    await collectDirectoryFilesWithSymlinks(rootReal, "cli/plugins", activeRealDirs, state, {
      excludePluginRuntimeDirs: true,
    });
  } else {
    await collectMemoryFilesWithSymlinks(rootReal, activeRealDirs, state);
  }

  state.files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  state.symlinkSources.sort(
    (a, b) =>
      a.archivePath.localeCompare(b.archivePath) || a.targetPath.localeCompare(b.targetPath),
  );
  return {
    files: state.files,
    symlinkSources: state.symlinkSources,
    warnings: state.warnings,
  };
}

/**
 * 兼容入口：返回 `agentAssets` 或 `memories` 下解析后的相对 POSIX 文件路径列表。
 */
export async function collectPortableAssetFiles(
  dataRootDir: string,
  kind: AssetCollectionKind,
  limits?: ZipSafetyLimits,
): Promise<string[]> {
  const result = await collectPortableAssetEntries(dataRootDir, kind, limits);
  return result.files.map((item) => item.relativePath);
}
