import type { PrepareModelTelemetryOptions } from "@zcode/telemetry";

function isTelemetryEnvKey(key: string): boolean {
  return key.startsWith("OTEL_") || key.startsWith("ZCODE_PACKAGED_AGENT_OTEL_");
}

/** 遥测初始化已强制关闭：只返回移除了 OTLP 变量的环境副本，不启动导出器。 */
export async function prepareZCodeTelemetryEnv(
  env: NodeJS.ProcessEnv = process.env,
  options: PrepareModelTelemetryOptions = {},
): Promise<NodeJS.ProcessEnv> {
  void options;
  return Object.fromEntries(Object.entries(env).filter(([key]) => !isTelemetryEnvKey(key)));
}

/** 遥测已强制关闭，保留入口供调用方收尾。 */
export async function shutdownZCodeTelemetry(): Promise<void> {}
