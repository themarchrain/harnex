// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  CONVERSATION_WIDTH_STORAGE_KEY,
  DEFAULT_CONVERSATION_WIDTH_PREFERENCE,
  applyConversationWidthPreference,
  formatConversationContentWidth,
  isDefaultConversationWidthPreference,
  loadConversationWidthPreference,
  normalizeConversationWidthPreference,
  writeConversationWidthPreference,
} from "@/lib/conversationWidth.js";
import { getConversationContentWidthClassName } from "@/v4/conversationLayout.js";

afterEach(() => {
  window.localStorage.clear();
  document.documentElement.removeAttribute("style");
});

describe("conversation width preferences", () => {
  it("keeps the default 100% / 480px–840px bounds and emits the unified clamp formula", () => {
    expect(DEFAULT_CONVERSATION_WIDTH_PREFERENCE).toEqual({
      widthPct: 100,
      minWidthPx: 480,
      maxWidthPx: 840,
    });
    expect(formatConversationContentWidth(DEFAULT_CONVERSATION_WIDTH_PREFERENCE)).toBe(
      "min(100%, clamp(480px, 100%, 840px))",
    );
    expect(isDefaultConversationWidthPreference(DEFAULT_CONVERSATION_WIDTH_PREFERENCE)).toBe(true);
  });

  it("clamps every field and raises max when min exceeds max", () => {
    expect(
      normalizeConversationWidthPreference({ widthPct: 130, minWidthPx: 200, maxWidthPx: 400 }),
    ).toEqual({ widthPct: 100, minWidthPx: 320, maxWidthPx: 520 });
    expect(
      normalizeConversationWidthPreference({ widthPct: 20, minWidthPx: 1500, maxWidthPx: 900 }),
    ).toEqual({ widthPct: 50, minWidthPx: 1200, maxWidthPx: 1200 });
    expect(
      normalizeConversationWidthPreference({ widthPct: 70, minWidthPx: 640, maxWidthPx: 1080 }),
    ).toEqual({ widthPct: 70, minWidthPx: 640, maxWidthPx: 1080 });
    expect(
      isDefaultConversationWidthPreference({ widthPct: 70, minWidthPx: 480, maxWidthPx: 840 }),
    ).toBe(false);
  });

  it("persists and applies all four CSS variables", () => {
    const preference = { widthPct: 70, minWidthPx: 560, maxWidthPx: 1080 };
    writeConversationWidthPreference(preference);
    expect(window.localStorage.getItem(CONVERSATION_WIDTH_STORAGE_KEY)).toBe(
      JSON.stringify(preference),
    );
    expect(loadConversationWidthPreference()).toEqual(preference);
    applyConversationWidthPreference(preference);
    const style = document.documentElement.style;
    expect(style.getPropertyValue("--harnex-chat-width-pct")).toBe("70%");
    expect(style.getPropertyValue("--harnex-chat-min-width")).toBe("560px");
    expect(style.getPropertyValue("--harnex-chat-max-width")).toBe("1080px");
    expect(style.getPropertyValue("--harnex-chat-content-width")).toBe(
      "min(100%, clamp(560px, 70%, 1080px))",
    );
  });

  it("falls back to defaults for malformed storage and uses the unified layout class", () => {
    window.localStorage.setItem(CONVERSATION_WIDTH_STORAGE_KEY, "{not-json");
    expect(loadConversationWidthPreference()).toEqual(DEFAULT_CONVERSATION_WIDTH_PREFERENCE);
    expect(getConversationContentWidthClassName({ centeredEmptyLayout: true })).toBe(
      "harnex-conversation-width",
    );
    expect(getConversationContentWidthClassName({ centeredEmptyLayout: false })).toBe(
      "harnex-conversation-width",
    );
  });
});
