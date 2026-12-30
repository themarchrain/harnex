// Node 侧实现入口（Host / Server 使用），由 @zcode/services/node 转出。
export { IDataPortabilityService } from "./contract.js";
export { DataPortabilityError, isDataPortabilityError } from "./errors.js";
export { createDataPathsFromRoot, createLocalDataPaths, type LocalDataPaths } from "./paths.js";
export {
  BACKUP_AUTH_TAG_BYTES,
  BACKUP_ENVELOPE_MAGIC,
  BACKUP_IV_BYTES,
  BACKUP_KEY_BYTES,
  BACKUP_SALT_BYTES,
  BACKUP_SCRYPT_PARAMS,
  MIN_BACKUP_PASSWORD_LENGTH,
  decryptArchiveBuffer,
  encryptArchiveBuffer,
  isEncryptedArchiveEnvelope,
} from "./archiveCrypto.js";
export {
  DEFAULT_ZIP_MAX_ENTRIES,
  DEFAULT_ZIP_MAX_SINGLE_FILE_BYTES,
  DEFAULT_ZIP_MAX_TOTAL_BYTES,
  extractZipEntriesSafe,
  inspectZipEntries,
  normalizeSafeZipPath,
  packEntriesToZipBuffer,
  packEntriesToZipFile,
  readZipEntryBuffer,
  type ZipEntryMetadata,
  type ZipPackEntry,
  type ZipSafetyLimits,
} from "./zipArchive.js";
export {
  CLI_DB_EXCLUDED_TABLES,
  CLI_DB_MERGE_OPTIONS,
  CLI_DB_MERGE_TABLES,
  TASKS_INDEX_EXCLUDED_TABLES,
  TASKS_INDEX_MERGE_OPTIONS,
  TASKS_INDEX_MERGE_TABLES,
  applySessionsDualDbMerge,
  applySqliteMerge,
  createConsistentSqliteSnapshot,
  previewSqliteMerge,
  type SessionsDualDbMergeInput,
  type SessionsDualDbMergeResult,
  type SqliteMergeOptions,
  type SqliteMergeResult,
  type SqliteTableMergeStat,
} from "./sqliteMerge.js";
export {
  PORTABLE_SETTINGS_KEYS,
  mergeSettingsObject,
  previewSettingsMerge,
  sanitizeSettingsObject,
  type SanitizedSettingsResult,
  type SettingsMergeResult,
} from "./settingsWhitelist.js";
export {
  isPortableProviderApiKeyCredentialKey,
  mergeProviderConfigObjects,
  previewProviderConfigMerge,
  sanitizeProviderConfigObject,
  type ProviderConfigMergeResult,
  type SanitizedProviderConfigResult,
} from "./providerConfigPortability.js";
export {
  applyCliConfigMerge,
  applyDirectoryAssetsMerge,
  collectPortableAssetEntries,
  collectPortableAssetFiles,
  extractPortableCliConfig,
  formatMaterializedSymlinkWarning,
  isRemovedOfficialPluginId,
  mergeCliConfigObjects,
  previewCliConfigMerge,
  previewDirectoryAssetsMerge,
  type AssetCollectionKind,
  type AssetMergeSummary,
  type CliConfigMergeResult,
  type CollectedPortableAssets,
  type PortableAssetFileEntry,
} from "./agentAssetsAndMemories.js";
export { createPreImportLocalSnapshot, type LocalSnapshotMetadata } from "./localSnapshot.js";
export {
  createBackupRestoreEngine,
  type BackupRestoreEngine,
  type BackupRestoreEngineDependencies,
} from "./backupRestoreEngine.js";
export {
  ORIGINAL_ZCODE_KEYCHAIN_SERVICE,
  computeZCodeCredentialKeyringAccount,
  readOriginalZCodePortableCredentials,
  type OriginalZCodeKeyStore,
  type ReadOriginalZCodeCredentialsOptions,
  type ReadOriginalZCodeCredentialsResult,
} from "./zcodeKeychainReader.js";
export {
  createZCodeMigrationEngine,
  type ZCodeMigrationEngine,
  type ZCodeMigrationEngineDependencies,
} from "./zcodeMigrationEngine.js";
export {
  createDataPortabilityService,
  type DataPortabilityServiceDependencies,
} from "./dataPortabilityService.js";
