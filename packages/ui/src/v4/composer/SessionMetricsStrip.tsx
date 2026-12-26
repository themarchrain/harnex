import { Fragment, useMemo } from "react";
import { Database, Timer, Zap } from "lucide-react";
import type { SessionDebugSnapshot } from "@zcode/shared";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { useSessionDebug } from "@/hooks/useSessionDebug.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

type SessionDebugRound = SessionDebugSnapshot["rounds"][number];
type FormatMessage = (
  descriptor: { id: string },
  values?: Record<string, string | number>,
) => string;

export type SessionMetricKey = "speed" | "ttft" | "cache";

export interface SessionMetricItem {
  key: SessionMetricKey;
  valueText: string;
  unitFull?: string;
  unitShort?: string;
  tooltip: string;
}

function formatNumber(locale: string, value: number, maximumFractionDigits: number): string {
  return new Intl.NumberFormat(locale || "en-US", {
    maximumFractionDigits,
    minimumFractionDigits: 0,
  }).format(value);
}

export function formatSessionMetricSpeed(value: number, locale: string): string {
  return formatNumber(locale, value, 1);
}

export function formatSessionMetricTtft(valueMs: number, locale: string): string {
  return `${formatNumber(locale, valueMs / 1000, 2)}s`;
}

export function formatSessionMetricCacheHitRate(value: number, locale: string): string {
  return new Intl.NumberFormat(locale || "en-US", {
    style: "percent",
    maximumFractionDigits: 1,
  }).format(Math.max(0, value));
}

export function buildSessionMetricItems({
  round,
  locale,
  formatMessage,
}: {
  round: SessionDebugRound | undefined;
  locale: string;
  formatMessage: FormatMessage;
}): SessionMetricItem[] {
  if (!round) {
    return [];
  }
  const items: SessionMetricItem[] = [];
  const { tokensPerSecond, timeToFirstContentMs, hitRate } = round;

  if (tokensPerSecond !== null && Number.isFinite(tokensPerSecond) && tokensPerSecond >= 0) {
    const valueText = formatSessionMetricSpeed(tokensPerSecond, locale);
    items.push({
      key: "speed",
      valueText,
      unitFull: " tok/s",
      unitShort: "t/s",
      tooltip: formatMessage(
        { id: "chat.sessionMetrics.outputSpeed" },
        { value: `${valueText} tok/s` },
      ),
    });
  }
  if (
    timeToFirstContentMs !== null &&
    timeToFirstContentMs !== undefined &&
    Number.isFinite(timeToFirstContentMs) &&
    timeToFirstContentMs >= 0
  ) {
    const valueText = formatSessionMetricTtft(timeToFirstContentMs, locale);
    items.push({
      key: "ttft",
      valueText,
      tooltip: formatMessage({ id: "chat.sessionMetrics.firstTokenLatency" }, { value: valueText }),
    });
  }
  if (hitRate !== null && Number.isFinite(hitRate) && hitRate >= 0) {
    const valueText = formatSessionMetricCacheHitRate(hitRate, locale);
    items.push({
      key: "cache",
      valueText,
      tooltip: formatMessage({ id: "chat.sessionMetrics.cacheHitRate" }, { value: valueText }),
    });
  }
  return items;
}

function SessionMetricIcon({ metricKey }: { metricKey: SessionMetricKey }) {
  const className =
    "size-[13px] shrink-0 text-foreground-subtle/80 transition-colors group-hover/metric:text-foreground/80 group-focus-visible/metric:text-foreground/80 dark:group-hover/metric:text-foreground/75 dark:group-focus-visible/metric:text-foreground/75 @max-xl/composer:size-3.5";
  if (metricKey === "speed") {
    return <Zap aria-hidden="true" className={className} />;
  }
  if (metricKey === "ttft") {
    return <Timer aria-hidden="true" className={className} />;
  }
  return <Database aria-hidden="true" className={className} />;
}

export function SessionMetricsStripView({ items }: { items: readonly SessionMetricItem[] }) {
  if (items.length === 0) {
    return null;
  }
  return (
    <div
      data-session-metrics-strip="true"
      className="inline-flex h-7 shrink-0 items-center gap-0.5 whitespace-nowrap px-0.5 text-[12px] text-foreground-subtle @max-2xl/composer:gap-0.5 @max-xl/composer:gap-0.5"
    >
      {items.map((item, index) => (
        <Fragment key={item.key}>
          {index > 0 ? (
            <span
              aria-hidden="true"
              className="mx-px h-[11px] w-px shrink-0 bg-border @max-xl/composer:hidden"
            />
          ) : null}
          <ControlHintTooltip title={item.tooltip}>
            <span
              role="img"
              tabIndex={0}
              aria-label={item.tooltip}
              data-session-metric={item.key}
              className="group/metric inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-lg px-[7px] transition-colors outline-none hover:bg-hover focus-visible:bg-hover @max-2xl/composer:gap-[3px] @max-2xl/composer:px-[5px] @max-xl/composer:size-7 @max-xl/composer:px-0"
            >
              <SessionMetricIcon metricKey={item.key} />
              <span className="tabular-nums text-foreground-subtle transition-colors group-hover/metric:text-foreground/88 group-focus-visible/metric:text-foreground/88 dark:group-hover/metric:text-foreground/80 dark:group-focus-visible/metric:text-foreground/80 @max-xl/composer:hidden">
                {item.valueText}
                {item.unitFull ? (
                  <span className="inline @max-2xl/composer:hidden">{item.unitFull}</span>
                ) : null}
                {item.unitShort ? (
                  <span className="hidden @max-2xl/composer:inline">{item.unitShort}</span>
                ) : null}
              </span>
            </span>
          </ControlHintTooltip>
        </Fragment>
      ))}
    </div>
  );
}

export function latestSessionMetricItems({
  rounds,
  locale,
  formatMessage,
}: {
  rounds: SessionDebugSnapshot["rounds"];
  locale: string;
  formatMessage: FormatMessage;
}): SessionMetricItem[] {
  return buildSessionMetricItems({
    round: rounds.at(-1),
    locale,
    formatMessage,
  });
}

export function SessionMetricsStrip({
  workspacePath,
  workspaceIdentity,
  sessionId,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  sessionId: string | null;
}) {
  const { intl, locale } = useZCodeIntl();
  const { rounds } = useSessionDebug({
    workspacePath,
    workspaceIdentity,
    taskId: sessionId,
  });
  const items = useMemo(
    () =>
      latestSessionMetricItems({
        rounds,
        locale,
        formatMessage: (descriptor, values) => intl.formatMessage(descriptor, values),
      }),
    [intl, locale, rounds],
  );
  return <SessionMetricsStripView items={items} />;
}
