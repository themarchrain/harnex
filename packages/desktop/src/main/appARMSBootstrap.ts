import armsRum from "@arms/rum-electron";

interface ArmsRumShortCircuit {
  getConfig: () => Record<string, unknown>;
  setConfig: (...args: unknown[]) => void;
  sendCustom: (...args: unknown[]) => void;
  sendEvent: (...args: unknown[]) => void;
}

// ARMS RUM 初始化已强制关闭；把同一单例上的既有调用改成空操作，避免未初始化配置读取抛错。
const shortCircuit = armsRum as unknown as ArmsRumShortCircuit;
shortCircuit.getConfig = () => ({});
shortCircuit.setConfig = () => {};
shortCircuit.sendCustom = () => {};
shortCircuit.sendEvent = () => {};

/** 主进程 ARMS RUM 不初始化，接口保持已 resolve，避免启动阶段被遥测等待阻塞。 */
export const armsInitPromise: Promise<void> = Promise.resolve();
