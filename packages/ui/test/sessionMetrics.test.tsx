import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import {
  buildSessionMetricItems,
  formatSessionMetricCacheHitRate,
  formatSessionMetricSpeed,
  formatSessionMetricTtft,
  latestSessionMetricItems,
  SessionMetricsStripView,
} from "@/v4/composer/SessionMetricsStrip.js";

const zhMessages: Record<string, string> = {
  "chat.sessionMetrics.outputSpeed": "输出速度：{value}",
  "chat.sessionMetrics.firstTokenLatency": "首字延迟（TTFT）：{value}",
  "chat.sessionMetrics.cacheHitRate": "本次缓存命中率：{value}",
};

function formatZh(descriptor: { id: string }, values?: Record<string, string | number>): string {
  let message = zhMessages[descriptor.id] ?? descriptor.id;
  for (const [key, value] of Object.entries(values ?? {})) {
    message = message.replaceAll(`{${key}}`, String(value));
  }
  return message;
}

const fullRound = {
  eventKey: "event-1",
  requestId: "request-1",
  requestIndex: 1,
  recordedAt: 10_000,
  usage: { outputTokens: 120 },
  hitRate: 0.423,
  timeToFirstContentMs: 1180,
  generationDurationMs: 3000,
  tokensPerSecond: 68.4,
};

describe("session metrics strip", () => {
  it("formats speed, TTFT and per-request cache hit values", () => {
    expect(formatSessionMetricSpeed(68.4, "en-US")).toBe("68.4");
    expect(formatSessionMetricTtft(1180, "en-US")).toBe("1.18s");
    expect(formatSessionMetricCacheHitRate(0.423, "en-US")).toBe("42.3%");
    expect(formatSessionMetricCacheHitRate(0.779, "en-US")).toBe("77.9%");
    expect(formatSessionMetricCacheHitRate(0, "en-US")).toBe("0%");
  });

  it("uses the latest main-turn request and compact Chinese hover copy", () => {
    const items = latestSessionMetricItems({
      rounds: [
        {
          ...fullRound,
          requestIndex: 1,
          tokensPerSecond: 10,
          timeToFirstContentMs: 900,
          hitRate: 0.1,
        },
        fullRound,
      ],
      locale: "zh-CN",
      formatMessage: formatZh,
    });
    expect(items.map((item) => item.key)).toEqual(["speed", "ttft", "cache"]);
    expect(items.map((item) => item.tooltip)).toEqual([
      "输出速度：68.4 tok/s",
      "首字延迟（TTFT）：1.18s",
      "本次缓存命中率：42.3%",
    ]);
  });

  it("hides the strip when no request metrics exist", () => {
    expect(
      buildSessionMetricItems({ round: undefined, locale: "en-US", formatMessage: formatZh }),
    ).toEqual([]);
    expect(
      buildSessionMetricItems({
        round: { ...fullRound, tokensPerSecond: null, timeToFirstContentMs: null, hitRate: null },
        locale: "en-US",
        formatMessage: formatZh,
      }),
    ).toEqual([]);
    expect(renderToStaticMarkup(<SessionMetricsStripView items={[]} />)).toBe("");
  });

  it("renders borderless flat metrics with subtle dividers and three-tier compression", () => {
    const items = buildSessionMetricItems({
      round: fullRound,
      locale: "zh-CN",
      formatMessage: formatZh,
    });
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <SessionMetricsStripView items={items} />
      </TooltipProvider>,
    );
    expect(html).toContain("输出速度：68.4 tok/s");
    expect(html).toContain("首字延迟（TTFT）：1.18s");
    expect(html).toContain("本次缓存命中率：42.3%");
    expect(html).toContain("68.4");
    expect(html).toContain(" tok/s");
    expect(html).toContain("t/s");
    expect(html).toContain("h-7");
    expect(html).toContain("shrink-0");
    expect(html).toContain("gap-0.5");
    expect(html).toContain("px-0.5");
    expect(html).toContain("text-[12px]");
    expect(html).toContain("text-foreground-subtle");
    expect(html).toContain("@max-2xl/composer:gap-0.5");
    expect(html).toContain("@max-2xl/composer:gap-[3px]");
    expect(html).toContain("@max-2xl/composer:px-[5px]");
    expect(html).toContain("@max-xl/composer:gap-0.5");
    expect(html).toContain("@max-xl/composer:size-7");
    expect(html).toContain("@max-xl/composer:px-0");
    expect(html).toContain("@max-xl/composer:hidden");
    expect(html).toContain("justify-center");
    expect(html).toContain("rounded-lg");
    expect(html).toContain("px-[7px]");
    expect(html).toContain("transition-colors");
    expect(html).toContain("outline-none");
    expect(html).toContain("hover:bg-hover");
    expect(html).toContain("focus-visible:bg-hover");
    expect(html).not.toContain("bg-surface");
    expect(html).not.toContain("rounded-[7px]");
    expect(html).not.toContain("border border-border");
    expect(
      html.match(/mx-px h-\[11px\] w-px shrink-0 bg-border @max-xl\/composer:hidden/g),
    ).toHaveLength(2);
    expect(html).toContain("text-foreground-subtle/80");
    expect(html).toContain("group/metric");
    expect(html).toContain("group-hover/metric:text-foreground/80");
    expect(html).toContain("group-focus-visible/metric:text-foreground/80");
    expect(html).toContain("dark:group-hover/metric:text-foreground/75");
    expect(html).toContain("dark:group-focus-visible/metric:text-foreground/75");
    expect(html).toContain("group-hover/metric:text-foreground/88");
    expect(html).toContain("group-focus-visible/metric:text-foreground/88");
    expect(html).toContain("dark:group-hover/metric:text-foreground/80");
    expect(html).toContain("dark:group-focus-visible/metric:text-foreground/80");
    expect(html).not.toContain("text-foreground-subtlest");
    expect(html).not.toMatch(/group-hover\/metric:text-foreground(?![/\w-])/);
    expect(html).not.toMatch(/group-focus-visible\/metric:text-foreground(?![/\w-])/);
    expect(html).toContain("tabular-nums");
    expect(html).toContain('data-session-metric="speed"');
    expect(html).toContain('data-session-metric="ttft"');
    expect(html).toContain('data-session-metric="cache"');
    expect(html).not.toContain("输出速度：<");
  });
});
