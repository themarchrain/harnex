function isTelemetryEnvKey(key: string): boolean {
  return key.startsWith("OTEL_") || key.startsWith("ZCODE_PACKAGED_AGENT_OTEL_");
}

/**
 * 返回移除 OTLP 变量的环境副本。模型遥测不再初始化，宿主残留的导出器配置也不会
 * 进入协议运行时及其子进程。
 */
export function prepareZCodeTelemetryEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !isTelemetryEnvKey(key)));
}
