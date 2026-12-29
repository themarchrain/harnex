import { isDeepStrictEqual } from "node:util";
import { appSettingsSchema, type DataPortabilityConflictStrategy } from "@zcode/shared";

/**
 * 可随备份/迁移流转的通用、外观与行为设置字段白名单（严格对齐 `appSettingsSchema`）。
 * 显式排除 `dataBaseDir`、本机路径/设备/远端连接、更新状态、官方账号绑定与遥测字段。
 */
export const PORTABLE_SETTINGS_KEYS: ReadonlySet<string> = new Set([
  "locale",
  "localePreference",
  "shortcutBindings",
  "terminalInheritSystemProfile",
  "terminalFontFamily",
  "integratedTerminalShell",
  "httpProxy",
  "httpProxyNoProxy",
  "preinstalledToolsAutoInstall",
  "preinstalledToolsAgentDisabled",
  "embeddedBrowserAllowInsecureCertificates",
  "fileTreeHtmlClickOpensBrowser",
  "browserUseDefaultBrowser",
  "embeddedBrowserViewportPreference",
  "computerUseComposerEntryHidden",
  "taskAutoArchiveEnabled",
  "taskAutoArchiveResetVersion",
  "taskAutoArchiveOlderThanDays",
  "closeToTrayOnWindows",
  "closeToTrayOnWindowsMigrationInitialized",
  "closeToTrayLinuxMigrationInitialized",
  "keepAwakeWhileRunning",
  "mobilePushEnabled",
  "desktopZoomLevel",
  "desktopWindowSize",
  "desktopChromiumHardwareAccelerationEnabled",
  "messageStreamShowReasoning",
  "messageStreamShowReasoningMigrationInitialized",
  "messageStreamShowTodos",
  "scrollSentMessageToTopEnabled",
  "zcodeInteractionBehavior",
  "askUserQuestionAutoResolutionEnabled",
  "pluginAutoRecommendationEnabled",
  "modelIoFullRetentionEnabled",
  "dynamicWorkflowMode",
  "nativeSearchEnhancementsEnabled",
  "toolSearchMode",
  "totalTokensReminderEnabled",
  "agentAlwaysBackgroundEnabled",
  "sessionTitleGenerationEnabled",
  "sessionTitleGenerationModelSelection",
  "proactiveSuggestionsEnabled",
  "memoryEnabled",
  "replyLanguage",
  "receivePreviewUpdates",
  "autoDownloadAndInstallUpdates",
  "remoteStartupAutoReconnectEnabled",
]);

const FORBIDDEN_SETTINGS_KEYS_LOWER: ReadonlySet<string> = new Set([
  "databasedir",
  "datadirectoryselectionid",
  "accountconnections",
  "activeaccount",
  "activeaccountid",
  "activeaccountkey",
  "activeaccountprovider",
  "providerfamilyconnections",
  "providerfamilyconnectionselections",
  "providerfamilydomain",
  "providerfamilydomainupdatedat",
  "providerfamilydomainmigrated",
  "telemetryenabled",
  "telemetrydeviceid",
  "deviceid",
  "enabledofficialplugins",
  "startplanrecommendationdismissed",
]);

const FORBIDDEN_SETTINGS_PREFIXES_LOWER = [
  "activeaccount",
  "accountconnection",
  "bigmodel",
  "zai",
  "codingplan",
  "oauth",
  "telemetry",
  "arms",
  "rum",
] as const;

const REMOVED_PLUGIN_SETTINGS_MARKERS = ["zcode-site", "image-search"] as const;

export interface SanitizedSettingsResult {
  sanitized: Record<string, unknown>;
  filteredOutKeys: string[];
}

export interface SettingsMergeResult {
  merged: Record<string, unknown>;
  willAdd: number;
  willSkip: number;
  willOverwrite: number;
  addedKeys: string[];
  skippedKeys: string[];
  overwrittenKeys: string[];
  filteredOutKeys: string[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cloneJsonValue<T>(value: T): T {
  return structuredClone(value);
}

function isForbiddenSettingsKey(key: string): boolean {
  const lower = key.toLowerCase();
  if (FORBIDDEN_SETTINGS_KEYS_LOWER.has(lower)) {
    return true;
  }
  if (FORBIDDEN_SETTINGS_PREFIXES_LOWER.some((prefix) => lower.startsWith(prefix))) {
    return true;
  }
  if (REMOVED_PLUGIN_SETTINGS_MARKERS.some((marker) => lower.includes(marker))) {
    return true;
  }
  return false;
}

/**
 * 按白名单过滤并校验 `setting.json` 原始对象：只保留合法的便携设置字段，
 * 不补全 `appSettingsSchema` 默认值，避免把源端未设置的默认值误合并进目标端。
 */
export function sanitizeSettingsObject(
  sourceRaw: Record<string, unknown>,
): SanitizedSettingsResult {
  const sanitized: Record<string, unknown> = {};
  const filteredOutKeys: string[] = [];

  for (const [key, rawValue] of Object.entries(sourceRaw)) {
    if (rawValue === undefined) {
      continue;
    }
    if (isForbiddenSettingsKey(key) || !PORTABLE_SETTINGS_KEYS.has(key)) {
      filteredOutKeys.push(key);
      continue;
    }
    if (key === "sessionTitleGenerationModelSelection" && isPlainRecord(rawValue)) {
      const providerId = typeof rawValue.providerId === "string" ? rawValue.providerId : "";
      if (providerId.startsWith("account:")) {
        filteredOutKeys.push(key);
        continue;
      }
    }
    const parsed = appSettingsSchema.safeParse({ [key]: rawValue });
    if (!parsed.success || !(key in parsed.data)) {
      filteredOutKeys.push(key);
      continue;
    }
    const validatedValue = (parsed.data as Record<string, unknown>)[key];
    if (validatedValue !== undefined) {
      sanitized[key] = cloneJsonValue(validatedValue);
    } else {
      filteredOutKeys.push(key);
    }
  }

  return { sanitized, filteredOutKeys };
}

/**
 * 合并清洗后的源设置对象与目标设置对象。
 * 无论采用 `merge` 或 `overwrite`，目标端 `dataBaseDir` 及白名单外的本地字段均原样保留。
 */
export function mergeSettingsObject(
  sourceRaw: Record<string, unknown>,
  targetRaw: Record<string, unknown>,
  strategy: DataPortabilityConflictStrategy,
): SettingsMergeResult {
  const { sanitized, filteredOutKeys } = sanitizeSettingsObject(sourceRaw);
  const merged = cloneJsonValue(targetRaw);
  const addedKeys: string[] = [];
  const skippedKeys: string[] = [];
  const overwrittenKeys: string[] = [];

  for (const [key, value] of Object.entries(sanitized)) {
    const targetHasKey = Object.hasOwn(targetRaw, key) && targetRaw[key] !== undefined;
    if (!targetHasKey) {
      merged[key] = cloneJsonValue(value);
      addedKeys.push(key);
      continue;
    }
    if (isDeepStrictEqual(targetRaw[key], value)) {
      skippedKeys.push(key);
      continue;
    }
    if (strategy === "overwrite") {
      merged[key] = cloneJsonValue(value);
      overwrittenKeys.push(key);
    } else {
      skippedKeys.push(key);
    }
  }

  // 双保险：确保无论源对象内容如何，目标端 dataBaseDir 绝不被覆盖或删除。
  if (Object.hasOwn(targetRaw, "dataBaseDir") && targetRaw.dataBaseDir !== undefined) {
    merged.dataBaseDir = targetRaw.dataBaseDir;
  } else {
    delete merged.dataBaseDir;
  }

  return {
    merged,
    willAdd: addedKeys.length,
    willSkip: skippedKeys.length,
    willOverwrite: overwrittenKeys.length,
    addedKeys,
    skippedKeys,
    overwrittenKeys,
    filteredOutKeys,
  };
}

/**
 * 纯函数预演设置合并结果，不产生任何磁盘写入。
 */
export function previewSettingsMerge(
  sourceRaw: Record<string, unknown>,
  targetRaw: Record<string, unknown>,
  strategy: DataPortabilityConflictStrategy,
): Omit<SettingsMergeResult, "merged"> {
  const { merged: _merged, ...summary } = mergeSettingsObject(sourceRaw, targetRaw, strategy);
  return summary;
}
