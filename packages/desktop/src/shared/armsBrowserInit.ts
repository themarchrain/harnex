import type { ZCodeRuntimeEnv } from "@zcode/shared";

/** 渲染进程 RUM 已强制关闭；保留空实现兼容既有调用。 */
export function initArmsBrowserRumOnce(runtimeEnv: ZCodeRuntimeEnv): boolean {
  void runtimeEnv;
  return false;
}

export function scheduleArmsBrowserRumInit(runtimeEnv: ZCodeRuntimeEnv, maxAttempts = 50): void {
  void runtimeEnv;
  void maxAttempts;
}
