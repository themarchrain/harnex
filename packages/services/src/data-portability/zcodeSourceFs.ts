import type { Stats } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { DATA_PORTABILITY_UNSAFE_PATH } from "@zcode/shared";
import { DataPortabilityError } from "./errors.js";
import type { LocalDataPaths } from "./paths.js";

export function isNotFoundError(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "ENOENT";
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSameOrParentDir(parent: string, child: string): boolean {
  const norm = (p: string) =>
    process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p);
  const rel = relative(norm(parent), norm(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

async function resolveCanonicalPathForOverlap(pathValue: string): Promise<string> {
  let current = resolve(pathValue);
  const trailing: string[] = [];
  while (true) {
    try {
      const base = await realpath(current);
      return trailing.length === 0 ? base : join(base, ...trailing.reverse());
    } catch (error) {
      const parent = dirname(current);
      if (!isNotFoundError(error) || parent === current) return resolve(pathValue);
      trailing.push(current.slice(parent.length).replace(/^[/\\]+/, ""));
      current = parent;
    }
  }
}

export async function lstatIfExists(filePath: string): Promise<Stats | null> {
  try {
    return await lstat(filePath);
  } catch (error) {
    if (isNotFoundError(error)) return null;
    throw error;
  }
}

export async function isRegularDirectoryIfExists(dirPath: string): Promise<boolean> {
  const info = await lstatIfExists(dirPath);
  return Boolean(info && !info.isSymbolicLink() && info.isDirectory());
}

export async function hasZCodeDataLayout(dirPath: string): Promise<boolean> {
  return (
    (await isRegularDirectoryIfExists(join(dirPath, "v2"))) ||
    (await isRegularDirectoryIfExists(join(dirPath, "cli")))
  );
}

export async function assertRegularDirectory(dirPath: string, label: string): Promise<string> {
  const resolvedDir = resolve(dirPath);
  const info = await lstatIfExists(resolvedDir);
  if (!info) {
    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      `${label} does not exist: ${resolvedDir}`,
    );
  }
  if (info.isSymbolicLink()) {
    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      `${label} cannot be a symbolic link: ${resolvedDir}`,
    );
  }
  if (!info.isDirectory()) {
    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      `${label} is not a directory: ${resolvedDir}`,
    );
  }
  return resolvedDir;
}

export async function assertRegularFileIfExists(filePath: string, label: string): Promise<boolean> {
  const info = await lstatIfExists(filePath);
  if (!info) return false;
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      `Refusing non-regular ${label}: ${filePath}`,
    );
  }
  return true;
}

export async function assertNoPathOverlap(
  sourceDir: string,
  targetPaths: LocalDataPaths,
): Promise<void> {
  const src = resolve(sourceDir);
  const protectedRoots: Array<{ label: string; path: string }> = [];
  const seenRoots = new Set<string>();
  const addProtectedRoot = (label: string, rawPath: string) => {
    const resolvedPath = resolve(rawPath);
    if (seenRoots.has(resolvedPath)) return;
    seenRoots.add(resolvedPath);
    protectedRoots.push({ label, path: resolvedPath });
  };
  addProtectedRoot("data directory", targetPaths.dataRootDir);
  addProtectedRoot("settings directory", dirname(dirname(targetPaths.settingsFilePath)));
  addProtectedRoot("credentials directory", dirname(dirname(targetPaths.credentialsFilePath)));

  const canonicalSrc = await resolveCanonicalPathForOverlap(src);
  for (const root of protectedRoots) {
    const canonicalRoot = await resolveCanonicalPathForOverlap(root.path);
    if (
      isSameOrParentDir(src, root.path) ||
      isSameOrParentDir(root.path, src) ||
      isSameOrParentDir(canonicalSrc, canonicalRoot) ||
      isSameOrParentDir(canonicalRoot, canonicalSrc)
    ) {
      throw new DataPortabilityError(
        DATA_PORTABILITY_UNSAFE_PATH,
        `Source directory (${src}) overlaps with Harnex ${root.label} (${root.path})`,
      );
    }
  }
}
