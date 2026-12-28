const OFFICIAL_PLATFORM_HOSTS = ["zcode.z.ai", "cdn-zcode.z.ai", "cdn.codegeex.cn"] as const;
const PUBLIC_STATIC_ASSET_ORIGIN = "https://cdn-zcode.z.ai";
const PUBLIC_STATIC_ASSET_PATH_PREFIXES = [
  "/zcode/preinstalled-tools/",
  "/zcode/official-plugin/",
] as const;
const OFFICIAL_PLATFORM_BLOCKED_MESSAGE = "Official platform endpoint is disabled";
const STATIC_ASSET_ALLOWED_METHODS = new Set(["GET", "HEAD"]);
const CREDENTIAL_HEADER_NAMES = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "x-api-key",
  "x-goog-api-key",
  "x-coding-plan-api-key",
  "api-key",
  "x-api-token",
  "x-zhipuai-api-key",
  "x-bigmodel-api-key",
  "x-bigmodel-authorization",
  "x-marketplace-token",
  "x-provider-token",
  "x-zcode-authorization",
  "x-zcode-intranet-token",
]);
const STATIC_ASSET_TELEMETRY_HEADER_NAMES = new Set([
  "x-request-id",
  "x-session-id",
  "x-query-id",
  "x-trace-id",
  "traceparent",
  "tracestate",
  "x-title",
  "x-platform",
  "x-client-language",
  "x-client-timezone",
]);
const STATIC_ASSET_REDIRECT_HEADER_NAMES = [
  "accept",
  "accept-encoding",
  "accept-language",
  "cache-control",
  "if-none-match",
  "if-modified-since",
  "range",
  "user-agent",
] as const;
const REDIRECT_BODY_HEADER_NAMES = [
  "content-encoding",
  "content-language",
  "content-location",
  "content-length",
  "content-type",
];
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

type HeaderInput =
  | Headers
  | Readonly<Record<string, string>>
  | readonly (readonly [string, string])[];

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
  const url = parseUrlInput(input);
  if (url === null || !shouldBlockOfficialPlatformUrl(url)) {
    return;
  }
  throw new Error(`${OFFICIAL_PLATFORM_BLOCKED_MESSAGE}: ${url.origin}`);
}

export interface OfficialPlatformRequestPolicyInput {
  readonly url: string | URL;
  readonly method?: string;
  readonly headers?: HeaderInput;
  readonly hasBody?: boolean;
}

/** Static asset whitelist is read-only: GET/HEAD, no body, and no credential or telemetry headers. */
export function assertOfficialPlatformRequestAllowed(
  input: OfficialPlatformRequestPolicyInput,
): void {
  const url = parseUrlInput(input.url);
  if (url === null) {
    return;
  }
  if (isOfficialPlatformHost(url.hostname) && !isAllowedPublicStaticAssetUrl(url)) {
    throw new Error(`${OFFICIAL_PLATFORM_BLOCKED_MESSAGE}: ${url.origin}`);
  }
  if (!isAllowedPublicStaticAssetUrl(url)) {
    return;
  }
  const method = (input.method ?? "GET").toUpperCase();
  if (!STATIC_ASSET_ALLOWED_METHODS.has(method)) {
    throw new Error(`Official static asset endpoint only allows GET and HEAD: ${method}`);
  }
  if (input.hasBody) {
    throw new Error("Official static asset endpoint does not allow request bodies");
  }
  for (const name of readHeaderNames(input.headers)) {
    if (isStaticAssetForbiddenHeader(name)) {
      throw new Error(`Official static asset endpoint rejects request header: ${name}`);
    }
  }
}

export function stripOfficialPlatformCredentialHeaders(headers: Headers): void {
  for (const name of [...headers.keys()]) {
    if (CREDENTIAL_HEADER_NAMES.has(name.toLowerCase())) {
      headers.delete(name);
    }
  }
}

export function stripOfficialPlatformStaticAssetHeaders(headers: Headers): void {
  for (const name of [...headers.keys()]) {
    const lower = name.toLowerCase();
    if (CREDENTIAL_HEADER_NAMES.has(lower) || isStaticAssetTelemetryHeader(lower)) {
      headers.delete(name);
    }
  }
}

export interface OfficialPlatformRedirectRequest<TBody = unknown> {
  readonly body?: TBody;
  readonly headers: Headers;
  readonly method: string;
  readonly url: URL;
}

export function createOfficialPlatformRedirectRequest<TBody>(
  request: OfficialPlatformRedirectRequest<TBody>,
  response: { readonly status: number; readonly location: string | null },
): OfficialPlatformRedirectRequest<TBody> | null {
  if (!REDIRECT_STATUSES.has(response.status) || !response.location) {
    return null;
  }
  const redirectUrl = new URL(response.location, request.url);
  const method = request.method.toUpperCase();
  const switchesToGet =
    ((response.status === 301 || response.status === 302) && method === "POST") ||
    (response.status === 303 && method !== "GET" && method !== "HEAD");
  const isStaticAssetRedirect = isAllowedPublicStaticAssetUrl(redirectUrl);
  const headers = isStaticAssetRedirect
    ? createStaticAssetRedirectHeaders(request.headers)
    : new Headers(request.headers);
  if (!isStaticAssetRedirect && redirectUrl.origin !== request.url.origin) {
    stripOfficialPlatformCredentialHeaders(headers);
  }
  if (switchesToGet) {
    for (const name of REDIRECT_BODY_HEADER_NAMES) {
      headers.delete(name);
    }
  }
  return {
    ...(!switchesToGet && request.body !== undefined ? { body: request.body } : {}),
    headers,
    method: switchesToGet ? "GET" : method,
    url: redirectUrl,
  };
}

function readHeaderNames(headers: HeaderInput | undefined): string[] {
  if (!headers) return [];
  if (headers instanceof Headers) return [...headers.keys()];
  if (Array.isArray(headers)) return headers.map(([name]) => name);
  return Object.keys(headers);
}

function createStaticAssetRedirectHeaders(source: Headers): Headers {
  const headers = new Headers();
  for (const name of STATIC_ASSET_REDIRECT_HEADER_NAMES) {
    const value = source.get(name);
    if (value !== null) {
      headers.set(name, value);
    }
  }
  return headers;
}

function isStaticAssetTelemetryHeader(lowerName: string): boolean {
  return lowerName.startsWith("x-zcode-") || STATIC_ASSET_TELEMETRY_HEADER_NAMES.has(lowerName);
}

function isStaticAssetForbiddenHeader(name: string): boolean {
  const lower = name.toLowerCase();
  return CREDENTIAL_HEADER_NAMES.has(lower) || isStaticAssetTelemetryHeader(lower);
}
