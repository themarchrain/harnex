import { describe, expect, it } from "vitest";
import {
  buildContextUsageSessionRows,
  formatContextCacheHitRateLabel,
} from "@/chat-input-toolbar/contextUsage.js";

describe("context usage popover session rows", () => {
  it("shows any valid cache hit rate including values below the old threshold", () => {
    expect(formatContextCacheHitRateLabel(0, "en-US")).toBe("0%");
    expect(formatContextCacheHitRateLabel(0.3, "en-US")).toBe("30%");
    expect(formatContextCacheHitRateLabel(0.779, "en-US")).toBe("77.9%");
    expect(formatContextCacheHitRateLabel(0.423, "en-US")).toBe("42.3%");
    expect(formatContextCacheHitRateLabel(null, "en-US")).toBeNull();
  });

  it("orders session totals and cache hits directly above the average cache hit rate", () => {
    const rows = buildContextUsageSessionRows({
      locale: "en-US",
      sessionTotals: { totalTokens: 148_600, cacheHitTokens: 62_900 },
      cacheHitRate: 0.423,
    });
    expect(rows.map((row) => row.kind)).toEqual([
      "sessionTotalTokens",
      "sessionCacheHitTokens",
      "cacheHitRate",
    ]);
    expect(rows.map((row) => row.labelId)).toEqual([
      "chat.contextUsage.sessionTotalTokens",
      "chat.contextUsage.sessionCacheHitTokens",
      "chat.contextUsage.cacheHitRate",
    ]);
    expect(rows.map((row) => row.value)).toEqual(["148.6K", "62.9K", "42.3%"]);
    expect(rows.every((row) => !row.value.toLowerCase().includes("token"))).toBe(true);
  });

  it("keeps zero cache hit rate visible and omits rows without session totals", () => {
    const rows = buildContextUsageSessionRows({
      locale: "en-US",
      sessionTotals: null,
      cacheHitRate: 0,
    });
    expect(rows).toEqual([
      {
        kind: "cacheHitRate",
        labelId: "chat.contextUsage.cacheHitRate",
        value: "0%",
      },
    ]);
  });
});
