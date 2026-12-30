import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { lstat, mkdir, rename, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { BACKUP_INVALID_ARCHIVE, DATA_PORTABILITY_UNSAFE_PATH } from "@zcode/shared";
import * as yauzl from "yauzl";
import { ZipFile } from "yazl";
import { writeFileAtomically } from "#src/fs/atomicFileUtils.js";
import { DataPortabilityError } from "./errors.js";

export const DEFAULT_ZIP_MAX_TOTAL_BYTES = 512 * 1024 * 1024;
export const DEFAULT_ZIP_MAX_SINGLE_FILE_BYTES = 256 * 1024 * 1024;
export const DEFAULT_ZIP_MAX_ENTRIES = 20_000;

const UNIX_FILE_TYPE_MASK = 0o170000;
const UNIX_SYMLINK_MODE = 0o120000;
const UNIX_DIRECTORY_MODE = 0o040000;
const UNIX_REGULAR_FILE_MODE = 0o100000;
const ZIP_VERSION_MADE_BY_UNIX = 3;

export type ZipPackEntry =
  | {
      archivePath: string;
      content: Buffer | string;
    }
  | {
      archivePath: string;
      filePath: string;
    };

export interface ZipSafetyLimits {
  maxTotalBytes?: number;
  maxSingleFileBytes?: number;
  maxEntries?: number;
}

export interface ZipEntryMetadata {
  path: string;
  isDirectory: boolean;
  uncompressedSize: number;
  compressedSize: number;
  mode: number;
}

interface ResolvedZipSafetyLimits {
  maxTotalBytes: number;
  maxSingleFileBytes: number;
  maxEntries: number;
}

function resolveLimits(limits?: ZipSafetyLimits): ResolvedZipSafetyLimits {
  return {
    maxTotalBytes: limits?.maxTotalBytes ?? DEFAULT_ZIP_MAX_TOTAL_BYTES,
    maxSingleFileBytes: limits?.maxSingleFileBytes ?? DEFAULT_ZIP_MAX_SINGLE_FILE_BYTES,
    maxEntries: limits?.maxEntries ?? DEFAULT_ZIP_MAX_ENTRIES,
  };
}

/**
 * 规范化并严格校验 ZIP 内部相对路径，统一为 POSIX 斜杠。
 * 拒绝绝对路径、反斜杠、Windows 盘符、空字节以及 `.` / `..` / 空路径段。
 */
export function normalizeSafeZipPath(
  rawPath: string,
  options?: { allowTrailingSlash?: boolean },
): string {
  if (rawPath.length === 0 || rawPath.includes("\0")) {
    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      `Unsafe zip entry path: ${JSON.stringify(rawPath)}`,
    );
  }
  if (
    rawPath.includes("\\") ||
    rawPath.startsWith("/") ||
    isAbsolute(rawPath) ||
    /^[a-zA-Z]:/u.test(rawPath)
  ) {
    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      `Unsafe zip entry path: ${rawPath}`,
    );
  }
  const hasTrailingSlash = rawPath.endsWith("/");
  if (hasTrailingSlash && !options?.allowTrailingSlash) {
    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      `Unsafe zip entry path: ${rawPath}`,
    );
  }
  const trimmed = hasTrailingSlash ? rawPath.slice(0, -1) : rawPath;
  if (trimmed.length === 0) {
    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      `Unsafe zip entry path: ${rawPath}`,
    );
  }
  const segments = trimmed.split("/");
  if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      `Unsafe zip entry path: ${rawPath}`,
    );
  }
  return segments.join("/");
}

function resolvePathWithinRoot(targetRoot: string, safeRelativePath: string): string {
  const resolvedRoot = resolve(targetRoot);
  const resolvedTarget = resolve(resolvedRoot, ...safeRelativePath.split("/"));
  const rel = relative(resolvedRoot, resolvedTarget);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      `Zip entry escapes target directory: ${safeRelativePath}`,
    );
  }
  return resolvedTarget;
}

function entryUnixMode(entry: yauzl.Entry): number {
  return (entry.externalFileAttributes >>> 16) & 0xffff;
}

function validateZipEntrySafety(
  entry: yauzl.Entry,
  limits: ResolvedZipSafetyLimits,
): { path: string; isDirectory: boolean; mode: number } {
  if (entry.isEncrypted()) {
    throw new DataPortabilityError(
      BACKUP_INVALID_ARCHIVE,
      `Unexpected encrypted zip entry: ${entry.fileName}`,
    );
  }

  const mode = entryUnixMode(entry);
  const fileType = mode & UNIX_FILE_TYPE_MASK;
  if (fileType === UNIX_SYMLINK_MODE) {
    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      `Refusing symlink entry in zip archive: ${entry.fileName}`,
    );
  }
  const isUnix = entry.versionMadeBy >>> 8 === ZIP_VERSION_MADE_BY_UNIX;
  if (
    isUnix &&
    fileType !== 0 &&
    fileType !== UNIX_REGULAR_FILE_MODE &&
    fileType !== UNIX_DIRECTORY_MODE
  ) {
    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      `Refusing special file entry in zip archive: ${entry.fileName}`,
    );
  }

  const isDirectory = entry.fileName.endsWith("/") || fileType === UNIX_DIRECTORY_MODE;
  const normalizedPath = normalizeSafeZipPath(entry.fileName, {
    allowTrailingSlash: isDirectory,
  });

  if (!isDirectory && entry.uncompressedSize > limits.maxSingleFileBytes) {
    throw new DataPortabilityError(
      BACKUP_INVALID_ARCHIVE,
      `Zip entry exceeds single file limit: ${normalizedPath}`,
    );
  }

  return { path: normalizedPath, isDirectory, mode };
}

function isUnsafeZipPathError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return (
    error.message.startsWith("invalid characters in fileName:") ||
    error.message.startsWith("absolute path:") ||
    error.message.startsWith("invalid relative path:")
  );
}

function openZipSource(zipSource: string | Buffer): Promise<yauzl.ZipFile> {
  const options: yauzl.Options = {
    autoClose: false,
    lazyEntries: true,
    validateEntrySizes: true,
    strictFileNames: true,
    decodeStrings: true,
  };
  return new Promise((resolvePromise, rejectPromise) => {
    const callback = (error: Error | null, zipFile: yauzl.ZipFile | undefined) => {
      if (error) {
        rejectPromise(
          new DataPortabilityError(BACKUP_INVALID_ARCHIVE, "Failed to open zip archive", {
            cause: error,
          }),
        );
        return;
      }
      if (!zipFile) {
        rejectPromise(new DataPortabilityError(BACKUP_INVALID_ARCHIVE, "Empty zip archive handle"));
        return;
      }
      resolvePromise(zipFile);
    };
    if (Buffer.isBuffer(zipSource)) {
      yauzl.fromBuffer(zipSource, options, callback);
    } else {
      yauzl.open(zipSource, options, callback);
    }
  });
}

async function readEntryStreamWithLimit(
  zipFile: yauzl.ZipFile,
  entry: yauzl.Entry,
  normalizedPath: string,
  maxSingleFileBytes: number,
  currentTotalBytes: number,
  maxTotalBytes: number,
): Promise<Buffer> {
  return new Promise((resolvePromise, rejectPromise) => {
    zipFile.openReadStream(entry, (error, stream) => {
      if (error || !stream) {
        rejectPromise(
          new DataPortabilityError(
            BACKUP_INVALID_ARCHIVE,
            `Failed to read zip entry: ${normalizedPath}`,
            error ? { cause: error } : undefined,
          ),
        );
        return;
      }
      const chunks: Buffer[] = [];
      let entryBytes = 0;
      let aborted = false;
      const fail = (err: Error) => {
        if (aborted) return;
        aborted = true;
        stream.destroy();
        rejectPromise(err);
      };
      stream.on("data", (chunk: Buffer | string) => {
        if (aborted) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        entryBytes += buf.byteLength;
        // 不能只信任 zip 文件头声明的 uncompressedSize，流式累加真实解压字节防止炸弹绕过。
        if (entryBytes > maxSingleFileBytes) {
          fail(
            new DataPortabilityError(
              BACKUP_INVALID_ARCHIVE,
              `Zip entry exceeds single file size limit: ${normalizedPath}`,
            ),
          );
          return;
        }
        if (currentTotalBytes + entryBytes > maxTotalBytes) {
          fail(
            new DataPortabilityError(
              BACKUP_INVALID_ARCHIVE,
              `Zip archive exceeds total extracted size limit`,
            ),
          );
          return;
        }
        chunks.push(buf);
      });
      stream.once("error", (streamError) => {
        fail(
          streamError instanceof DataPortabilityError
            ? streamError
            : new DataPortabilityError(
                BACKUP_INVALID_ARCHIVE,
                `Failed while streaming zip entry: ${normalizedPath}`,
                { cause: streamError },
              ),
        );
      });
      stream.once("end", () => {
        if (!aborted) {
          resolvePromise(Buffer.concat(chunks));
        }
      });
    });
  });
}

async function assertNoSymlinkAlongRelativePath(
  targetRoot: string,
  safeRelativePath: string,
): Promise<void> {
  const parts = safeRelativePath.split("/");
  let current = resolve(targetRoot);
  for (const part of parts) {
    current = resolve(current, part);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink()) {
        throw new DataPortabilityError(
          DATA_PORTABILITY_UNSAFE_PATH,
          `Refusing to extract through symlink: ${current}`,
        );
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        break;
      }
      throw error;
    }
  }
}

function addRegularFileToZip(
  zipFile: ZipFile,
  filePath: string,
  archivePath: string,
  mode: number,
): void {
  // 局部 yazl 类型声明省略了第三参数，运行时支持通过 options.mode 显式写入普通文件权限位，
  // 防止已解析实体封包后携带特殊文件或符号链接位。
  const addFileWithOptions = zipFile.addFile as (
    realPath: string,
    metadataPath: string,
    options?: { mode?: number },
  ) => void;
  addFileWithOptions.call(zipFile, filePath, archivePath, { mode });
}

async function addEntriesToZipFile(
  zipFile: ZipFile,
  entries: readonly ZipPackEntry[],
  limits?: ZipSafetyLimits,
): Promise<void> {
  const resolvedLimits = resolveLimits(limits);
  if (entries.length > resolvedLimits.maxEntries) {
    throw new DataPortabilityError(
      BACKUP_INVALID_ARCHIVE,
      `Zip archive exceeds max entry limit (${resolvedLimits.maxEntries})`,
    );
  }
  const seenPaths = new Set<string>();
  let totalBytes = 0;
  for (const entry of entries) {
    const safePath = normalizeSafeZipPath(entry.archivePath);
    if (seenPaths.has(safePath)) {
      throw new DataPortabilityError(
        DATA_PORTABILITY_UNSAFE_PATH,
        `Duplicate zip entry path: ${safePath}`,
      );
    }
    seenPaths.add(safePath);
    if ("filePath" in entry) {
      const info = await lstat(entry.filePath);
      if (info.isSymbolicLink() || !info.isFile()) {
        throw new DataPortabilityError(
          DATA_PORTABILITY_UNSAFE_PATH,
          `Refusing non-regular file when packing zip: ${entry.filePath}`,
        );
      }
      if (info.size > resolvedLimits.maxSingleFileBytes) {
        throw new DataPortabilityError(
          BACKUP_INVALID_ARCHIVE,
          `Zip entry exceeds single file limit: ${safePath}`,
        );
      }
      totalBytes += info.size;
      if (totalBytes > resolvedLimits.maxTotalBytes) {
        throw new DataPortabilityError(
          BACKUP_INVALID_ARCHIVE,
          "Zip archive exceeds total uncompressed size limit",
        );
      }
      addRegularFileToZip(
        zipFile,
        entry.filePath,
        safePath,
        UNIX_REGULAR_FILE_MODE | (info.mode & 0o755 || 0o644),
      );
    } else {
      const entrySize = Buffer.byteLength(entry.content, "utf-8");
      if (entrySize > resolvedLimits.maxSingleFileBytes) {
        throw new DataPortabilityError(
          BACKUP_INVALID_ARCHIVE,
          `Zip entry exceeds single file limit: ${safePath}`,
        );
      }
      totalBytes += entrySize;
      if (totalBytes > resolvedLimits.maxTotalBytes) {
        throw new DataPortabilityError(
          BACKUP_INVALID_ARCHIVE,
          "Zip archive exceeds total uncompressed size limit",
        );
      }
      const buf = Buffer.isBuffer(entry.content)
        ? entry.content
        : Buffer.from(entry.content, "utf-8");
      zipFile.addBuffer(buf, safePath);
    }
  }
}

/**
 * 将条目集合流式封包到指定输出路径，拒绝符号链接源、非法归档路径及超出大小或条目上限的归档。
 */
export async function packEntriesToZipFile(
  entries: readonly ZipPackEntry[],
  outputPath: string,
  limits?: ZipSafetyLimits,
): Promise<void> {
  const resolvedLimits = resolveLimits(limits);
  if (entries.length > resolvedLimits.maxEntries) {
    throw new DataPortabilityError(
      BACKUP_INVALID_ARCHIVE,
      `Zip archive exceeds max entry limit (${resolvedLimits.maxEntries})`,
    );
  }
  const resolvedOutput = resolve(outputPath);
  const outputDir = dirname(resolvedOutput);
  await mkdir(outputDir, { recursive: true });
  const tempOutput = join(outputDir, `.${basename(resolvedOutput)}.${randomUUID()}.tmp`);
  const zipFile = new ZipFile();
  const outputPromise = pipeline(
    zipFile.outputStream,
    createWriteStream(tempOutput, { flags: "wx", mode: 0o600 }),
  );
  try {
    await addEntriesToZipFile(zipFile, entries, resolvedLimits);
    zipFile.end();
    await outputPromise;
    await rename(tempOutput, resolvedOutput);
  } catch (error) {
    zipFile.outputStream.destroy(error instanceof Error ? error : new Error(String(error)));
    await outputPromise.catch(() => undefined);
    await rm(tempOutput, { force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * 将条目集合封包到内存 Buffer（供加密信封封包或测试使用），并执行与检视一致的安全上限校验。
 */
export async function packEntriesToZipBuffer(
  entries: readonly ZipPackEntry[],
  limits?: ZipSafetyLimits,
): Promise<Buffer> {
  const resolvedLimits = resolveLimits(limits);
  if (entries.length > resolvedLimits.maxEntries) {
    throw new DataPortabilityError(
      BACKUP_INVALID_ARCHIVE,
      `Zip archive exceeds max entry limit (${resolvedLimits.maxEntries})`,
    );
  }
  const zipFile = new ZipFile();
  const chunks: Buffer[] = [];
  const collectPromise = new Promise<Buffer>((resolvePromise, rejectPromise) => {
    zipFile.outputStream.on("data", (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    zipFile.outputStream.once("error", rejectPromise);
    zipFile.outputStream.once("end", () => resolvePromise(Buffer.concat(chunks)));
  });
  try {
    await addEntriesToZipFile(zipFile, entries, resolvedLimits);
    zipFile.end();
    return await collectPromise;
  } catch (error) {
    zipFile.outputStream.destroy(error instanceof Error ? error : new Error(String(error)));
    await collectPromise.catch(() => undefined);
    throw error;
  }
}

async function iterateZipEntries(
  zipSource: string | Buffer,
  limits: ResolvedZipSafetyLimits,
  onEntry: (
    zipFile: yauzl.ZipFile,
    entry: yauzl.Entry,
    validated: { path: string; isDirectory: boolean; mode: number },
  ) => Promise<void>,
): Promise<void> {
  const zipFile = await openZipSource(zipSource);
  try {
    await new Promise<void>((resolvePromise, rejectPromise) => {
      let settled = false;
      let entryCount = 0;
      const seenFiles = new Set<string>();
      const fail = (err: unknown) => {
        if (settled) return;
        settled = true;
        rejectPromise(err);
      };
      zipFile.once("error", (err) => {
        if (err instanceof DataPortabilityError) {
          fail(err);
          return;
        }
        // yauzl 在触发 entry 事件前会先拒绝绝对路径、反斜杠与 `..` 段，统一映射为路径安全错误码。
        if (isUnsafeZipPathError(err)) {
          fail(new DataPortabilityError(DATA_PORTABILITY_UNSAFE_PATH, err.message, { cause: err }));
          return;
        }
        fail(
          new DataPortabilityError(BACKUP_INVALID_ARCHIVE, "Corrupt zip archive", {
            cause: err,
          }),
        );
      });
      zipFile.once("end", () => {
        if (!settled) {
          settled = true;
          resolvePromise();
        }
      });
      zipFile.on("entry", (entry: yauzl.Entry) => {
        void (async () => {
          try {
            entryCount += 1;
            if (entryCount > limits.maxEntries) {
              throw new DataPortabilityError(
                BACKUP_INVALID_ARCHIVE,
                `Zip archive exceeds max entry limit (${limits.maxEntries})`,
              );
            }
            const validated = validateZipEntrySafety(entry, limits);
            if (!validated.isDirectory) {
              if (seenFiles.has(validated.path)) {
                throw new DataPortabilityError(
                  BACKUP_INVALID_ARCHIVE,
                  `Duplicate zip entry: ${validated.path}`,
                );
              }
              seenFiles.add(validated.path);
            }
            await onEntry(zipFile, entry, validated);
            if (!settled) {
              zipFile.readEntry();
            }
          } catch (error) {
            fail(error);
          }
        })();
      });
      zipFile.readEntry();
    });
  } finally {
    try {
      zipFile.close();
    } catch {
      // ignore close errors during unwind
    }
  }
}

/**
 * 检视 ZIP 条目清单并执行路径穿越、符号链接与条目数安全校验，不解压文件内容。
 */
export async function inspectZipEntries(
  zipSource: string | Buffer,
  limits?: ZipSafetyLimits,
): Promise<ZipEntryMetadata[]> {
  const resolvedLimits = resolveLimits(limits);
  const metadata: ZipEntryMetadata[] = [];
  let declaredTotalBytes = 0;
  await iterateZipEntries(zipSource, resolvedLimits, async (_zipFile, entry, validated) => {
    if (!validated.isDirectory) {
      declaredTotalBytes += entry.uncompressedSize;
      if (declaredTotalBytes > resolvedLimits.maxTotalBytes) {
        throw new DataPortabilityError(
          BACKUP_INVALID_ARCHIVE,
          `Zip archive exceeds total declared size limit`,
        );
      }
    }
    metadata.push({
      path: validated.path,
      isDirectory: validated.isDirectory,
      uncompressedSize: entry.uncompressedSize,
      compressedSize: entry.compressedSize,
      mode: validated.mode,
    });
  });
  return metadata;
}

/**
 * 从 ZIP 归档中安全读取单个文件条目（不落盘全量解压）。
 */
export async function readZipEntryBuffer(
  zipSource: string | Buffer,
  archivePath: string,
  limits?: ZipSafetyLimits,
): Promise<Buffer | null> {
  const targetPath = normalizeSafeZipPath(archivePath);
  const resolvedLimits = resolveLimits(limits);
  let found: Buffer | null = null;
  await iterateZipEntries(zipSource, resolvedLimits, async (zipFile, entry, validated) => {
    if (!validated.isDirectory && validated.path === targetPath) {
      found = await readEntryStreamWithLimit(
        zipFile,
        entry,
        validated.path,
        resolvedLimits.maxSingleFileBytes,
        0,
        resolvedLimits.maxTotalBytes,
      );
    }
  });
  return found;
}

/**
 * 安全解包 ZIP 到目标目录，全程拒绝路径穿越、符号链接、重复文件与超限解压膨胀。
 * 可选 `shouldExtract` 用于跳过无需落盘的条目（如敏感配置与凭据），安全校验仍会覆盖全部条目。
 */
export async function extractZipEntriesSafe(
  zipSource: string | Buffer,
  targetDir: string,
  limits?: ZipSafetyLimits & { shouldExtract?: (archivePath: string) => boolean },
): Promise<{ fileCount: number; totalBytes: number }> {
  const resolvedLimits = resolveLimits(limits);
  const resolvedRoot = resolve(targetDir);
  await mkdir(resolvedRoot, { recursive: true });
  const rootInfo = await lstat(resolvedRoot);
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      `Extract target directory must be a regular directory: ${resolvedRoot}`,
    );
  }

  let fileCount = 0;
  let totalBytes = 0;
  await iterateZipEntries(zipSource, resolvedLimits, async (zipFile, entry, validated) => {
    if (limits?.shouldExtract && !limits.shouldExtract(validated.path)) {
      return;
    }
    const destinationPath = resolvePathWithinRoot(resolvedRoot, validated.path);
    await assertNoSymlinkAlongRelativePath(resolvedRoot, validated.path);
    if (validated.isDirectory) {
      await mkdir(destinationPath, { recursive: true });
      return;
    }
    const content = await readEntryStreamWithLimit(
      zipFile,
      entry,
      validated.path,
      resolvedLimits.maxSingleFileBytes,
      totalBytes,
      resolvedLimits.maxTotalBytes,
    );
    totalBytes += content.byteLength;
    fileCount += 1;
    await mkdir(dirname(destinationPath), { recursive: true });
    await assertNoSymlinkAlongRelativePath(resolvedRoot, validated.path);
    const safeMode = validated.mode ? validated.mode & 0o755 : 0o644;
    await writeFileAtomically(destinationPath, content, safeMode || 0o644);
  });

  return { fileCount, totalBytes };
}
