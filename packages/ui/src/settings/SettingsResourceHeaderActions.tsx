import { useCallback, useEffect, useRef, useState } from "react";
import {
  Download,
  LoaderCircle,
  MoreHorizontal,
  Plus,
  RefreshCcw,
  SquareArrowRightEnter,
} from "lucide-react";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

/** 本地目录扫描常在数十毫秒内返回，保持至少 350ms 旋转态避免刷新反馈一闪而过。 */
export const MINIMUM_REFRESH_FEEDBACK_MS = 350;

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as PromiseLike<unknown>).then === "function"
  );
}

/** 统一维护手动刷新的最小可视旋转时长、防连点与异常/卸载清理。 */
export function useMinimumRefreshFeedback(
  options: {
    active?: boolean;
    minDurationMs?: number;
  } = {},
): {
  refreshing: boolean;
  manualRefreshing: boolean;
  startRefresh: (action?: () => unknown) => void;
} {
  const { active = false, minDurationMs = MINIMUM_REFRESH_FEEDBACK_MS } = options;
  const [holding, setHolding] = useState(false);
  const activeRef = useRef(active);
  const holdingRef = useRef(false);
  const runningRef = useRef(false);
  const mountedRef = useRef(true);
  const runIdRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runIdRef.current += 1;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      runningRef.current = false;
      holdingRef.current = false;
    };
  }, []);

  const startRefresh = useCallback(
    (action?: () => unknown) => {
      if (runningRef.current || holdingRef.current || activeRef.current) {
        return;
      }
      const runId = runIdRef.current + 1;
      runIdRef.current = runId;
      const startedAt = Date.now();
      runningRef.current = true;
      holdingRef.current = true;
      setHolding(true);

      const finish = () => {
        if (!mountedRef.current || runIdRef.current !== runId) {
          return;
        }
        runningRef.current = false;
        const remaining = Math.max(0, minDurationMs - (Date.now() - startedAt));
        if (timerRef.current !== null) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        if (remaining === 0) {
          holdingRef.current = false;
          setHolding(false);
          return;
        }
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          if (!mountedRef.current || runIdRef.current !== runId) {
            return;
          }
          holdingRef.current = false;
          setHolding(false);
        }, remaining);
      };

      if (!action) {
        finish();
        return;
      }

      try {
        const result = action();
        if (isPromiseLike(result)) {
          void Promise.resolve(result).then(finish, finish);
        } else {
          finish();
        }
      } catch {
        finish();
      }
    },
    [minDurationMs],
  );

  return {
    refreshing: active || holding,
    manualRefreshing: holding,
    startRefresh,
  };
}

interface SettingsResourceHeaderActionsProps {
  onRefresh?: () => unknown;
  onImport?: () => void;
  onExport?: () => void;
  onNew?: () => void;
  refreshing?: boolean;
  refreshDisabled?: boolean;
  importDisabled?: boolean;
  exportDisabled?: boolean;
  newDisabled?: boolean;
  refreshTestId?: string;
  newTestId?: string;
  refreshLabel?: string;
  newLabel?: string;
  importActionId?: string;
  exportActionId?: string;
  newActionId?: string;
}

export function SettingsResourceHeaderActions({
  onRefresh,
  onImport,
  onExport,
  onNew,
  refreshing = false,
  refreshDisabled = false,
  importDisabled = false,
  exportDisabled = false,
  newDisabled = false,
  refreshTestId,
  newTestId,
  refreshLabel,
  newLabel: customNewLabel,
  importActionId,
  exportActionId,
  newActionId,
}: SettingsResourceHeaderActionsProps) {
  const { intl } = useZCodeIntl();
  const refreshFeedback = useMinimumRefreshFeedback({ active: refreshing });
  const isRefreshing = refreshFeedback.refreshing;
  const resolvedRefreshLabel = refreshLabel ?? intl.formatMessage({ id: "common.refresh" });
  const importLabel = intl.formatMessage({
    id: "settings.resourceActions.import",
  });
  const exportLabel = intl.formatMessage({
    id: "settings.resourceActions.export",
  });
  const moreActionsLabel = intl.formatMessage({
    id: "settings.resourceActions.more",
  });
  const newLabel = customNewLabel ?? intl.formatMessage({ id: "settings.create.action" });
  const hasOverflowActions = Boolean(onImport || onExport);

  return (
    // 手机窄屏下描述文字会把操作组挤到换行错位；compact-web 下操作组保持一行且不被压缩。
    <div className="flex flex-wrap items-center gap-2 compact-web:shrink-0 compact-web:flex-nowrap">
      {hasOverflowActions ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" size="icon-md" aria-label={moreActionsLabel}>
              <MoreHorizontal aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {onImport ? (
              <DropdownMenuItem
                data-settings-import-action={importActionId}
                disabled={importDisabled}
                onSelect={onImport}
              >
                <SquareArrowRightEnter aria-hidden="true" />
                {importLabel}
              </DropdownMenuItem>
            ) : null}
            {onExport ? (
              <DropdownMenuItem
                data-settings-export-action={exportActionId}
                disabled={exportDisabled}
                onSelect={onExport}
              >
                <Download aria-hidden="true" />
                {exportLabel}
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {onRefresh ? (
        <ControlHintTooltip title={resolvedRefreshLabel}>
          <Button
            type="button"
            variant="outline"
            size="icon-md"
            aria-label={resolvedRefreshLabel}
            data-testid={refreshTestId}
            disabled={refreshDisabled || isRefreshing}
            onClick={() => refreshFeedback.startRefresh(onRefresh)}
          >
            {isRefreshing ? (
              <LoaderCircle className="animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCcw aria-hidden="true" />
            )}
          </Button>
        </ControlHintTooltip>
      ) : null}
      {onNew ? (
        <Button
          type="button"
          variant="default"
          size="default"
          className="rounded-lg"
          data-settings-create-action={newActionId}
          aria-label={newLabel}
          data-testid={newTestId}
          disabled={newDisabled}
          onClick={onNew}
        >
          <Plus data-icon="inline-start" aria-hidden="true" />
          {newLabel}
        </Button>
      ) : null}
    </div>
  );
}
