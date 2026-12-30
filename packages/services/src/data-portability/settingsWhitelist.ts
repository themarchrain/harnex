import { isDeepStrictEqual } from "node:util";
import {
  appSettingsPatchSchema,
  isLocale,
  isLocalePreference,
  resolvePersistedUiLocale,
  resolvePersistedUiLocalePreference,
  toLegacyPersistedLocalePreference,
  toPersistedSettingsLocaleFields,
  type DataPortabilityConflictStrategy,
  type Locale,
  type LocalePreference,
} from "@zcode/shared";

/**
 * 可随备份/迁移流转的通用、外观与行为设置字段白名单（对齐 `appSettingsPatchSchema`）。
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

function validatePortableSettingField(
  key: string,
  rawValue: unknown,
): { ok: true; value: unknown } | { ok: false } {
  if (key === "taskAutoArchiveResetVersion") {
    return rawValue === 1 ? { ok: true, value: 1 } : { ok: false };
  }
  if (key === "sessionTitleGenerationModelSelection" && isPlainRecord(rawValue)) {
    const providerId = typeof rawValue.providerId === "string" ? rawValue.providerId : "";
    if (providerId.startsWith("account:")) {
      return { ok: false };
    }
  }
  // 单字段校验必须绕开 appSettingsSchema 的全量 z.preprocess 迁移，防止迁移逻辑把显式
  // false/true（如 closeToTrayOnWindows、messageStreamShowReasoning、taskAutoArchiveEnabled）覆写。
  const parsed = appSettingsPatchSchema.safeParse({ [key]: rawValue });
  if (!parsed.success || !(key in parsed.data)) {
    return { ok: false };
  }
  const validatedValue = (parsed.data as Record<string, unknown>)[key];
  if (validatedValue === undefined) {
    return { ok: false };
  }
  return { ok: true, value: cloneJsonValue(validatedValue) };
}

/**
 * 按白名单过滤并校验 `setting.json` 原始对象：
 * - 先把 `uiLocale` / `uiLocalePreference` 按既有存储降级规则归一化到真实 `locale` / `localePreference`；
 * - 再使用无全局迁移预处理器的 `appSettingsPatchSchema` 逐字段校验，不补全默认值也不改写用户显式取值。
 */
export function sanitizeSettingsObject(
  sourceRaw: Record<string, unknown>,
): SanitizedSettingsResult {
  const sanitized: Record<string, unknown> = {};
  const filteredOutKeys: string[] = [];
  const hasAnyLocaleField =
    Object.hasOwn(sourceRaw, "locale") || Object.hasOwn(sourceRaw, "uiLocale");
  const hasAnyLocalePrefField =
    Object.hasOwn(sourceRaw, "localePreference") || Object.hasOwn(sourceRaw, "uiLocalePreference");

  if (hasAnyLocaleField) {
    const resolvedLocale = resolvePersistedUiLocale(sourceRaw);
    if (resolvedLocale !== undefined) {
      const checked = validatePortableSettingField("locale", resolvedLocale);
      if (checked.ok) {
        sanitized.locale = checked.value;
      } else {
        filteredOutKeys.push(Object.hasOwn(sourceRaw, "locale") ? "locale" : "uiLocale");
      }
    }
  }

  if (hasAnyLocalePrefField) {
    const resolvedPreference = resolvePersistedUiLocalePreference(sourceRaw);
    if (resolvedPreference !== undefined) {
      const checked = validatePortableSettingField("localePreference", resolvedPreference);
      if (checked.ok) {
        sanitized.localePreference = checked.value;
      } else {
        filteredOutKeys.push(
          Object.hasOwn(sourceRaw, "localePreference") ? "localePreference" : "uiLocalePreference",
        );
      }
    }
  }

  for (const [key, rawValue] of Object.entries(sourceRaw)) {
    if (rawValue === undefined) {
      continue;
    }
    if (
      key === "locale" ||
      key === "uiLocale" ||
      key === "localePreference" ||
      key === "uiLocalePreference"
    ) {
      continue;
    }
    if (isForbiddenSettingsKey(key) || !PORTABLE_SETTINGS_KEYS.has(key)) {
      filteredOutKeys.push(key);
      continue;
    }
    const checked = validatePortableSettingField(key, rawValue);
    if (checked.ok) {
      sanitized[key] = checked.value;
    } else {
      filteredOutKeys.push(key);
    }
  }

  return { sanitized, filteredOutKeys };
}

function readComparableTargetValue(targetRaw: Record<string, unknown>, key: string): unknown {
  if (key === "locale") {
    return resolvePersistedUiLocale(targetRaw);
  }
  if (key === "localePreference") {
    return resolvePersistedUiLocalePreference(targetRaw);
  }
  return targetRaw[key];
}

function applyPersistedLocaleFields(
  merged: Record<string, unknown>,
  localeChanged: boolean,
  preferenceChanged: boolean,
): void {
  if (!localeChanged && !preferenceChanged) {
    return;
  }
  // 当本次合并已直接覆盖 locale 或 localePreference 时，不能再优先读取目标端残留的旧 uiLocale / uiLocalePreference。
  const effectiveLocale = localeChanged ? merged.locale : resolvePersistedUiLocale(merged);
  const effectivePreference = preferenceChanged
    ? merged.localePreference
    : resolvePersistedUiLocalePreference(merged);

  if (localeChanged && isLocale(effectiveLocale)) {
    const persisted = toPersistedSettingsLocaleFields({
      locale: effectiveLocale as Locale,
      ...(isLocalePreference(effectivePreference)
        ? { localePreference: effectivePreference as LocalePreference }
        : {}),
    });
    merged.locale = persisted.locale;
    merged.uiLocale = persisted.uiLocale;
    if (persisted.localePreference !== undefined) {
      merged.localePreference = persisted.localePreference;
      merged.uiLocalePreference = persisted.uiLocalePreference;
    }
    return;
  }

  if (preferenceChanged && isLocalePreference(effectivePreference)) {
    merged.localePreference = toLegacyPersistedLocalePreference(
      effectivePreference as LocalePreference,
    );
    merged.uiLocalePreference = effectivePreference;
  }
}

/**
 * 合并清洗后的源设置对象与目标设置对象。
 * 无论采用 `merge` 或 `overwrite`，目标端 `dataBaseDir` 及白名单外的本地字段均原样保留；
 * 当界面语言字段发生新增或覆写时，按 `toPersistedSettingsLocaleFields` 写回兼容持久化格式。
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
  let localeChanged = false;
  let preferenceChanged = false;

  for (const [key, value] of Object.entries(sanitized)) {
    const targetValue = readComparableTargetValue(targetRaw, key);
    const targetHasKey = targetValue !== undefined;
    if (!targetHasKey) {
      merged[key] = cloneJsonValue(value);
      addedKeys.push(key);
      if (key === "locale") localeChanged = true;
      if (key === "localePreference") preferenceChanged = true;
      continue;
    }
    if (isDeepStrictEqual(targetValue, value)) {
      skippedKeys.push(key);
      continue;
    }
    if (strategy === "overwrite") {
      merged[key] = cloneJsonValue(value);
      overwrittenKeys.push(key);
      if (key === "locale") localeChanged = true;
      if (key === "localePreference") preferenceChanged = true;
    } else {
      skippedKeys.push(key);
    }
  }

  applyPersistedLocaleFields(merged, localeChanged, preferenceChanged);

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
