const OFFICIAL_PLATFORM_HOSTS = ["zcode.z.ai", "cdn-zcode.z.ai"] as const;

function parseUrlInput(input: string | URL): URL | null {
  if (input instanceof URL) {
    return input;
  }
  const trimmed = input.trim();
  if (!trimmed) {
    return null;
  }
  try {
    return new URL(trimmed);
  } catch {
    // 兼容调用方只传主机名的场景；相对路径不按官方域名处理。
    if (/^[a-zA-Z][a-zA-Z\d+.-]*:/u.test(trimmed)) {
      return null;
    }
    if (trimmed.startsWith("//")) {
      try {
        return new URL(`https:${trimmed}`);
      } catch {
        return null;
      }
    }
    if (trimmed.includes("/") || /\s/u.test(trimmed)) {
      return null;
    }
    try {
      return new URL(`https://${trimmed}`);
    } catch {
      return null;
    }
  }
}

function normalizeHostname(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/\.+$/u, "");
}

function isOfficialPlatformHost(hostname: string): boolean {
  const normalized = normalizeHostname(hostname);
  if (!normalized) {
    return false;
  }
  return OFFICIAL_PLATFORM_HOSTS.some(
    (host) => normalized === host || normalized.endsWith(`.${host}`),
  );
}

/** 官方平台域名（含子域名）一律识别；其他第三方模型接口与本地地址不命中。 */
export function isOfficialPlatformUrl(input: string | URL): boolean {
  const url = parseUrlInput(input);
  return url !== null && isOfficialPlatformHost(url.hostname);
}

/** 默认策略为全量阻断：命中官方平台域名即阻断。 */
export function shouldBlockOfficialPlatformUrl(input: string | URL): boolean {
  return isOfficialPlatformUrl(input);
}

export function assertOfficialPlatformBlocked(input: string | URL): void {
  if (!shouldBlockOfficialPlatformUrl(input)) {
    return;
  }
  const url = parseUrlInput(input);
  throw new Error(`Official platform endpoint is disabled: ${url?.origin ?? "official"}`);
}
