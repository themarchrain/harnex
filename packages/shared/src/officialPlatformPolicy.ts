const OFFICIAL_PLATFORM_HOSTS = ["zcode.z.ai", "cdn-zcode.z.ai", "cdn.codegeex.cn"] as const;
const PUBLIC_STATIC_ASSET_ORIGIN = "https://cdn-zcode.z.ai";
const PUBLIC_STATIC_ASSET_PATH_PREFIXES = [
  "/zcode/preinstalled-tools/",
  "/zcode/official-plugin/",
] as const;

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

function isAllowedPublicStaticAssetUrl(url: URL): boolean {
  if (url.origin !== PUBLIC_STATIC_ASSET_ORIGIN || url.username || url.password) {
    return false;
  }
  if (/%2e|%2f|%5c/iu.test(url.pathname)) {
    return false;
  }
  return PUBLIC_STATIC_ASSET_PATH_PREFIXES.some((prefix) => url.pathname.startsWith(prefix));
}

/** 默认策略为阻断官方平台域名；仅放行两条只读公共静态资产前缀。 */
export function shouldBlockOfficialPlatformUrl(input: string | URL): boolean {
  const url = parseUrlInput(input);
  if (url === null || !isOfficialPlatformHost(url.hostname)) {
    return false;
  }
  return !isAllowedPublicStaticAssetUrl(url);
}

export function assertOfficialPlatformBlocked(input: string | URL): void {
  if (!shouldBlockOfficialPlatformUrl(input)) {
    return;
  }
  const url = parseUrlInput(input);
  throw new Error(`Official platform endpoint is disabled: ${url?.origin ?? "official"}`);
}
