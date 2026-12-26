import { useCallback, useContext, useEffect } from "react";
import type { IPluginManagementService } from "@zcode/services";
import {
  normalizeWorkModeId,
  type IPlatformService,
} from "@zcode/shared";
import { logger } from "@/logger.js";
import { reportAppTelemetryEvent, toTelemetryUiMode } from "@/lib/appTelemetry.js";
import { StoreContext } from "@/store/StoreProvider.js";

type WorkModeSwitchPlatform = Pick<IPlatformService, "reportTelemetryEvent">;
type WorkModeSwitchRegion = "app.profile" | "app.setting" | "app.onboarding";

export interface WorkModeSwitchOptions {
  pluginService?: IPluginManagementService | null;
  workspacePath?: string | null;
  workspaceIdentity?: string;
}

const latestRequestByService = new WeakMap<IPluginManagementService, { id: number }>();

function beginRequest(service: IPluginManagementService): number {
  let tracker = latestRequestByService.get(service);
  if (!tracker) {
    tracker = { id: 0 };
    latestRequestByService.set(service, tracker);
  }
  tracker.id += 1;
  return tracker.id;
}

export interface PluginListWorkModeSyncOptions {
  hasLoaded: boolean;
  storeMatchesTarget: boolean;
  workMode: string;
  globalWorkMode: string;
  syncWorkMode: (workMode: string) => void;
}

/**
 * 全局工作模式是常规页、插件页与侧栏的共同状态源；插件页加载或命中缓存时
 * 只把全局模式投影到插件列表，不用残留的列表模式反向覆盖全局状态。
 */
export function usePluginListWorkModeSync({
  hasLoaded,
  storeMatchesTarget,
  workMode,
  globalWorkMode,
  syncWorkMode,
}: PluginListWorkModeSyncOptions): void {
  const normalizedWorkMode = normalizeWorkModeId(workMode);
  const normalizedGlobalWorkMode = normalizeWorkModeId(globalWorkMode);
  useEffect(() => {
    if (!storeMatchesTarget || !hasLoaded) return;
    if (normalizedWorkMode !== normalizedGlobalWorkMode) {
      syncWorkMode(normalizedGlobalWorkMode);
    }
  }, [hasLoaded, normalizedGlobalWorkMode, normalizedWorkMode, storeMatchesTarget, syncWorkMode]);
}

/**
 * Global work mode switches update the visual preference immediately, then send one
 * atomic setWorkMode request. Only the newest request may roll back on failure.
 */
export function useSetWorkModeWithTelemetry(
  platform: WorkModeSwitchPlatform,
  eventRegion: WorkModeSwitchRegion,
  options: WorkModeSwitchOptions = {},
): (workMode: string) => Promise<boolean> {
  const store = useContext(StoreContext);
  if (!store) throw new Error("useSetWorkModeWithTelemetry 必须在 StoreProvider 内使用");
  const { pluginService, workspacePath, workspaceIdentity } = options;
  return useCallback(
    async (nextWorkMode: string) => {
      const workMode = normalizeWorkModeId(nextWorkMode);
      const previousWorkMode = store.getState().workMode;
      if (workMode === previousWorkMode) return true;
      const previousInterfaceMode = store.getState().interfaceMode;
      store.getState().setWorkMode(workMode);
      const currentInterfaceMode = store.getState().interfaceMode;
      if (previousInterfaceMode !== currentInterfaceMode) {
        void reportAppTelemetryEvent(
          platform,
          {
            elementName: "ui_mode_switch",
            eventRegion,
            eventType: "ck",
            eventExtraDetail: {
              previous_ui_mode: toTelemetryUiMode(previousInterfaceMode),
              ui_mode: toTelemetryUiMode(currentInterfaceMode),
            },
          },
          "interfaceModeTelemetry",
        );
      }
      if (!pluginService || !workspacePath) return true;
      const requestId = beginRequest(pluginService);
      try {
        await pluginService.setWorkMode({
          workspacePath,
          ...(workspaceIdentity ? { workspaceIdentity } : {}),
          workMode,
        });
        return true;
      } catch (error) {
        logger.error("[WorkMode] setWorkMode failed", {
          workMode,
          error: error instanceof Error ? error.message : String(error),
        });
        const tracker = latestRequestByService.get(pluginService);
        if (!tracker || tracker.id !== requestId) return true;
        store.getState().setWorkMode(previousWorkMode);
        return false;
      }
    },
    [eventRegion, platform, pluginService, store, workspaceIdentity, workspacePath],
  );
}
