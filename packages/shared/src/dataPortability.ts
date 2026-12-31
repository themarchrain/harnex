export const DATA_PORTABILITY_MODULE_IDS = [
  "sessions",
  "settings",
  "providers",
  "agentAssets",
  "memories",
] as const;

export type DataPortabilityModuleId = (typeof DATA_PORTABILITY_MODULE_IDS)[number];

export interface DataPortabilityModuleSelection {
  sessions: boolean;
  settings: boolean;
  providers: boolean;
  includeApiKeys: boolean;
  agentAssets: boolean;
  memories: boolean;
}

/**
 * 归一化模块勾选状态：取消供应商模块时强制关闭 API Key 携带，
 * 避免上游界面或调用方传入不一致状态导致意外导出或迁移凭据。
 */
export function normalizeDataPortabilitySelection(
  selection: DataPortabilityModuleSelection,
): DataPortabilityModuleSelection {
  const providers = Boolean(selection.providers);
  return {
    sessions: Boolean(selection.sessions),
    settings: Boolean(selection.settings),
    providers,
    includeApiKeys: providers && Boolean(selection.includeApiKeys),
    agentAssets: Boolean(selection.agentAssets),
    memories: Boolean(selection.memories),
  };
}

export type DataPortabilityConflictStrategy = "merge" | "overwrite";

export const BACKUP_PASSWORD_REQUIRED = "BACKUP_PASSWORD_REQUIRED" as const;
export const BACKUP_INVALID_PASSWORD = "BACKUP_INVALID_PASSWORD" as const;
export const BACKUP_INVALID_ARCHIVE = "BACKUP_INVALID_ARCHIVE" as const;
export const KEYCHAIN_CONSENT_REQUIRED = "KEYCHAIN_CONSENT_REQUIRED" as const;
export const DATA_PORTABILITY_UNSAFE_PATH = "DATA_PORTABILITY_UNSAFE_PATH" as const;

export const DATA_PORTABILITY_ERROR_CODES = {
  BACKUP_PASSWORD_REQUIRED,
  BACKUP_INVALID_PASSWORD,
  BACKUP_INVALID_ARCHIVE,
  KEYCHAIN_CONSENT_REQUIRED,
  DATA_PORTABILITY_UNSAFE_PATH,
} as const;

export type DataPortabilityErrorCode =
  (typeof DATA_PORTABILITY_ERROR_CODES)[keyof typeof DATA_PORTABILITY_ERROR_CODES];

export interface DataPortabilityLocalSummary {
  projectCount: number;
  sessionCount: number;
  hasSettings: boolean;
  settingsFieldCount: number;
  providerCount: number;
  apiKeyCount: number;
  agentAssetCount: number;
  memoryWorkspaceCount: number;
}

export interface DataPortabilityModuleDryRunRow {
  moduleId: DataPortabilityModuleId;
  willAdd: number;
  willSkip: number;
  willOverwrite: number;
  includesApiKeys?: boolean;
  apiKeyAddCount?: number;
  apiKeySkipCount?: number;
  apiKeyOverwriteCount?: number;
  note?: string;
}

export interface DataPortabilityDryRunReport {
  strategy: DataPortabilityConflictStrategy;
  modules: DataPortabilityModuleDryRunRow[];
  warnings: string[];
  requiresKeychainConsent?: boolean;
}

export interface DataPortabilityApplyResult {
  snapshotDir: string;
  modules: DataPortabilityModuleDryRunRow[];
  warnings: string[];
  restartRecommended: boolean;
}

export interface BackupArchiveManifest {
  formatVersion: 1;
  app: "harnex";
  appVersion: string;
  createdAt: number;
  encrypted: boolean;
  includesApiKeys: boolean;
  modules: DataPortabilityModuleId[];
  summary: DataPortabilityLocalSummary;
  symlinkSources?: Array<{ archivePath: string; targetPath: string }>;
}

export interface BackupExportRequest {
  outputPath: string;
  selection: DataPortabilityModuleSelection;
  encrypt?: boolean;
  password?: string;
}

export interface BackupExportResult {
  outputPath: string;
  byteSize: number;
  encrypted: boolean;
  manifest: BackupArchiveManifest;
  warnings?: string[];
}

export interface BackupInspectRequest {
  archivePath: string;
  password?: string;
}

export type BackupInspectResult =
  | {
      status: "passwordRequired";
      encrypted: true;
    }
  | {
      status: "invalidPassword";
      encrypted: true;
      errorCode: typeof BACKUP_INVALID_PASSWORD;
      message: string;
    }
  | {
      status: "invalidArchive";
      encrypted: boolean;
      errorCode: typeof BACKUP_INVALID_ARCHIVE;
      message: string;
    }
  | {
      status: "ready";
      encrypted: boolean;
      manifest: BackupArchiveManifest;
    };

export interface BackupRestoreRequest {
  archivePath: string;
  password?: string;
  selection: DataPortabilityModuleSelection;
  strategy: DataPortabilityConflictStrategy;
}

export interface ZCodeSourceDetectionResult {
  defaultDir: string;
  detectedDir: string | null;
  customDataBaseDirFromSettings: string | null;
  exists: boolean;
}

export interface ZCodeSourceScanRequest {
  sourceDir?: string;
}

export interface ZCodeSourceScanResult {
  sourceDir: string;
  summary: DataPortabilityLocalSummary;
  hasApiKeys: boolean;
  warnings: string[];
}

export interface ZCodeMigrationRequest {
  sourceDir: string;
  selection: DataPortabilityModuleSelection;
  strategy: DataPortabilityConflictStrategy;
  keychainConsentConfirmed?: boolean;
}
