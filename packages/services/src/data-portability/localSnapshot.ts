import { chmod, copyFile, lstat, mkdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  DATA_PORTABILITY_UNSAFE_PATH,
  DATA_PORTABILITY_MODULE_IDS,
  normalizeDataPortabilitySelection,
  type DataPortabilityModuleId,
  type DataPortabilityModuleSelection,
} from "@zcode/shared";
import { writeFileAtomically } from "#src/fs/atomicFileUtils.js";
import { collectPortableAssetFiles } from "./agentAssetsAndMemories.js";
import { DataPortabilityError } from "./errors.js";
import type { LocalDataPaths } from "./paths.js";
import { createConsistentSqliteSnapshot } from "./sqliteMerge.js";

export interface LocalSnapshotMetadata {
  createdAt: number;
  sourceDataRootDir: string;
  modules: DataPortabilityModuleId[];
  includesApiKeys: boolean;
  files: string[];
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, "0");
}

function formatSnapshotTimestamp(now: Date): string {
  return (
    `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}` +
    `-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}` +
    `-${pad(now.getUTCMilliseconds(), 3)}`
  );
}

function isNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

async function copyRegularFileIfExists(
  sourcePath: string,
  destinationPath: string,
  mode?: number,
): Promise<boolean> {
  let info;
  try {
    info = await lstat(sourcePath);
  } catch (error) {
    if (isNotFoundError(error)) {
      return false;
    }
    throw error;
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      `Refusing non-regular file during local snapshot: ${sourcePath}`,
    );
  }
  await mkdir(dirname(destinationPath), { recursive: true });
  await copyFile(sourcePath, destinationPath);
  if (mode !== undefined) {
    await chmod(destinationPath, mode);
  }
  return true;
}

async function allocateSnapshotDir(backupRootDir: string, now: Date): Promise<string> {
  const resolvedBackupRoot = resolve(backupRootDir);
  await mkdir(resolvedBackupRoot, { recursive: true });
  const baseName = `pre-import-${formatSnapshotTimestamp(now)}`;
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const name = attempt === 0 ? baseName : `${baseName}-${attempt}`;
    const candidate = join(resolvedBackupRoot, name);
    try {
      await mkdir(candidate, { recursive: false });
      return candidate;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        continue;
      }
      throw error;
    }
  }
  throw new Error(`Unable to allocate unique snapshot directory under ${resolvedBackupRoot}`);
}

/**
 * 在写入前为本次勾选模块创建真实本地时间戳快照：
 * `<backupRootDir>/pre-import-<YYYYMMDD-HHmmss-SSS>/`。
 * SQLite 数据库一律通过 `VACUUM INTO` 生成单文件一致快照，失败时清理半成品目录。
 */
export async function createPreImportLocalSnapshot(
  paths: LocalDataPaths,
  selection: DataPortabilityModuleSelection,
  now: Date = new Date(),
): Promise<string> {
  const normalized = normalizeDataPortabilitySelection(selection);
  const snapshotDir = await allocateSnapshotDir(paths.backupRootDir, now);
  const capturedFiles: string[] = [];
  const selectedModules = DATA_PORTABILITY_MODULE_IDS.filter((id) => normalized[id]);

  try {
    if (normalized.sessions) {
      try {
        await lstat(paths.tasksIndexDbPath);
        await createConsistentSqliteSnapshot(
          paths.tasksIndexDbPath,
          join(snapshotDir, "v2", "tasks-index.sqlite"),
        );
        capturedFiles.push("v2/tasks-index.sqlite");
      } catch (error) {
        if (!isNotFoundError(error)) {
          throw error;
        }
      }
      try {
        await lstat(paths.cliDbPath);
        await createConsistentSqliteSnapshot(
          paths.cliDbPath,
          join(snapshotDir, "cli", "db", "db.sqlite"),
        );
        capturedFiles.push("cli/db/db.sqlite");
      } catch (error) {
        if (!isNotFoundError(error)) {
          throw error;
        }
      }
    }

    if (normalized.settings) {
      if (
        await copyRegularFileIfExists(
          paths.settingsFilePath,
          join(snapshotDir, "v2", "setting.json"),
        )
      ) {
        capturedFiles.push("v2/setting.json");
      }
    }

    if (normalized.providers) {
      if (
        await copyRegularFileIfExists(
          paths.providerConfigFilePath,
          join(snapshotDir, "v2", "provider_config.json"),
        )
      ) {
        capturedFiles.push("v2/provider_config.json");
      }
      if (normalized.includeApiKeys) {
        if (
          await copyRegularFileIfExists(
            paths.credentialsFilePath,
            join(snapshotDir, "v2", "credentials.json"),
            0o600,
          )
        ) {
          capturedFiles.push("v2/credentials.json");
        }
      }
    }

    if (normalized.agentAssets) {
      const assetFiles = await collectPortableAssetFiles(paths.dataRootDir, "agentAssets");
      for (const relPath of assetFiles) {
        if (
          await copyRegularFileIfExists(
            join(paths.dataRootDir, ...relPath.split("/")),
            join(snapshotDir, ...relPath.split("/")),
          )
        ) {
          capturedFiles.push(relPath);
        }
      }
      if (
        await copyRegularFileIfExists(
          paths.cliConfigFilePath,
          join(snapshotDir, "cli", "config.json"),
          0o600,
        )
      ) {
        capturedFiles.push("cli/config.json");
      }
    }

    if (normalized.memories) {
      const memoryFiles = await collectPortableAssetFiles(paths.dataRootDir, "memories");
      for (const relPath of memoryFiles) {
        if (
          await copyRegularFileIfExists(
            join(paths.dataRootDir, ...relPath.split("/")),
            join(snapshotDir, ...relPath.split("/")),
          )
        ) {
          capturedFiles.push(relPath);
        }
      }
    }

    const metadata: LocalSnapshotMetadata = {
      createdAt: now.getTime(),
      sourceDataRootDir: resolve(paths.dataRootDir),
      modules: selectedModules,
      includesApiKeys: normalized.includeApiKeys,
      files: capturedFiles.sort(),
    };
    await writeFileAtomically(
      join(snapshotDir, "snapshot-meta.json"),
      Buffer.from(`${JSON.stringify(metadata, null, 2)}\n`, "utf-8"),
      0o600,
    );
    return snapshotDir;
  } catch (error) {
    await rm(snapshotDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}
