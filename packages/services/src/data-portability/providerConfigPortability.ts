import { isDeepStrictEqual } from "node:util";
import type { DataPortabilityConflictStrategy } from "@zcode/shared";

const NON_PORTABLE_CREDENTIAL_PREFIXES = [
  "oauth:",
  "oauth_",
  "oauth-",
  "account-provider:",
  "account:",
  "connection-profile:",
  "remote-server:",
  "remote:",
  "ssh:",
  "server:",
  "device:",
  "relay:",
  "web-remote",
  "web_remote",
  "bot:",
  "mcp:",
  "telegram:",
  "weixin:",
  "feishu:",
  "discord:",
  "slack:",
  "telemetry",
  "login:",
  "auth:",
  "session:",
] as const;

const NON_PORTABLE_CREDENTIAL_EXACT = new Set(["zcodejwttoken"]);

const NON_PORTABLE_CREDENTIAL_SUBSTRINGS = [
  "oauth",
  "refresh_token",
  "access_token",
  "user_info",
  "jwt",
  "passphrase",
  "password",
  "webhook-secret",
  "webhook_secret",
  "device_token",
  "device-token",
  "session_revision",
  "login_attribution",
] as const;

const PORTABLE_PROVIDER_API_KEY_PATTERNS = [
  /^provider:(?!account(?:[:_-]|$))[^:\s]+:(?:api-key|api_key|apiKey)$/i,
  /^provider[-_]api[-_]key:(?!account(?:[:_-]|$))[^\s]+$/i,
  /^model-provider:(?!account(?:[:_-]|$))[^:\s]+:(?:api-key|api_key|apiKey)$/i,
  /^api[-_]key:(?!account(?:[:_-]|$))[^\s]+$/i,
] as const;

/**
 * 判断凭据键是否属于可迁移的第三方模型供应商 API Key。
 * 采用「显式拒绝 + 正向白名单（默认拒绝）」双重约束，严格剔除 OAuth、账号派生键、
 * 远控/SSH/Server、MCP OAuth 与 Bot 凭据。
 */
export function isPortableProviderApiKeyCredentialKey(key: string): boolean {
  if (typeof key !== "string" || key.length === 0 || key !== key.trim() || /\s/u.test(key)) {
    return false;
  }
  const lower = key.toLowerCase();
  if (NON_PORTABLE_CREDENTIAL_EXACT.has(lower)) {
    return false;
  }
  if (NON_PORTABLE_CREDENTIAL_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return false;
  }
  if (NON_PORTABLE_CREDENTIAL_SUBSTRINGS.some((token) => lower.includes(token))) {
    return false;
  }
  return PORTABLE_PROVIDER_API_KEY_PATTERNS.some((pattern) => pattern.test(key));
}

export interface SanitizedProviderConfigResult {
  sanitized: Record<string, unknown>;
  removedProviderIds: string[];
  providerCount: number;
  apiKeyCount: number;
  warnings: string[];
}

export interface ProviderConfigMergeResult {
  merged: Record<string, unknown>;
  willAdd: number;
  willSkip: number;
  willOverwrite: number;
  apiKeyAddCount: number;
  apiKeySkipCount: number;
  apiKeyOverwriteCount: number;
  removedProviderIds: string[];
  warnings: string[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cloneJson<T>(value: T): T {
  return structuredClone(value);
}

function readInlineApiKey(rule: Record<string, unknown>): string | null {
  const config = isPlainRecord(rule.config) ? rule.config : null;
  const access = config && isPlainRecord(config.access) ? config.access : null;
  if (!access || typeof access.apiKey !== "string") {
    return null;
  }
  const trimmed = access.apiKey.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function writeInlineApiKey(rule: Record<string, unknown>, apiKey: string | null): void {
  const config = isPlainRecord(rule.config) ? rule.config : null;
  const access = config && isPlainRecord(config.access) ? config.access : null;
  if (!access) {
    return;
  }
  if (apiKey === null) {
    delete access.apiKey;
  } else {
    access.apiKey = apiKey;
  }
}

function isAccountBoundProviderRule(rule: Record<string, unknown>): boolean {
  const providerId = typeof rule.providerId === "string" ? rule.providerId : "";
  if (providerId.startsWith("account:")) {
    return true;
  }
  const config = isPlainRecord(rule.config) ? rule.config : null;
  const access = config && isPlainRecord(config.access) ? config.access : null;
  return access?.type === "zhipu-account";
}

function readConfigEnvelope(raw: Record<string, unknown>): {
  schemaVersion: number;
  providerOrder: string[];
  providerRules: Record<string, unknown>[];
  providerModelRules: Record<string, unknown>[];
  manualProviderModelRules: Record<string, unknown>[];
  defaultModelSelection?: Record<string, unknown>;
} {
  const config = isPlainRecord(raw.config) ? raw.config : {};
  const providerConfigRules = isPlainRecord(config.providerConfigRules)
    ? config.providerConfigRules
    : {};
  const modelConfigRules = isPlainRecord(config.modelConfigRules) ? config.modelConfigRules : {};
  return {
    schemaVersion: typeof raw.schemaVersion === "number" ? raw.schemaVersion : 1,
    providerOrder: Array.isArray(config.providerOrder)
      ? config.providerOrder.filter((id): id is string => typeof id === "string" && id.length > 0)
      : [],
    providerRules: Array.isArray(providerConfigRules.providerRules)
      ? providerConfigRules.providerRules.filter(isPlainRecord).map(cloneJson)
      : [],
    providerModelRules: Array.isArray(modelConfigRules.providerModelRules)
      ? modelConfigRules.providerModelRules.filter(isPlainRecord).map(cloneJson)
      : [],
    manualProviderModelRules: Array.isArray(modelConfigRules.manualProviderModelRules)
      ? modelConfigRules.manualProviderModelRules.filter(isPlainRecord).map(cloneJson)
      : [],
    ...(isPlainRecord(config.defaultModelSelection)
      ? { defaultModelSelection: cloneJson(config.defaultModelSelection) }
      : {}),
  };
}

function buildConfigEnvelope(params: {
  schemaVersion: number;
  providerOrder: string[];
  providerRules: Record<string, unknown>[];
  providerModelRules: Record<string, unknown>[];
  manualProviderModelRules: Record<string, unknown>[];
  defaultModelSelection?: Record<string, unknown>;
}): Record<string, unknown> {
  return {
    schemaVersion: params.schemaVersion,
    config: {
      ...(params.providerOrder.length > 0 ? { providerOrder: params.providerOrder } : {}),
      providerConfigRules: {
        providerRules: params.providerRules,
      },
      modelConfigRules: {
        providerModelRules: params.providerModelRules,
        manualProviderModelRules: params.manualProviderModelRules,
      },
      ...(params.defaultModelSelection === undefined
        ? {}
        : { defaultModelSelection: params.defaultModelSelection }),
    },
  };
}

function modelRuleTupleKey(rule: Record<string, unknown>): string | null {
  if (typeof rule.providerId !== "string" || typeof rule.modelId !== "string") {
    return null;
  }
  return JSON.stringify([rule.providerId, rule.modelId]);
}

/**
 * 清洗 `provider_config.json`：移除官方账号绑定供应商（`account:*` 与 `zhipu-account`）及其
 * 关联的模型规则与排序引用；当 `includeApiKeys` 为 `false` 时同步剥离内联 `access.apiKey`。
 */
export function sanitizeProviderConfigObject(
  raw: Record<string, unknown>,
  options: { includeApiKeys: boolean },
): SanitizedProviderConfigResult {
  const envelope = readConfigEnvelope(raw);
  const warnings: string[] = [];
  const removedIds = new Set<string>();
  const keptProviderRules: Record<string, unknown>[] = [];
  let apiKeyCount = 0;

  for (const rule of envelope.providerRules) {
    const providerId = typeof rule.providerId === "string" ? rule.providerId : "";
    if (!providerId) {
      continue;
    }
    if (isAccountBoundProviderRule(rule)) {
      removedIds.add(providerId);
      continue;
    }
    const nextRule = cloneJson(rule);
    const apiKey = readInlineApiKey(nextRule);
    if (apiKey !== null) {
      if (options.includeApiKeys) {
        apiKeyCount += 1;
      } else {
        writeInlineApiKey(nextRule, null);
      }
    }
    keptProviderRules.push(nextRule);
  }

  if (removedIds.size > 0) {
    warnings.push(`Excluded account-bound provider entries: ${[...removedIds].sort().join(", ")}`);
  }

  const keptProviderOrder = envelope.providerOrder.filter((id) => !removedIds.has(id));
  const keptProviderModelRules = envelope.providerModelRules.filter((rule) => {
    const providerId = typeof rule.providerId === "string" ? rule.providerId : "";
    return Boolean(providerId) && !removedIds.has(providerId);
  });
  const keptManualModelRules = envelope.manualProviderModelRules.filter((rule) => {
    const providerId = typeof rule.providerId === "string" ? rule.providerId : "";
    return Boolean(providerId) && !removedIds.has(providerId);
  });

  const defaultProviderId =
    typeof envelope.defaultModelSelection?.providerId === "string"
      ? envelope.defaultModelSelection.providerId
      : "";
  const keptDefaultSelection =
    envelope.defaultModelSelection &&
    defaultProviderId &&
    !defaultProviderId.startsWith("account:") &&
    !removedIds.has(defaultProviderId)
      ? envelope.defaultModelSelection
      : undefined;

  return {
    sanitized: buildConfigEnvelope({
      schemaVersion: 1,
      providerOrder: keptProviderOrder,
      providerRules: keptProviderRules,
      providerModelRules: keptProviderModelRules,
      manualProviderModelRules: keptManualModelRules,
      defaultModelSelection: keptDefaultSelection,
    }),
    removedProviderIds: [...removedIds].sort(),
    providerCount: keptProviderRules.length,
    apiKeyCount,
    warnings,
  };
}

/**
 * 合并清洗后的 `provider_config.json` 与目标端配置。
 * - `merge`：保留目标已有供应商、模型规则与默认选择，仅补入新增项。
 * - `overwrite`：覆盖同名供应商及模型规则并保留目标其余项；未携带 API Key 时保留目标已有内联 Key。
 */
export function mergeProviderConfigObjects(
  sourceRaw: Record<string, unknown>,
  targetRaw: Record<string, unknown>,
  strategy: DataPortabilityConflictStrategy,
  options: { includeApiKeys: boolean },
): ProviderConfigMergeResult {
  const { sanitized, removedProviderIds, warnings } = sanitizeProviderConfigObject(
    sourceRaw,
    options,
  );
  const source = readConfigEnvelope(sanitized);
  const target = readConfigEnvelope(targetRaw);

  const mergedProviderRules = target.providerRules.map(cloneJson);
  const providerIndexById = new Map<string, number>();
  mergedProviderRules.forEach((rule, index) => {
    if (typeof rule.providerId === "string") {
      providerIndexById.set(rule.providerId, index);
    }
  });

  let willAdd = 0;
  let willSkip = 0;
  let willOverwrite = 0;
  let apiKeyAddCount = 0;
  let apiKeySkipCount = 0;
  let apiKeyOverwriteCount = 0;

  for (const sourceRule of source.providerRules) {
    const providerId = typeof sourceRule.providerId === "string" ? sourceRule.providerId : "";
    if (!providerId) {
      continue;
    }
    const sourceKey = options.includeApiKeys ? readInlineApiKey(sourceRule) : null;
    const existingIndex = providerIndexById.get(providerId);

    if (existingIndex === undefined) {
      mergedProviderRules.push(cloneJson(sourceRule));
      providerIndexById.set(providerId, mergedProviderRules.length - 1);
      willAdd += 1;
      if (sourceKey !== null) {
        apiKeyAddCount += 1;
      }
      continue;
    }

    const existingRule = mergedProviderRules[existingIndex]!;
    const existingKey = readInlineApiKey(existingRule);
    if (strategy === "merge") {
      willSkip += 1;
      if (sourceKey !== null) {
        apiKeySkipCount += 1;
      }
      continue;
    }

    const candidateRule = cloneJson(sourceRule);
    if (!options.includeApiKeys && existingKey !== null) {
      // 未勾选 API Key 时覆盖配置不能抹掉目标端已有密钥；源规则缺少 access 时完整保留目标 access。
      const existingConfig = isPlainRecord(existingRule.config) ? existingRule.config : null;
      const existingAccess =
        existingConfig && isPlainRecord(existingConfig.access) ? existingConfig.access : null;
      const candidateConfig = isPlainRecord(candidateRule.config)
        ? candidateRule.config
        : (candidateRule.config = {});
      if (existingAccess && !isPlainRecord(candidateConfig.access)) {
        candidateConfig.access = cloneJson(existingAccess);
      } else {
        writeInlineApiKey(candidateRule, existingKey);
      }
    }
    if (isDeepStrictEqual(existingRule, candidateRule)) {
      willSkip += 1;
      if (sourceKey !== null) {
        apiKeySkipCount += 1;
      }
      continue;
    }

    mergedProviderRules[existingIndex] = candidateRule;
    willOverwrite += 1;
    if (sourceKey !== null) {
      if (existingKey === null) {
        apiKeyAddCount += 1;
      } else if (existingKey !== sourceKey) {
        apiKeyOverwriteCount += 1;
      } else {
        apiKeySkipCount += 1;
      }
    }
  }

  const mergedOrder = [...target.providerOrder];
  const orderSet = new Set(mergedOrder);
  for (const providerId of source.providerOrder) {
    if (!orderSet.has(providerId)) {
      mergedOrder.push(providerId);
      orderSet.add(providerId);
    }
  }

  // 维护同一 (providerId, modelId) 不能同时声明智能和手动规则的约束。
  const smartMap = new Map<string, Record<string, unknown>>();
  const manualMap = new Map<string, Record<string, unknown>>();
  for (const rule of target.providerModelRules) {
    const key = modelRuleTupleKey(rule);
    if (key) smartMap.set(key, cloneJson(rule));
  }
  for (const rule of target.manualProviderModelRules) {
    const key = modelRuleTupleKey(rule);
    if (key) manualMap.set(key, cloneJson(rule));
  }

  for (const sourceRule of source.providerModelRules) {
    const key = modelRuleTupleKey(sourceRule);
    if (!key) continue;
    const existingSmart = smartMap.get(key);
    const hasManual = manualMap.has(key);
    if (!existingSmart && !hasManual) {
      smartMap.set(key, cloneJson(sourceRule));
      willAdd += 1;
    } else if (strategy === "overwrite") {
      if (existingSmart && !hasManual && isDeepStrictEqual(existingSmart, sourceRule)) {
        willSkip += 1;
      } else {
        manualMap.delete(key);
        smartMap.set(key, cloneJson(sourceRule));
        willOverwrite += 1;
      }
    } else {
      willSkip += 1;
    }
  }

  for (const sourceRule of source.manualProviderModelRules) {
    const key = modelRuleTupleKey(sourceRule);
    if (!key) continue;
    const existingManual = manualMap.get(key);
    const hasSmart = smartMap.has(key);
    if (!existingManual && !hasSmart) {
      manualMap.set(key, cloneJson(sourceRule));
      willAdd += 1;
    } else if (strategy === "overwrite") {
      if (existingManual && !hasSmart && isDeepStrictEqual(existingManual, sourceRule)) {
        willSkip += 1;
      } else {
        smartMap.delete(key);
        manualMap.set(key, cloneJson(sourceRule));
        willOverwrite += 1;
      }
    } else {
      willSkip += 1;
    }
  }

  const defaultModelSelection =
    strategy === "overwrite"
      ? (source.defaultModelSelection ?? target.defaultModelSelection)
      : (target.defaultModelSelection ?? source.defaultModelSelection);

  return {
    merged: buildConfigEnvelope({
      schemaVersion: 1,
      providerOrder: mergedOrder,
      providerRules: mergedProviderRules,
      providerModelRules: [...smartMap.values()],
      manualProviderModelRules: [...manualMap.values()],
      defaultModelSelection,
    }),
    willAdd,
    willSkip,
    willOverwrite,
    apiKeyAddCount,
    apiKeySkipCount,
    apiKeyOverwriteCount,
    removedProviderIds,
    warnings,
  };
}

/**
 * 纯函数预演供应商配置合并，不修改磁盘文件。
 */
export function previewProviderConfigMerge(
  sourceRaw: Record<string, unknown>,
  targetRaw: Record<string, unknown>,
  strategy: DataPortabilityConflictStrategy,
  options: { includeApiKeys: boolean },
): Omit<ProviderConfigMergeResult, "merged"> {
  const { merged: _merged, ...summary } = mergeProviderConfigObjects(
    sourceRaw,
    targetRaw,
    strategy,
    options,
  );
  return summary;
}
