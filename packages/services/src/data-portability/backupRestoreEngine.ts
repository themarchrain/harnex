import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  BACKUP_INVALID_ARCHIVE,
  BACKUP_INVALID_PASSWORD,
  BACKUP_PASSWORD_REQUIRED,
  DATA_PORTABILITY_MODULE_IDS,
  normalizeDataPortabilitySelection,
  type BackupArchiveManifest,
  type BackupExportRequest,
  type BackupExportResult,
  type BackupInspectRequest,
  type BackupInspectResult,
  type BackupRestoreRequest,
  type DataPortabilityApplyResult,
  type DataPortabilityConflictStrategy,
  type DataPortabilityDryRunReport,
  type DataPortabilityModuleDryRunRow,
} from "@zcode/shared";
import type { ICredentialService } from "#src/credential/credential.js";
import { writeFileAtomically } from "#src/fs/atomicFileUtils.js";
import {
  applyCliConfigMerge,
  applyDirectoryAssetsMerge,
  collectPortableAssetEntries,
  extractPortableCliConfig,
  formatMaterializedSymlinkWarning,
  previewCliConfigMerge,
  previewDirectoryAssetsMerge,
} from "./agentAssetsAndMemories.js";
import {
  MIN_BACKUP_PASSWORD_LENGTH,
  decryptArchiveBuffer,
  encryptArchiveBuffer,
  isEncryptedArchiveEnvelope,
} from "./archiveCrypto.js";
import {
  CLI_CONFIG_PATH,
  CLI_DB_PATH,
  MANIFEST_PATH,
  PORTABLE_API_KEYS_PATH,
  PROVIDER_CONFIG_PATH,
  SETTINGS_PATH,
  TASKS_INDEX_PATH,
  assertRegularFileIfExists,
  assertValidBackupPassword,
  buildPortableCliConfigPayload,
  computeLocalSummary,
  countCliConfigAssets,
  countMemoryWorkspaces,
  decodeAndValidateArchive,
  hasAnySelectedModule,
  intersectWithManifest,
  joinArchivePath,
  listPortableCredentialKeys,
  parseAndValidateManifest,
  parsePortableApiKeys,
  readArchiveFile,
  readJsonFromZipOrNull,
  readJsonOrNull,
  readTasksIndexCounts,
  writeJsonAtomically,
  type DecodedBackupArchive,
} from "./backupArchiveManifest.js";
import type { IDataPortabilityService } from "./contract.js";
import { DataPortabilityError, isDataPortabilityError } from "./errors.js";
import { createPreImportLocalSnapshot } from "./localSnapshot.js";
import type { LocalDataPaths } from "./paths.js";
import {
  isPortableProviderApiKeyCredentialKey,
  mergeProviderConfigObjects,
  previewProviderConfigMerge,
  sanitizeProviderConfigObject,
} from "./providerConfigPortability.js";
import {
  mergeSettingsObject,
  previewSettingsMerge,
  sanitizeSettingsObject,
} from "./settingsWhitelist.js";
import {
  CLI_DB_MERGE_OPTIONS,
  TASKS_INDEX_MERGE_OPTIONS,
  applySessionsDualDbMerge,
  createConsistentSqliteSnapshot,
  previewSqliteMerge,
} from "./sqliteMerge.js";
import {
  extractZipEntriesSafe,
  inspectZipEntries,
  packEntriesToZipBuffer,
  packEntriesToZipFile,
  readZipEntryBuffer,
  type ZipPackEntry,
} from "./zipArchive.js";

export interface BackupRestoreEngineDependencies {
  readonly getPaths: () => LocalDataPaths;
  readonly credentialService: Pick<ICredentialService, "load" | "save">;
  readonly appVersion: string;
  readonly now?: () => number;
}

export type BackupRestoreEngine = Pick<
  IDataPortabilityService,
  | "getLocalSummary"
  | "exportBackup"
  | "inspectBackup"
  | "previewBackupRestore"
  | "applyBackupRestore"
>;

type RestoreMode = "preview" | "apply";

async function restoreSessionsModule(
  tempDir: string,
  paths: LocalDataPaths,
  mode: RestoreMode,
  warnings: string[],
): Promise<DataPortabilityModuleDryRunRow> {
  const srcTasksIndex = joinArchivePath(tempDir, TASKS_INDEX_PATH);
  const srcCliDb = joinArchivePath(tempDir, CLI_DB_PATH);
  const hasTasksIndex = await assertRegularFileIfExists(srcTasksIndex);
  const hasCliDb = await assertRegularFileIfExists(srcCliDb);
  let willAdd = 0;
  let willSkip = 0;
  if (mode === "apply") {
    const res = await applySessionsDualDbMerge({
      sourceTasksIndexPath: hasTasksIndex ? srcTasksIndex : null,
      targetTasksIndexPath: paths.tasksIndexDbPath,
      sourceCliDbPath: hasCliDb ? srcCliDb : null,
      targetCliDbPath: paths.cliDbPath,
    });
    willAdd = res.totalWillAdd;
    willSkip = res.totalWillSkip;
    warnings.push(...res.warnings);
  } else {
    for (const [exists, srcPath, targetPath, options] of [
      [hasTasksIndex, srcTasksIndex, paths.tasksIndexDbPath, TASKS_INDEX_MERGE_OPTIONS],
      [hasCliDb, srcCliDb, paths.cliDbPath, CLI_DB_MERGE_OPTIONS],
    ] as const) {
      if (!exists) continue;
      const res = await previewSqliteMerge(srcPath, targetPath, options);
      willAdd += res.totalWillAdd;
      willSkip += res.totalWillSkip;
      warnings.push(...res.warnings);
    }
  }
  return {
    moduleId: "sessions",
    willAdd,
    willSkip,
    willOverwrite: 0,
    note: "Incremental merge by ID",
  };
}

async function restoreSettingsModule(
  decoded: DecodedBackupArchive,
  paths: LocalDataPaths,
  strategy: DataPortabilityConflictStrategy,
  mode: RestoreMode,
): Promise<DataPortabilityModuleDryRunRow> {
  const srcSettings = await readJsonFromZipOrNull(decoded.zipBuffer, SETTINGS_PATH);
  if (!srcSettings) return { moduleId: "settings", willAdd: 0, willSkip: 0, willOverwrite: 0 };
  const targetSettings = (await readJsonOrNull(paths.settingsFilePath)) ?? {};
  if (mode === "preview") {
    const preview = previewSettingsMerge(srcSettings, targetSettings, strategy);
    return {
      moduleId: "settings",
      willAdd: preview.willAdd,
      willSkip: preview.willSkip,
      willOverwrite: preview.willOverwrite,
    };
  }
  const merged = mergeSettingsObject(srcSettings, targetSettings, strategy);
  if (merged.willAdd > 0 || merged.willOverwrite > 0) {
    await writeJsonAtomically(paths.settingsFilePath, merged.merged);
  }
  return {
    moduleId: "settings",
    willAdd: merged.willAdd,
    willSkip: merged.willSkip,
    willOverwrite: merged.willOverwrite,
  };
}

async function restoreCredentialsEntries(
  decoded: DecodedBackupArchive,
  paths: LocalDataPaths,
  credentialService: Pick<ICredentialService, "load" | "save">,
  strategy: DataPortabilityConflictStrategy,
  mode: RestoreMode,
  warnings: string[],
): Promise<{ add: number; skip: number; overwrite: number }> {
  const credBuf = await readZipEntryBuffer(decoded.zipBuffer, PORTABLE_API_KEYS_PATH);
  if (!credBuf) return { add: 0, skip: 0, overwrite: 0 };
  const { entries, droppedKeys } = parsePortableApiKeys(credBuf);
  if (droppedKeys.length > 0) {
    warnings.push(`Excluded non-portable credential keys: ${droppedKeys.join(", ")}`);
  }
  let add = 0;
  let skip = 0;
  let overwrite = 0;
  if (mode === "preview") {
    // 预演仅读取目标 credentials.json 键名判断是否存在，不解密也不触碰钥匙串。
    const targetKeys = (await readJsonOrNull(paths.credentialsFilePath)) ?? {};
    for (const [key] of entries) {
      if (!Object.hasOwn(targetKeys, key)) add += 1;
      else if (strategy === "overwrite") overwrite += 1;
      else skip += 1;
    }
    return { add, skip, overwrite };
  }
  for (const [key, value] of entries) {
    if (!isPortableProviderApiKeyCredentialKey(key)) continue;
    const existing = await credentialService.load(key);
    const hasExisting = typeof existing === "string" && existing.length > 0;
    if ((hasExisting && strategy === "merge") || existing === value) {
      skip += 1;
      continue;
    }
    await credentialService.save(key, value);
    if (hasExisting) overwrite += 1;
    else add += 1;
  }
  return { add, skip, overwrite };
}

async function restoreProvidersModule(
  decoded: DecodedBackupArchive,
  paths: LocalDataPaths,
  credentialService: Pick<ICredentialService, "load" | "save">,
  strategy: DataPortabilityConflictStrategy,
  includeApiKeys: boolean,
  mode: RestoreMode,
  warnings: string[],
): Promise<DataPortabilityModuleDryRunRow> {
  const srcProvider = await readJsonFromZipOrNull(decoded.zipBuffer, PROVIDER_CONFIG_PATH);
  let willAdd = 0;
  let willSkip = 0;
  let willOverwrite = 0;
  let apiKeyAddCount = 0;
  let apiKeySkipCount = 0;
  let apiKeyOverwriteCount = 0;

  if (srcProvider) {
    const targetProvider = (await readJsonOrNull(paths.providerConfigFilePath)) ?? {};
    const options = { includeApiKeys };
    const result =
      mode === "apply"
        ? mergeProviderConfigObjects(srcProvider, targetProvider, strategy, options)
        : null;
    const summary =
      result ?? previewProviderConfigMerge(srcProvider, targetProvider, strategy, options);
    if (result && (result.willAdd > 0 || result.willOverwrite > 0)) {
      await writeJsonAtomically(paths.providerConfigFilePath, result.merged);
    }
    ({ willAdd, willSkip, willOverwrite, apiKeyAddCount, apiKeySkipCount, apiKeyOverwriteCount } =
      summary);
    warnings.push(...summary.warnings);
  }
  if (includeApiKeys && decoded.hasPortableApiKeysEntry) {
    const credStats = await restoreCredentialsEntries(
      decoded,
      paths,
      credentialService,
      strategy,
      mode,
      warnings,
    );
    apiKeyAddCount += credStats.add;
    apiKeySkipCount += credStats.skip;
    apiKeyOverwriteCount += credStats.overwrite;
  }
  return {
    moduleId: "providers",
    willAdd,
    willSkip,
    willOverwrite,
    includesApiKeys: includeApiKeys,
    apiKeyAddCount,
    apiKeySkipCount,
    apiKeyOverwriteCount,
  };
}

function isAgentAssetArchivePath(archivePath: string): boolean {
  return (
    archivePath === "AGENTS.md" ||
    archivePath === CLI_CONFIG_PATH ||
    archivePath.startsWith("skills/") ||
    archivePath.startsWith("commands/") ||
    archivePath.startsWith("agents/") ||
    archivePath.startsWith("cli/plugins/")
  );
}

function symlinkNote(count: number): { note?: string } {
  return count > 0 ? { note: `Materialized ${count} symlinked file(s)` } : {};
}

async function restoreAgentAssetsModule(
  tempDir: string,
  paths: LocalDataPaths,
  strategy: DataPortabilityConflictStrategy,
  mode: RestoreMode,
  warnings: string[],
  manifestSymlinkCount: number,
): Promise<DataPortabilityModuleDryRunRow> {
  const assetRun = mode === "apply" ? applyDirectoryAssetsMerge : previewDirectoryAssetsMerge;
  const assetSummary = await assetRun(tempDir, paths.dataRootDir, "agentAssets", strategy);
  warnings.push(...assetSummary.warnings);
  let { willAdd, willSkip, willOverwrite } = assetSummary;

  const srcCliConfig = joinArchivePath(tempDir, CLI_CONFIG_PATH);
  if (await assertRegularFileIfExists(srcCliConfig)) {
    const cliRun = mode === "apply" ? applyCliConfigMerge : previewCliConfigMerge;
    const cliSummary = await cliRun(srcCliConfig, paths.cliConfigFilePath, strategy);
    willAdd += cliSummary.willAdd;
    willSkip += cliSummary.willSkip;
    willOverwrite += cliSummary.willOverwrite;
    if (cliSummary.filteredPluginIds.length > 0) {
      warnings.push(`Excluded removed plugins: ${cliSummary.filteredPluginIds.join(", ")}`);
    }
  }
  return {
    moduleId: "agentAssets",
    willAdd,
    willSkip,
    willOverwrite,
    ...symlinkNote(manifestSymlinkCount),
  };
}

/**
 * 创建同软件备份与还原引擎。
 * 全部本地读写均通过 `deps.getPaths()` 与注入的 `deps.credentialService` 完成，不隐式访问默认家目录。
 */
export function createBackupRestoreEngine(
  deps: BackupRestoreEngineDependencies,
): BackupRestoreEngine {
  const now = deps.now ?? Date.now;

  async function executeRestore(
    request: BackupRestoreRequest,
    mode: RestoreMode,
  ): Promise<{
    snapshotDir: string;
    modules: DataPortabilityModuleDryRunRow[];
    warnings: string[];
  }> {
    const decoded = await decodeAndValidateArchive(request.archivePath, request.password);
    const effective = intersectWithManifest(request.selection, decoded);
    if (!hasAnySelectedModule(effective)) {
      if (mode === "apply") {
        throw new DataPortabilityError(
          BACKUP_INVALID_ARCHIVE,
          "No available backup modules selected for restore",
        );
      }
      return { snapshotDir: "", modules: [], warnings: [] };
    }

    const paths = deps.getPaths();
    const modules: DataPortabilityModuleDryRunRow[] = [];
    const warnings: string[] = [];
    const needsTempExtract = effective.sessions || effective.agentAssets || effective.memories;
    const shouldExtract = (archivePath: string): boolean => {
      // 敏感配置与凭据始终走内存 readZipEntryBuffer，绝不解包落盘到临时目录。
      if (
        archivePath === MANIFEST_PATH ||
        archivePath === SETTINGS_PATH ||
        archivePath === PROVIDER_CONFIG_PATH ||
        archivePath === PORTABLE_API_KEYS_PATH ||
        archivePath.startsWith("credentials/")
      ) {
        return false;
      }
      if (archivePath === TASKS_INDEX_PATH || archivePath === CLI_DB_PATH) {
        return effective.sessions;
      }
      if (archivePath.startsWith("cli/memories/")) {
        return effective.memories;
      }
      if (isAgentAssetArchivePath(archivePath)) {
        return effective.agentAssets;
      }
      return false;
    };

    let agentAssetSymlinkCount = 0;
    let memorySymlinkCount = 0;
    for (const source of decoded.manifest.symlinkSources ?? []) {
      const isMemory = source.archivePath.startsWith("cli/memories/");
      const isAgent = isAgentAssetArchivePath(source.archivePath);
      if ((effective.memories && isMemory) || (effective.agentAssets && isAgent)) {
        warnings.push(formatMaterializedSymlinkWarning(source.archivePath, source.targetPath));
        if (isMemory) memorySymlinkCount += 1;
        else if (isAgent) agentAssetSymlinkCount += 1;
      }
    }

    const tempDir = needsTempExtract
      ? await mkdtemp(join(tmpdir(), `harnex-backup-${mode}-`))
      : null;
    try {
      if (tempDir) {
        await extractZipEntriesSafe(decoded.zipBuffer, tempDir, { shouldExtract });
      }

      // 实际写入任何目标文件前，先留存本机时间戳快照。
      const snapshotDir =
        mode === "apply"
          ? await createPreImportLocalSnapshot(paths, effective, new Date(now()))
          : "";

      if (effective.sessions && tempDir) {
        modules.push(await restoreSessionsModule(tempDir, paths, mode, warnings));
      }
      if (effective.settings) {
        modules.push(await restoreSettingsModule(decoded, paths, request.strategy, mode));
      }
      if (effective.providers) {
        modules.push(
          await restoreProvidersModule(
            decoded,
            paths,
            deps.credentialService,
            request.strategy,
            effective.includeApiKeys,
            mode,
            warnings,
          ),
        );
      }
      if (effective.agentAssets && tempDir) {
        modules.push(
          await restoreAgentAssetsModule(
            tempDir,
            paths,
            request.strategy,
            mode,
            warnings,
            agentAssetSymlinkCount,
          ),
        );
      }
      if (effective.memories && tempDir) {
        const memRun = mode === "apply" ? applyDirectoryAssetsMerge : previewDirectoryAssetsMerge;
        const memSummary = await memRun(tempDir, paths.dataRootDir, "memories", request.strategy);
        warnings.push(...memSummary.warnings);
        modules.push({
          moduleId: "memories",
          willAdd: memSummary.willAdd,
          willSkip: memSummary.willSkip,
          willOverwrite: memSummary.willOverwrite,
          ...symlinkNote(memorySymlinkCount),
        });
      }
      return { snapshotDir, modules, warnings };
    } finally {
      if (tempDir) {
        await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  async function exportBackup(request: BackupExportRequest): Promise<BackupExportResult> {
    if (typeof request.outputPath !== "string" || request.outputPath.trim().length === 0) {
      throw new DataPortabilityError(BACKUP_INVALID_ARCHIVE, "Backup output path is empty");
    }
    const selection = normalizeDataPortabilitySelection(request.selection);
    const selectedModules = DATA_PORTABILITY_MODULE_IDS.filter((id) => selection[id]);
    if (selectedModules.length === 0) {
      throw new DataPortabilityError(
        BACKUP_INVALID_ARCHIVE,
        "At least one backup module must be selected",
      );
    }
    // 敏感项口令校验必须先于任何凭据读取与目标文件写入。
    if (selection.includeApiKeys) assertValidBackupPassword(request.password);

    const paths = deps.getPaths();
    const resolvedOutput = resolve(request.outputPath);
    const tempDir = await mkdtemp(join(tmpdir(), "harnex-backup-export-"));
    try {
      const entries: ZipPackEntry[] = [];
      let projectCount = 0;
      let sessionCount = 0;
      let settingsFieldCount = 0;
      let providerCount = 0;
      let apiKeyCount = 0;
      let agentAssetCount = 0;
      let memoryWorkspaceCount = 0;

      if (selection.sessions) {
        if (await assertRegularFileIfExists(paths.tasksIndexDbPath)) {
          const snap = join(tempDir, "tasks-index.sqlite");
          await createConsistentSqliteSnapshot(paths.tasksIndexDbPath, snap);
          ({ projectCount, sessionCount } = readTasksIndexCounts(snap));
          entries.push({ archivePath: TASKS_INDEX_PATH, filePath: snap });
        }
        if (await assertRegularFileIfExists(paths.cliDbPath)) {
          const snap = join(tempDir, "cli-db.sqlite");
          await createConsistentSqliteSnapshot(paths.cliDbPath, snap);
          entries.push({ archivePath: CLI_DB_PATH, filePath: snap });
        }
      }
      if (selection.settings) {
        const rawSettings = await readJsonOrNull(paths.settingsFilePath);
        if (rawSettings) {
          const { sanitized } = sanitizeSettingsObject(rawSettings);
          settingsFieldCount = Object.keys(sanitized).length;
          entries.push({
            archivePath: SETTINGS_PATH,
            content: `${JSON.stringify(sanitized, null, 2)}\n`,
          });
        }
      }
      if (selection.providers) {
        const rawProvider = await readJsonOrNull(paths.providerConfigFilePath);
        if (rawProvider) {
          const cleaned = sanitizeProviderConfigObject(rawProvider, {
            includeApiKeys: selection.includeApiKeys,
          });
          providerCount = cleaned.providerCount;
          apiKeyCount += cleaned.apiKeyCount;
          entries.push({
            archivePath: PROVIDER_CONFIG_PATH,
            content: `${JSON.stringify(cleaned.sanitized, null, 2)}\n`,
          });
        }
        if (selection.includeApiKeys) {
          const credKeys = await listPortableCredentialKeys(paths.credentialsFilePath);
          const exportedCreds: Record<string, string> = {};
          for (const key of credKeys) {
            const secret = await deps.credentialService.load(key);
            if (typeof secret === "string" && secret.length > 0) exportedCreds[key] = secret;
          }
          const exportedCount = Object.keys(exportedCreds).length;
          if (exportedCount > 0) {
            apiKeyCount += exportedCount;
            // 明文凭据仅在内存中序列化封包，禁止落盘到临时目录。
            entries.push({
              archivePath: PORTABLE_API_KEYS_PATH,
              content: `${JSON.stringify(exportedCreds, null, 2)}\n`,
            });
          }
        }
      }
      const symlinkSources: Array<{ archivePath: string; targetPath: string }> = [];
      const exportWarnings: string[] = [];

      if (selection.agentAssets) {
        const assetResult = await collectPortableAssetEntries(paths.dataRootDir, "agentAssets");
        agentAssetCount += assetResult.files.length;
        symlinkSources.push(...assetResult.symlinkSources);
        exportWarnings.push(...assetResult.warnings);
        for (const file of assetResult.files) {
          entries.push({ archivePath: file.relativePath, filePath: file.resolvedPath });
        }
        const rawCliConfig = await readJsonOrNull(paths.cliConfigFilePath);
        const payload = rawCliConfig ? buildPortableCliConfigPayload(rawCliConfig) : null;
        if (rawCliConfig) {
          const { filteredPluginIds } = extractPortableCliConfig(rawCliConfig);
          if (filteredPluginIds.length > 0) {
            exportWarnings.push(`Excluded removed plugins: ${filteredPluginIds.join(", ")}`);
          }
        }
        if (rawCliConfig && payload) {
          agentAssetCount += countCliConfigAssets(rawCliConfig);
          entries.push({
            archivePath: CLI_CONFIG_PATH,
            content: `${JSON.stringify(payload, null, 2)}\n`,
          });
        }
      }
      if (selection.memories) {
        const memoryResult = await collectPortableAssetEntries(paths.dataRootDir, "memories");
        memoryWorkspaceCount = countMemoryWorkspaces(
          memoryResult.files.map((item) => item.relativePath),
        );
        symlinkSources.push(...memoryResult.symlinkSources);
        exportWarnings.push(...memoryResult.warnings);
        for (const file of memoryResult.files) {
          entries.push({ archivePath: file.relativePath, filePath: file.resolvedPath });
        }
      }
      symlinkSources.sort(
        (a, b) =>
          a.archivePath.localeCompare(b.archivePath) || a.targetPath.localeCompare(b.targetPath),
      );
      const warnings = [...new Set(exportWarnings)];

      const manifest: BackupArchiveManifest = {
        formatVersion: 1,
        app: "harnex",
        appVersion: deps.appVersion,
        createdAt: now(),
        encrypted: selection.includeApiKeys,
        includesApiKeys: selection.includeApiKeys,
        modules: selectedModules,
        summary: {
          projectCount,
          sessionCount,
          hasSettings: settingsFieldCount > 0,
          settingsFieldCount,
          providerCount,
          apiKeyCount,
          agentAssetCount,
          memoryWorkspaceCount,
        },
        ...(symlinkSources.length > 0 ? { symlinkSources } : {}),
      };
      const allEntries: ZipPackEntry[] = [
        { archivePath: MANIFEST_PATH, content: `${JSON.stringify(manifest, null, 2)}\n` },
        ...entries,
      ];
      if (selection.includeApiKeys) {
        const envelope = encryptArchiveBuffer(
          await packEntriesToZipBuffer(allEntries),
          request.password!,
        );
        await mkdir(dirname(resolvedOutput), { recursive: true });
        await writeFileAtomically(resolvedOutput, envelope, 0o600);
      } else {
        await packEntriesToZipFile(allEntries, resolvedOutput);
      }
      const { size } = await stat(resolvedOutput);
      return {
        outputPath: resolvedOutput,
        byteSize: size,
        encrypted: selection.includeApiKeys,
        manifest,
        warnings,
      };
    } finally {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async function inspectBackup(request: BackupInspectRequest): Promise<BackupInspectResult> {
    let rawEnvelope: Buffer;
    try {
      rawEnvelope = await readArchiveFile(request.archivePath);
    } catch (error) {
      return {
        status: "invalidArchive",
        encrypted: false,
        errorCode: BACKUP_INVALID_ARCHIVE,
        message: isDataPortabilityError(error) ? error.message : "Unable to read backup archive",
      };
    }

    const encrypted = isEncryptedArchiveEnvelope(rawEnvelope);
    let zipBuffer = rawEnvelope;
    if (encrypted) {
      if (typeof request.password !== "string" || request.password.length === 0) {
        return { status: "passwordRequired", encrypted: true };
      }
      try {
        zipBuffer = decryptArchiveBuffer(rawEnvelope, request.password);
      } catch (error) {
        if (isDataPortabilityError(error) && error.code === BACKUP_INVALID_ARCHIVE) {
          return {
            status: "invalidArchive",
            encrypted: true,
            errorCode: BACKUP_INVALID_ARCHIVE,
            message: error.message,
          };
        }
        return {
          status: "invalidPassword",
          encrypted: true,
          errorCode: BACKUP_INVALID_PASSWORD,
          message:
            isDataPortabilityError(error) && error.code === BACKUP_PASSWORD_REQUIRED
              ? `Backup password must be at least ${MIN_BACKUP_PASSWORD_LENGTH} characters`
              : "Invalid backup password or corrupted archive authentication tag",
        };
      }
    }

    try {
      const entries = await inspectZipEntries(zipBuffer);
      if (
        !encrypted &&
        entries.some((entry) => !entry.isDirectory && entry.path === PORTABLE_API_KEYS_PATH)
      ) {
        return {
          status: "invalidArchive",
          encrypted: false,
          errorCode: BACKUP_INVALID_ARCHIVE,
          message: "Unencrypted backup archive must not contain credentials",
        };
      }
      const manifest = parseAndValidateManifest(
        await readZipEntryBuffer(zipBuffer, MANIFEST_PATH),
        encrypted,
      );
      return { status: "ready", encrypted, manifest };
    } catch (error) {
      return {
        status: "invalidArchive",
        encrypted,
        errorCode: BACKUP_INVALID_ARCHIVE,
        message: isDataPortabilityError(error) ? error.message : "Invalid backup archive",
      };
    }
  }

  return {
    getLocalSummary: () => computeLocalSummary(deps.getPaths()),
    exportBackup,
    inspectBackup,
    previewBackupRestore: async (
      request: BackupRestoreRequest,
    ): Promise<DataPortabilityDryRunReport> => {
      const { modules, warnings } = await executeRestore(request, "preview");
      return { strategy: request.strategy, modules, warnings };
    },
    applyBackupRestore: async (
      request: BackupRestoreRequest,
    ): Promise<DataPortabilityApplyResult> => {
      const { snapshotDir, modules, warnings } = await executeRestore(request, "apply");
      const restartRecommended = modules.some(
        (row) =>
          row.willAdd > 0 ||
          row.willOverwrite > 0 ||
          (row.apiKeyAddCount ?? 0) > 0 ||
          (row.apiKeyOverwriteCount ?? 0) > 0,
      );
      return { snapshotDir, modules, warnings, restartRecommended };
    },
  };
}
