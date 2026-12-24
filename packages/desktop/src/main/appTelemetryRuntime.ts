import type { TelemetryRendererContext } from "@zcode/shared";

interface StartupCoordinatorLike {
  onRendererReady(input: { hasPendingOAuthCallback: boolean; rendererId: number }): boolean;
  onOAuthCallbackHandled(input: { rendererId: number }): boolean;
}

interface TelemetryCoreLike {
  reportAppLaunch(context: TelemetryRendererContext): Promise<void>;
  reportAppDailyActive(context: TelemetryRendererContext): Promise<void>;
}

type DailyActiveInterval = ReturnType<typeof setInterval> | number;

interface AppTelemetryRuntimeDependencies {
  telemetryCore: TelemetryCoreLike;
  appLaunchCoordinator: StartupCoordinatorLike;
  onError?: (error: unknown) => void;
  dailyActiveHeartbeatIntervalMs?: number;
  setInterval?: (handler: () => void, timeout: number) => DailyActiveInterval;
  clearInterval?: (interval: DailyActiveInterval) => void;
}

/** 遥测发送已强制关闭：只维护渲染上下文与启动协调器状态，不创建心跳也不触发上报。 */
export function createAppTelemetryRuntime({
  appLaunchCoordinator,
}: AppTelemetryRuntimeDependencies) {
  const rendererContexts = new Map<number, TelemetryRendererContext>();
  let latestRendererContext: TelemetryRendererContext | null = null;

  return {
    syncRendererContext(input: { rendererId: number; context: TelemetryRendererContext }): void {
      rendererContexts.set(input.rendererId, input.context);
      latestRendererContext = input.context;
    },

    getLatestRendererContext(): TelemetryRendererContext | null {
      return latestRendererContext;
    },

    getRendererContext(rendererId: number): TelemetryRendererContext | null {
      return rendererContexts.get(rendererId) ?? null;
    },

    setInteractive(nextInteractive: boolean): void {
      void nextInteractive;
    },

    onRendererReady(input: { hasPendingOAuthCallback: boolean; rendererId: number }): void {
      appLaunchCoordinator.onRendererReady(input);
    },

    onOAuthCallbackHandled(input: { rendererId: number }): void {
      appLaunchCoordinator.onOAuthCallbackHandled(input);
    },

    dispose(): void {},
  };
}
