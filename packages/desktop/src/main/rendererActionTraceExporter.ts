import type { SpanExporter } from "@opentelemetry/sdk-trace-base";

type EnvRecord = Record<string, string | undefined>;

// 遥测导出已强制关闭：忽略残留的 OTLP 环境变量，避免重建远端导出器。
export function resolveRendererActionTraceEndpoint(env: EnvRecord): string | undefined {
  void env;
  return undefined;
}

export function parseRendererActionTraceHeaders(
  value: string | undefined,
): Record<string, string> | undefined {
  if (!value?.trim()) return undefined;
  const headers: Record<string, string> = {};
  for (const pair of value.split(",")) {
    const separator = pair.indexOf("=");
    if (separator <= 0) continue;
    const key = safeDecode(pair.slice(0, separator).trim());
    const headerValue = safeDecode(pair.slice(separator + 1).trim());
    if (key && headerValue) headers[key] = headerValue;
  }
  return Object.keys(headers).length > 0 ? headers : undefined;
}

export function createRendererActionTraceExporter(env: EnvRecord): SpanExporter | undefined {
  void env;
  return undefined;
}

export function validHttpUrl(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  if (!normalized) return undefined;
  try {
    const parsed = new URL(normalized);
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.username ||
      parsed.password
    ) {
      return undefined;
    }
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
