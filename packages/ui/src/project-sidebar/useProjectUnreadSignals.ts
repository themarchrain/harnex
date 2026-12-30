import { useCallback, useEffect, useRef } from "react";
import type { ProjectTaskRef, WindowHostTaskUnreadSignal } from "@/project-sidebar/contract.js";
import { mutateProjectTask } from "@/project-sidebar/task-mutation.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { useTabStoreApi } from "@/store/TabStoreProvider.js";
import { isWorkspaceTab } from "@/store/tabStore.js";
import { useZCodeSessionStore } from "@/store/zcodeSessionStore.js";
import { onTaskNavigationCommitted } from "@/store/zcodeSessionStoreNavigation.js";
import { logger } from "@/logger.js";

/** 前台完成补记记录：written=已补写，marker=补写回包的未读版本（自动清除的 CAS 凭据）。 */
interface ForegroundCompletionEntry {
  target: WindowHostTaskUnreadSignal["address"];
  written: boolean;
  marker?: number;
}
type ForegroundCompletionMap = Map<string, ForegroundCompletionEntry>;

export function pruneForegroundCompletionsOnNavigation(
  foregroundCompletions: ForegroundCompletionMap,
  currentTaskKey: string,
): void {
  for (const [key, entry] of foregroundCompletions) {
    if (!entry.written && key !== currentTaskKey) foregroundCompletions.delete(key);
  }
}

const MAX_RECENT_BACKGROUND_UNREAD_MARKERS = 64;

export interface UseProjectUnreadSignalsOptions {
  /** 草稿转正等待目录确认期间，判断完成信号是否属于当前聚焦草稿正在提升的新任务。 */
  isPendingDraftTaskViewing?: (target: ProjectTaskRef) => boolean;
}

function getUnreadTaskKey(target: ProjectTaskRef): string {
  return JSON.stringify([target.workspaceIdentity?.trim() || target.workspacePath, target.taskId]);
}

function isDesktopViewingTarget(
  tabs: ReturnType<typeof useTabStoreApi>,
  target: ProjectTaskRef,
  isPendingDraftTaskViewing?: (target: ProjectTaskRef) => boolean,
): boolean {
  const tabState = tabs.getState();
  const tab = tabState.tabs.find((item) => item.id === tabState.activeTabId);
  const key = target.workspaceIdentity?.trim() || target.workspacePath;
  if (
    !tab ||
    !isWorkspaceTab(tab) ||
    (tab.workspaceIdentity?.trim() || tab.workspacePath) !== key
  ) {
    return false;
  }
  const state = useZCodeSessionStore.getState();
  const workspaceState = state.getWorkspaceState(target.workspacePath, target.workspaceIdentity);
  // 草稿提升期间 activeTaskId 仍为 null、历史尚未入栈；此时只认目录提交器登记且焦点代际未变的待提升任务，
  // 避免首轮快速完成误走后台未读分支（同时不影响 blur 的离开补记与其它后台任务提醒）。
  if (workspaceState.activeTaskId === null) {
    return isPendingDraftTaskViewing?.(target) ?? false;
  }
  const route = state.taskNavHistory.entries[state.taskNavHistory.cursor];
  // 前台完成只认完整导航地址；缓存 activeTaskId 或其它工作区的同名任务不代表当前页面。
  return Boolean(
    route?.kind === "task" &&
    route.taskId === target.taskId &&
    (route.workspaceIdentity?.trim() || route.workspacePath) === key &&
    workspaceState.activeTaskId === target.taskId,
  );
}

/** 目录 Provider 是唯一消费者；只保存接收水位与在途命令，不另存一份未读状态。 */
export function useProjectUnreadSignals(
  scopes: Array<{ workspacePath: string; workspaceIdentity?: string }>,
  refresh: () => Promise<void>,
  options?: UseProjectUnreadSignalsOptions,
) {
  const services = useBaseWorkspaceServices();

  const tabs = useTabStoreApi();
  const scopeKey = JSON.stringify(scopes);
  const latestRefresh = useRef(refresh);
  latestRefresh.current = refresh;
  const latestServices = useRef(services);
  latestServices.current = services;
  const latestTabs = useRef(tabs);
  latestTabs.current = tabs;
  const latestIsPendingDraftTaskViewing = useRef(options?.isPendingDraftTaskViewing);
  latestIsPendingDraftTaskViewing.current = options?.isPendingDraftTaskViewing;
  const windowBlurredRef = useRef(
    typeof document !== "undefined" && typeof document.hasFocus === "function"
      ? !document.hasFocus()
      : false,
  );
  const disposedRef = useRef(false);
  const isWindowFocusedAndVisible = useCallback(
    () => !disposedRef.current && !document.hidden && !windowBlurredRef.current,
    [],
  );
  // 仅记录由被动信号在草稿登记 ACK 之前误落库的未读 marker，供转正提交时按精确版本 CAS 清除；
  // 手动标记未读不经过 receive，不会被自动清除。
  const recentBackgroundUnreadMarkersRef = useRef(
    new Map<string, { marker: number; remoteSessionId?: string }>(),
  );
  const received = useRef(new Map<string, { updatedAt: number; status: string }>());
  // useRef 而非 effect 内 Map：scopeKey 等依赖变化会让 effect 重跑，
  // 未补写/未清除的记录不能跟着闭包一起丢。
  const foregroundCompletionsRef = useRef<ForegroundCompletionMap>(new Map());
  // 同一任务的串行队列与在途标记必须跨 effect 存活：effect 重跑（scopeKey/services
  // 变化）后，旧实例未完成的 mark-unread 与新实例的重试/清除仍共用一条链，
  // 否则迟到的旧补写会在自动清除之后落库，重新制造无法自动清除的未读。
  const foregroundQueuesRef = useRef(new Map<string, Promise<void>>());
  // 在途补写按任务存 Promise：focus 早于补写回包到达时，flushThenClear 必须
  // 等待在途 Promise 落定后再做 marker CAS 清除，否则清除读不到 marker 而失效。
  const foregroundPendingWritesRef = useRef(new Map<string, Promise<void>>());
  const foregroundPendingClearsRef = useRef(new Set<string>());
  // 队列挂在组件级 ref 上：跨 effect 串行；命令自身负责校验当前记录是否仍然有效。
  const enqueueForegroundCommand = useCallback(
    (target: ProjectTaskRef, command: () => Promise<void>) => {
      const key = getUnreadTaskKey(target);
      const previous = foregroundQueuesRef.current.get(key) ?? Promise.resolve();
      const current = previous.then(command);
      const settled = current
        .catch(() => {})
        .finally(() => {
          if (foregroundQueuesRef.current.get(key) === settled) {
            foregroundQueuesRef.current.delete(key);
          }
        });
      foregroundQueuesRef.current.set(key, settled);
      return current;
    },
    [],
  );
  const reconcileDraftPromotionUnread = useCallback(
    (target: ProjectTaskRef) => {
      const key = getUnreadTaskKey(target);
      const markerMap = recentBackgroundUnreadMarkersRef.current;
      const recorded = markerMap.get(key);
      if (!recorded || disposedRef.current) return;
      markerMap.delete(key);
      if (
        !isDesktopViewingTarget(latestTabs.current, target, latestIsPendingDraftTaskViewing.current)
      ) {
        return;
      }
      const entryTarget: WindowHostTaskUnreadSignal["address"] = {
        ...target,
        ...(recorded.remoteSessionId ? { remoteSessionId: recorded.remoteSessionId } : {}),
      };
      // 转正提交瞬间仍停留在目标任务但窗口失焦或页面隐藏时，不丢弃 marker，
      // 而是转入 foregroundCompletions，待后续重新聚焦且可见时按精确版本 CAS 自动清除。
      if (!isWindowFocusedAndVisible()) {
        foregroundCompletionsRef.current.set(key, {
          target: entryTarget,
          written: true,
          marker: recorded.marker,
        });
        return;
      }
      const ports = {
        service: latestServices.current.zcodeTaskService,
        controller: latestServices.current.windowControllerService,
      };
      void enqueueForegroundCommand(target, async () => {
        if (disposedRef.current) return;
        if (
          !isDesktopViewingTarget(
            latestTabs.current,
            target,
            latestIsPendingDraftTaskViewing.current,
          )
        ) {
          return;
        }
        if (!isWindowFocusedAndVisible()) {
          foregroundCompletionsRef.current.set(key, {
            target: entryTarget,
            written: true,
            marker: recorded.marker,
          });
          return;
        }
        await mutateProjectTask(
          ports,
          target,
          { kind: "mark-read", expectedUnreadAt: recorded.marker },
          recorded.remoteSessionId,
        );
      })
        .then(async () => {
          if (!disposedRef.current) await latestRefresh.current();
        })
        .catch((error: unknown) => {
          if (!disposedRef.current) {
            logger.warn("[project-sidebar] 首发草稿转正自动已读失败", { ...target, error });
            void latestRefresh.current();
          }
        });
    },
    [enqueueForegroundCommand, isWindowFocusedAndVisible],
  );
  useEffect(() => {
    let disposed = false;
    disposedRef.current = false;
    const pending = new Set<{
      target: WindowHostTaskUnreadSignal["address"];
      viewed: boolean;
      started: boolean;
    }>();
    const ports = {
      service: services.zcodeTaskService,
      controller: services.windowControllerService,
    };
    const foregroundCompletions = foregroundCompletionsRef.current;
    // 窗口聚焦可见且正在查看目标任务时，完成即视为已读，不再登记等待离开补记；
    // 仅当完成发生在后台会话、窗口已失焦或隐藏状态时标记未读。失焦/隐藏时完成仍记录
    // 在 foregroundCompletions 并立即补写，待用户重新聚焦且该任务仍在面前时按精确
    // marker CAS 自动清除，避免蓝点卡在正打开的任务上。
    // 补写/清除的串行队列与在途标记挂在组件级 ref 上（跨 effect 共享）：effect 重跑
    // 后旧实例未完成的命令由新实例按共享记录继续，不会静默跳过或重复写入。
    const flushOnLeave = () => {
      const writes: Array<Promise<void>> = [];
      for (const [key, entry] of foregroundCompletions) {
        if (entry.written) continue;
        if (!isDesktopViewing(entry.target) && !isRemoteViewing(entry.target)) {
          foregroundCompletions.delete(key);
          continue;
        }
        // 已有在途补写：等待它完成（而不是跳过）。跳过会让紧随其后的
        // 自动清除读不到 marker，未读会永久卡在正打开的任务上。
        const pendingWrite = foregroundPendingWritesRef.current.get(key);
        if (pendingWrite) {
          writes.push(pendingWrite);
          continue;
        }
        const command = enqueueForegroundCommand(entry.target, async () => {
          // 记录已被新信号覆盖/清除时，迟到回包不再驱动状态。
          if (foregroundCompletionsRef.current.get(key) !== entry) return;
          const meta = await mutateProjectTask(
            ports,
            entry.target,
            { kind: "mark-unread" },
            entry.target.remoteSessionId,
          );
          // 写成功才置 written；失败保持 false，下个生命周期事件重试，不丢提醒。
          entry.written = true;
          if (meta?.unreadAt != null) entry.marker = meta.unreadAt;
        })
          .then(async () => {
            foregroundPendingWritesRef.current.delete(key);
            if (!disposed) await latestRefresh.current();
          })
          .catch((error: unknown) => {
            foregroundPendingWritesRef.current.delete(key);
            if (!disposed) {
              logger.warn("[project-sidebar] 前台完成补记未读写入失败", {
                ...entry.target,
                error,
              });
              void latestRefresh.current();
            }
          });
        foregroundPendingWritesRef.current.set(key, command);
        writes.push(command);
      }
      return Promise.all(writes);
    };
    const clearOnFocus = () => {
      if (!isWindowFocusedAndVisible()) return;
      for (const [key, entry] of [...foregroundCompletions]) {
        // 只清「已补写且用户回到窗口时任务仍在面前」的记录；
        // 未补写的（还没离开过）保持记录，等真正的离开事件。
        if (!entry.written || entry.marker == null) continue;
        // focus 与 visibilitychange-visible 可能连发：在途清除去重，避免重复 mark-read。
        if (foregroundPendingClearsRef.current.has(key)) continue;
        if (!(isDesktopViewing(entry.target) || isRemoteViewing(entry.target))) continue;
        foregroundPendingClearsRef.current.add(key);
        // mark-read 排在同一任务队列里补写之后执行：此时补写回包已到、marker 已就位。
        // marker 仍为空说明补写失败（保留记录等下次离开重试）；CAS 成功才移除记录。
        // 执行前再次复核聚焦、可见与当前任务资格，阻断等待期间失焦或切走导致的误清。
        void enqueueForegroundCommand(entry.target, async () => {
          if (!isWindowFocusedAndVisible()) return;
          if (!(isDesktopViewing(entry.target) || isRemoteViewing(entry.target))) return;
          if (foregroundCompletionsRef.current.get(key) !== entry || entry.marker == null) return;
          await mutateProjectTask(
            ports,
            entry.target,
            { kind: "mark-read", expectedUnreadAt: entry.marker },
            entry.target.remoteSessionId,
          );
          if (foregroundCompletionsRef.current.get(key) === entry) {
            foregroundCompletionsRef.current.delete(key);
          }
          recentBackgroundUnreadMarkersRef.current.delete(key);
        })
          .then(async () => {
            foregroundPendingClearsRef.current.delete(key);
            if (!disposed) await latestRefresh.current();
          })
          .catch((error: unknown) => {
            foregroundPendingClearsRef.current.delete(key);
            if (!disposed) {
              logger.warn("[project-sidebar] 前台完成自动已读失败", { ...entry.target, error });
              void latestRefresh.current();
            }
          });
      }
    };
    const isRemoteViewing = (_target: WindowHostTaskUnreadSignal["address"]) => false;

    const isDesktopViewing = (target: ProjectTaskRef) =>
      isDesktopViewingTarget(tabs, target, latestIsPendingDraftTaskViewing.current);
    // 跨工作区先激活 tab 会暴露缓存任务，草稿也可能保留旧历史；只消费选择提交的完整目标。
    const onVisibilityChange = () => {
      // 最小化/遮挡 = 离开（补写）；恢复可见 = 回来（先重试补写，再自动清除在面前的）。
      if (document.hidden) flushOnLeave();
      else flushThenClear();
    };
    const onBlur = () => {
      windowBlurredRef.current = true;
      void flushOnLeave();
    };
    const onFocus = () => {
      windowBlurredRef.current = false;
      void flushThenClear();
    };
    const flushThenClear = async () => {
      // 回到窗口/恢复可见：先等补写落定（source 恢复后补上提醒），
      // 复核仍聚焦且可见后再对已补写且仍在面前的任务做自动清除。
      await flushOnLeave();
      if (!isWindowFocusedAndVisible()) return;
      clearOnFocus();
    };
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);
    const navigation = onTaskNavigationCommitted((target) => {
      pruneForegroundCompletionsOnNavigation(foregroundCompletions, getUnreadTaskKey(target));
      for (const operation of pending) {
        if (
          operation.target.taskId === target.taskId &&
          (operation.target.workspaceIdentity?.trim() || operation.target.workspacePath) ===
            (target.workspaceIdentity?.trim() || target.workspacePath) &&
          isDesktopViewing(target)
        )
          operation.viewed = true;
      }
    });
    const receive = (signal: WindowHostTaskUnreadSignal) => {
      if (disposed) return;
      const target = signal.address;
      const key = JSON.stringify([
        target.workspaceIdentity?.trim() || target.workspacePath,
        target.taskId,
      ]);
      const previous = received.current.get(key);
      if (
        previous &&
        (previous.updatedAt > signal.updatedAt ||
          (previous.updatedAt === signal.updatedAt && previous.status === signal.status))
      )
        return;
      received.current.set(key, signal);
      if (isDesktopViewing(target) || isRemoteViewing(target)) {
        const unreadKey = getUnreadTaskKey(target);
        if (!document.hidden && !windowBlurredRef.current) {
          // 修复原因：此前聚焦可见完成的任务仍写入 foregroundCompletions，用户切出窗口
          // 失焦时会误触发补记未读蓝/红点。防回归约束：聚焦可见完成直接视为已读，仅清理
          // 尚未写入的陈旧记录，不影响手动标未读与已补写的自动清除链。
          if (!foregroundCompletions.get(unreadKey)?.written) {
            foregroundCompletions.delete(unreadKey);
          }
          return;
        }
        // 信号到达时窗口已失焦或页面隐藏（不会再收到离开事件），立即补写未读；
        // 若同一任务已有在途补写则复用原记录，避免覆盖导致回包校验失效。
        if (!foregroundPendingWritesRef.current.has(unreadKey)) {
          foregroundCompletions.set(unreadKey, { target, written: false });
        }
        void flushOnLeave();
        return;
      }
      // 非查看路径本来就要写未读，顺带清掉可能残留的前台完成记录，避免重复补写。
      foregroundCompletions.delete(getUnreadTaskKey(target));
      const operation = { target, viewed: false, started: false };
      pending.add(operation);
      let committed = false;
      void enqueueForegroundCommand(target, async () => {
        try {
          if (disposed || operation.viewed || isDesktopViewing(target) || isRemoteViewing(target))
            return;
          operation.started = true;
          const meta = await mutateProjectTask(
            ports,
            target,
            { kind: "mark-unread" },
            target.remoteSessionId,
          );
          committed = true;
          if (disposed) return;
          const markerKey = getUnreadTaskKey(target);
          if (operation.viewed && meta?.unreadAt != null) {
            recentBackgroundUnreadMarkersRef.current.delete(markerKey);
            await mutateProjectTask(
              ports,
              target,
              { kind: "mark-read", expectedUnreadAt: meta.unreadAt },
              target.remoteSessionId,
            );
          } else if (meta?.unreadAt != null) {
            const markerMap = recentBackgroundUnreadMarkersRef.current;
            markerMap.delete(markerKey);
            markerMap.set(markerKey, {
              marker: meta.unreadAt,
              ...(target.remoteSessionId ? { remoteSessionId: target.remoteSessionId } : {}),
            });
            if (markerMap.size > MAX_RECENT_BACKGROUND_UNREAD_MARKERS) {
              const oldestKey = markerMap.keys().next().value;
              if (oldestKey !== undefined) markerMap.delete(oldestKey);
            }
          }
        } finally {
          // JS同步结束处移除，防止回包处理已完成但pending尚存时丢掉新的查看命令。
          pending.delete(operation);
        }
      })
        .then(async () => {
          if (!disposed) await latestRefresh.current();
        })
        .catch((error: unknown) => {
          if (disposed) return;
          if (!committed && received.current.get(key) === signal) received.current.delete(key);
          logger.warn("[project-sidebar] 后台完成未读写入失败", { ...target, error });
          void latestRefresh.current();
        })
        .finally(() => pending.delete(operation));
    };
    const subscriptions = services.windowControllerService
      ? [services.windowControllerService.onDynamicTaskUnreadSignal()(receive)]
      : scopes.map((scope) =>
          services.zcodeTaskService.onDynamicWorkspaceEvent(scope)((event) => {
            if (
              event.type !== "workspace_task_list_changed" ||
              event.reason !== "task_status_changed" ||
              event.unreadSignal !== "background_terminal" ||
              !event.taskMeta ||
              (event.taskMeta.status !== "completed" && event.taskMeta.status !== "error")
            )
              return;
            receive({
              address: {
                taskId: event.taskId ?? event.taskMeta.taskId,
                workspacePath: event.workspacePath,
                ...(event.workspaceIdentity ? { workspaceIdentity: event.workspaceIdentity } : {}),
              },
              updatedAt: event.taskMeta.updatedAt,
              status: event.taskMeta.status,
            });
          }),
        );
    return () => {
      disposed = true;
      disposedRef.current = true;
      subscriptions.forEach((subscription) => subscription.dispose());
      navigation.dispose();
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [
    services,
    tabs,
    enqueueForegroundCommand,
    isWindowFocusedAndVisible,
    services.windowControllerService ? "controller" : scopeKey,
  ]);
  return { reconcileDraftPromotionUnread };
}
