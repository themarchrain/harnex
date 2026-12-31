// @vitest-environment jsdom
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSettingService } from "@zcode/services/node";
import { appSettingsPatchSchema, appSettingsSchema, type IPlatformService } from "@zcode/shared";
import { TID_V4_TIMELINE, TID_V4_TIMELINE_BOTTOM } from "@zcode/shared/test-ids";
import type { ConversationRow, QueueItem } from "@zcode/shared/zcode-protocol-v4";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import enUS from "@/i18n/locales/en-US.js";
import zhCN from "@/i18n/locales/zh-CN.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "@/lib/codePreviewSettings.js";
import {
  clearChatSessionScrollMemoryForTest,
  readChatSessionScrollMemoryState,
} from "@/lib/chatSessionScrollMemory.js";
import { SETTINGS_SEARCH_ITEMS } from "@/settings-search/settingsSearchIndex.js";
import { AgentBehaviorSectionContent } from "@/settingsPageHelpers.js";
import {
  ConversationTimeline,
  type GuideBubbleRevealHandle,
  type SubmittedTurnTopAnchorHandle,
} from "@/v4/ConversationTimeline.js";
import {
  shouldArmTopAnchorForSubmissionKind,
  shouldCancelTopAnchorAfterCommandAck,
  shouldCancelTopAnchorForEditResult,
} from "@/v4/timelineResponseSpacer.js";
import type { ConversationRowRenderContext } from "@/v4/conversationRowContext.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/v4/ConversationTurnGroup.js", () => ({
  ConversationTurnGroup: ({
    unit,
  }: {
    unit: { key: string; turnId: string; visibleUserInputs: readonly { text: string }[] };
  }) => (
    <div data-mock-turn-group={unit.turnId}>
      <span>{unit.visibleUserInputs[0]?.text ?? unit.key}</span>
      <button type="button" data-mock-turn-control="true">
        切换
      </button>
    </div>
  ),
}));

vi.mock("@/v4/ConversationPendingGuideList.js", () => ({
  ConversationPendingGuideList: ({ items }: { items: readonly QueueItem[] }) =>
    items.length === 0 ? null : (
      <div data-v4-pending-guide-list="true">
        {items.map((item) => (
          <div
            key={item.queueItemId}
            data-row-id={-(item.order.admissionSeq + 1)}
            data-mock-guide-item={item.queueItemId}
          >
            {item.text}
          </div>
        ))}
      </div>
    ),
}));

vi.mock("@/v4/ConversationTurnNavigator.js", () => ({
  ConversationTurnNavigator: () => null,
}));

vi.mock("@/v4/ConversationSelectionTooltip.js", () => ({
  ConversationSelectionTooltip: () => null,
}));

type ObserverRecord = {
  callback: ResizeObserverCallback;
  targets: Set<Element>;
};

const activeObservers = new Set<ObserverRecord>();
const originalResizeObserver = globalThis.ResizeObserver;
const originalRequestAnimationFrame = window.requestAnimationFrame;
const originalCancelAnimationFrame = window.cancelAnimationFrame;
const originalMatchMedia = window.matchMedia;

let nextRafId = 1;
const pendingRafCallbacks = new Map<number, FrameRequestCallback>();

class MockResizeObserver {
  private readonly record: ObserverRecord;

  constructor(callback: ResizeObserverCallback) {
    this.record = { callback, targets: new Set() };
    activeObservers.add(this.record);
  }

  observe(target: Element) {
    this.record.targets.add(target);
  }

  unobserve(target: Element) {
    this.record.targets.delete(target);
  }

  disconnect() {
    this.record.targets.clear();
    activeObservers.delete(this.record);
  }
}

function triggerResize(target: Element, blockSize: number, inlineSize = 800) {
  for (const record of activeObservers) {
    if (!record.targets.has(target)) continue;
    const entry = {
      target,
      contentRect: {
        width: inlineSize,
        height: blockSize,
        top: 0,
        left: 0,
        right: inlineSize,
        bottom: blockSize,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      },
      borderBoxSize: [{ inlineSize, blockSize }],
      contentBoxSize: [{ inlineSize, blockSize }],
      devicePixelContentBoxSize: [{ inlineSize, blockSize }],
    } as unknown as ResizeObserverEntry;
    record.callback([entry], {} as ResizeObserver);
  }
}

function flushAnimationFrames(timestamp: number = performance.now()) {
  const callbacks = [...pendingRafCallbacks.values()];
  pendingRafCallbacks.clear();
  for (const callback of callbacks) {
    callback(timestamp);
  }
}

function mockReducedMotion(matches: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

function makePendingGuide(
  queueItemId: string,
  sourceCommandId: string,
  admissionSeq: number,
  text: string,
): QueueItem {
  return {
    queueItemId,
    sourceCommandId,
    text,
    admittedAt: 1_700_000_010_000 + admissionSeq * 100,
    order: { admissionSeq, manualSortKey: admissionSeq },
    delivery: { requested: "guide", admitted: "guide" },
  } as unknown as QueueItem;
}

function makeTurnRows(
  turnIndex: number,
  startRowId: number,
  text: string,
  options: { completed?: boolean } = {},
): ConversationRow[] {
  const turnId = `turn-${turnIndex}`;
  const createdAt = 1_700_000_000_000 + turnIndex * 1_000;
  const base = { turnId, createdAt, createdAtSeq: turnIndex };
  return [
    {
      ...base,
      rowId: startRowId,
      kind: "turnHeader",
      origin: "userInput",
      state: options.completed ? "completedSuccess" : "running",
      startedAt: createdAt,
      ...(options.completed ? { endedAt: createdAt + 500 } : {}),
    } as ConversationRow,
    {
      ...base,
      rowId: startRowId + 1,
      kind: "userInput",
      origin: "realUser",
      entityId: `user-${turnIndex}`,
      text,
      actions: {},
    } as ConversationRow,
    {
      ...base,
      rowId: startRowId + 2,
      kind: "assistantText",
      entityId: `assistant-${turnIndex}`,
      state: options.completed ? "complete" : "streaming",
      text: `回复 ${turnIndex}`,
    } as ConversationRow,
  ];
}

function makeUserOnlyTurnRows(
  turnIndex: number,
  startRowId: number,
  text: string,
): ConversationRow[] {
  const turnId = `turn-${turnIndex}`;
  const createdAt = 1_700_000_000_000 + turnIndex * 1_000;
  const base = { turnId, createdAt, createdAtSeq: turnIndex };
  return [
    {
      ...base,
      rowId: startRowId,
      kind: "turnHeader",
      origin: "userInput",
      state: "running",
      startedAt: createdAt,
    } as ConversationRow,
    {
      ...base,
      rowId: startRowId + 1,
      kind: "userInput",
      origin: "realUser",
      entityId: `user-${turnIndex}`,
      text,
      actions: {},
    } as ConversationRow,
  ];
}

const ROW_CONTEXT: ConversationRowRenderContext = {
  workspacePath: "/tmp/harnex-test-workspace",
  theme: "light",
  codePreviewSettings: DEFAULT_CODE_PREVIEW_SETTINGS,
};

interface LayoutState {
  viewportHeight: number;
  dockHeight: number;
  historyHeight: number;
  liveTailHeight: number;
  pendingGuideTop?: number;
  pendingGuideHeight?: number;
  pendingGuidesTotalHeight?: number;
  headerHeight: number;
  scrollTop: number;
}

const originalGetBoundingClientRect = Element.prototype.getBoundingClientRect;

function installLayoutMetrics(
  scrollEl: HTMLElement,
  getSpacerEl: () => HTMLElement | null,
  state: LayoutState,
) {
  const readSpacerHeight = () => {
    const spacer = getSpacerEl();
    if (!spacer) return 0;
    return Number.parseFloat(spacer.style.height || "0") || 0;
  };
  const computeScrollHeight = () =>
    state.headerHeight +
    state.historyHeight +
    state.liveTailHeight +
    (state.pendingGuidesTotalHeight ?? 0) +
    readSpacerHeight() +
    state.dockHeight;
  const clampScrollTop = (raw: number) => {
    const maxTop = Math.max(0, computeScrollHeight() - state.viewportHeight);
    return Math.max(0, Math.min(raw, maxTop));
  };

  Object.defineProperty(scrollEl, "clientHeight", {
    configurable: true,
    get: () => state.viewportHeight,
  });
  Object.defineProperty(scrollEl, "clientWidth", {
    configurable: true,
    get: () => 800,
  });
  Object.defineProperty(scrollEl, "scrollHeight", {
    configurable: true,
    get: computeScrollHeight,
  });
  Object.defineProperty(scrollEl, "scrollTop", {
    configurable: true,
    get: () => state.scrollTop,
    set: (value: number) => {
      state.scrollTop = clampScrollTop(value);
    },
  });
  scrollEl.scrollTo = ((arg: ScrollToOptions | number, y?: number) => {
    const nextTop = typeof arg === "number" ? (y ?? arg) : (arg.top ?? state.scrollTop);
    state.scrollTop = clampScrollTop(nextTop);
  }) as typeof scrollEl.scrollTo;

  Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
    if (this === scrollEl || this.getAttribute("data-v4-timeline-scroll") === "true") {
      return {
        top: 0,
        left: 0,
        right: 800,
        bottom: state.viewportHeight,
        width: 800,
        height: state.viewportHeight,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect;
    }
    if (this.getAttribute("data-v4-live-tail") === "true") {
      const top = state.headerHeight + state.historyHeight - state.scrollTop;
      return {
        top,
        left: 0,
        right: 800,
        bottom: top + state.liveTailHeight,
        width: 800,
        height: state.liveTailHeight,
        x: 0,
        y: top,
        toJSON: () => ({}),
      } as DOMRect;
    }
    if (this.hasAttribute("data-mock-guide-item")) {
      const guideHeight = state.pendingGuideHeight ?? 60;
      const guideTop =
        (state.pendingGuideTop ?? state.headerHeight + state.historyHeight + state.liveTailHeight) -
        state.scrollTop;
      return {
        top: guideTop,
        left: 0,
        right: 800,
        bottom: guideTop + guideHeight,
        width: 800,
        height: guideHeight,
        x: 0,
        y: guideTop,
        toJSON: () => ({}),
      } as DOMRect;
    }
    if (this.getAttribute("data-v4-composer-dock") === "true") {
      return {
        top: state.viewportHeight - state.dockHeight,
        left: 0,
        right: 800,
        bottom: state.viewportHeight,
        width: 800,
        height: state.dockHeight,
        x: 0,
        y: state.viewportHeight - state.dockHeight,
        toJSON: () => ({}),
      } as DOMRect;
    }
    return originalGetBoundingClientRect.call(this);
  };

  return { readSpacerHeight, computeScrollHeight };
}

let mounted: { container: HTMLDivElement; root: Root } | null = null;

async function renderTimeline(props: React.ComponentProps<typeof ConversationTimeline>) {
  if (!mounted) {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mounted = { container, root };
  }
  await act(async () => {
    mounted!.root.render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <ConversationTimeline {...props} />
      </ZCodeIntlProvider>,
    );
    await Promise.resolve();
  });
}

function getSpacerHeightPx(): number {
  const spacer = document.querySelector('[data-v4-response-spacer="true"]') as HTMLElement | null;
  if (!spacer) return -1;
  return Number.parseFloat(spacer.style.height || "0") || 0;
}

describe("scrollSentMessageToTopEnabled settings contract and UI", () => {
  const originalSettingsHome = process.env.HARNEX_DESKTOP_SETTINGS_HOME_DIR;
  let tempHomeDir: string | null = null;

  afterEach(() => {
    if (originalSettingsHome === undefined) {
      delete process.env.HARNEX_DESKTOP_SETTINGS_HOME_DIR;
    } else {
      process.env.HARNEX_DESKTOP_SETTINGS_HOME_DIR = originalSettingsHome;
    }
    if (tempHomeDir) {
      rmSync(tempHomeDir, { recursive: true, force: true });
      tempHomeDir = null;
    }
  });

  it("defaults to true and preserves explicit false across schema and service reload", async () => {
    expect(appSettingsSchema.parse({}).scrollSentMessageToTopEnabled).toBe(true);
    expect(appSettingsPatchSchema.parse({ scrollSentMessageToTopEnabled: false })).toEqual({
      scrollSentMessageToTopEnabled: false,
    });
    expect(
      appSettingsSchema.parse({ scrollSentMessageToTopEnabled: false })
        .scrollSentMessageToTopEnabled,
    ).toBe(false);

    tempHomeDir = mkdtempSync(join(tmpdir(), "harnex-scroll-top-setting-"));
    process.env.HARNEX_DESKTOP_SETTINGS_HOME_DIR = tempHomeDir;

    const writer = createSettingService();
    expect((await writer.get()).scrollSentMessageToTopEnabled).toBe(true);

    await writer.update({ scrollSentMessageToTopEnabled: false });

    const reloaded = createSettingService();
    expect((await reloaded.get()).scrollSentMessageToTopEnabled).toBe(false);

    await reloaded.update({ scrollSentMessageToTopEnabled: true });
    expect((await createSettingService().get()).scrollSentMessageToTopEnabled).toBe(true);
  });

  it("registers search entry and exact zh-CN / en-US copy in AgentBehaviorSectionContent", () => {
    expect(
      SETTINGS_SEARCH_ITEMS.some(
        (item) => item.id === "settings.scrollSentMessageToTop" && item.section === "agentBehavior",
      ),
    ).toBe(true);
    expect(zhCN["settings.scrollSentMessageToTop"]).toBe("发送后置顶消息并预留回复空间");
    expect(zhCN["settings.scrollSentMessageToTopDescription"]).toBe(
      "发出新消息后自动将其滚至对话区上方并预留 AI 回复空间；流式回复期间视口保持稳定。",
    );
    expect(enUS["settings.scrollSentMessageToTop"]).toBe(
      "Pin sent messages to top with reply space",
    );
    expect(enUS["settings.scrollSentMessageToTopDescription"]).toBe(
      "Scroll newly sent messages near the top of the conversation to reserve space for AI replies without shifting the viewport while streaming.",
    );

    const html = renderToStaticMarkup(
      <PlatformProvider platform={{} as IPlatformService}>
        <ZCodeIntlProvider initialLocale="zh-CN">
          <AgentBehaviorSectionContent
            onToolSearchModeChange={async () => {}}
            nativeSearchEnhancementsEnabled
            messageStreamShowReasoning
            messageStreamShowTodos={false}
            scrollSentMessageToTopEnabled={false}
            zcodeInteractionBehavior="queue"
            onNativeSearchEnhancementsEnabledChange={async () => {}}
            onMessageStreamShowReasoningChange={async () => {}}
            onMessageStreamShowTodosChange={async () => {}}
            onZCodeInteractionBehaviorChange={async () => {}}
          />
        </ZCodeIntlProvider>
      </PlatformProvider>,
    );
    expect(html).toContain('data-settings-search-id="settings.scrollSentMessageToTop"');
    expect(html).toContain("发送后置顶消息并预留回复空间");
    expect(html).toContain('aria-checked="false"');
  });
});

describe("ConversationTimeline response spacer integration", () => {
  beforeEach(() => {
    clearChatSessionScrollMemoryForTest();
    activeObservers.clear();
    pendingRafCallbacks.clear();
    nextRafId = 1;
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
    window.requestAnimationFrame = (callback: FrameRequestCallback) => {
      const id = nextRafId++;
      pendingRafCallbacks.set(id, callback);
      return id;
    };
    window.cancelAnimationFrame = (id: number) => {
      pendingRafCallbacks.delete(id);
    };
  });

  afterEach(async () => {
    if (mounted) {
      await act(async () => {
        mounted!.root.unmount();
      });
      mounted.container.remove();
      mounted = null;
    }
    globalThis.ResizeObserver = originalResizeObserver;
    window.requestAnimationFrame = originalRequestAnimationFrame;
    window.cancelAnimationFrame = originalCancelAnimationFrame;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: originalMatchMedia,
    });
    Element.prototype.getBoundingClientRect = originalGetBoundingClientRect;
    clearChatSessionScrollMemoryForTest();
  });

  it("keeps spacer at zero when opening an existing history session or when setting is disabled", async () => {
    const initialRows = [...makeTurnRows(1, 1, "历史问题 1"), ...makeTurnRows(2, 4, "历史问题 2")];
    const topAnchorRef = { current: null as SubmittedTurnTopAnchorHandle | null };
    const bottomRef = { current: null as (() => void) | null };

    await renderTimeline({
      rows: initialRows,
      totalCount: initialRows.length,
      sessionKey: "session-existing",
      scrollMemoryKey: "ws::session:session-existing",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      scrollToBottomActionRef: bottomRef,
      bottomDock: <div data-mock-composer="true" />,
    });

    expect(getSpacerHeightPx()).toBe(0);

    await renderTimeline({
      rows: initialRows,
      totalCount: initialRows.length,
      sessionKey: "session-existing",
      scrollMemoryKey: "ws::session:session-existing",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: false,
      submittedTurnTopAnchorRef: topAnchorRef,
      scrollToBottomActionRef: bottomRef,
      bottomDock: <div data-mock-composer="true" />,
    });

    expect(topAnchorRef.current?.arm({ isDraft: false })).toBe(0);

    const nextRows = [...initialRows, ...makeTurnRows(3, 7, "关闭态新消息")];
    await renderTimeline({
      rows: nextRows,
      totalCount: nextRows.length,
      sessionKey: "session-existing",
      scrollMemoryKey: "ws::session:session-existing",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: false,
      submittedTurnTopAnchorRef: topAnchorRef,
      scrollToBottomActionRef: bottomRef,
      bottomDock: <div data-mock-composer="true" />,
    });

    expect(getSpacerHeightPx()).toBe(0);
  });

  it("anchors a newly sent turn to top, resumes stick-to-bottom on overflow, and re-anchors after shrinking", async () => {
    const turn1 = makeTurnRows(1, 1, "上一轮问题");
    const turn2 = makeTurnRows(2, 4, "新发送的消息");
    const topAnchorRef = { current: null as SubmittedTurnTopAnchorHandle | null };
    const bottomRef = { current: null as (() => void) | null };
    const state: LayoutState = {
      viewportHeight: 600,
      dockHeight: 100,
      historyHeight: 900,
      liveTailHeight: 80,
      headerHeight: 0,
      scrollTop: 0,
    };

    await renderTimeline({
      rows: turn1,
      totalCount: turn1.length,
      sessionKey: "session-a",
      scrollMemoryKey: "ws::session:session-a",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      scrollToBottomActionRef: bottomRef,
      bottomDock: <div data-mock-composer="true" />,
    });

    const scrollEl = document.querySelector(`[data-testid="${TID_V4_TIMELINE}"]`) as HTMLElement;
    installLayoutMetrics(
      scrollEl,
      () => document.querySelector('[data-v4-response-spacer="true"]') as HTMLElement | null,
      state,
    );

    const token = topAnchorRef.current?.arm({ isDraft: false }) ?? 0;
    expect(token).toBeGreaterThan(0);

    await renderTimeline({
      rows: [...turn1, ...turn2],
      totalCount: turn1.length + turn2.length,
      sessionKey: "session-a",
      scrollMemoryKey: "ws::session:session-a",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      scrollToBottomActionRef: bottomRef,
      bottomDock: <div data-mock-composer="true" />,
    });

    // usableViewportHeight = 600 - 100 = 500; liveUnitHeight = 80; topInset = 20 -> spacer = 400
    expect(getSpacerHeightPx()).toBe(400);
    // liveTail starts at historyHeight=900; scrollTop aligns its top to 20px below viewport top.
    expect(state.scrollTop).toBe(880);
    expect(scrollEl.getAttribute("data-following")).toBe("true");
    expect(document.querySelector(`[data-testid="${TID_V4_TIMELINE_BOTTOM}"]`)).toBeNull();

    const liveTailEl = document.querySelector('[data-v4-live-tail="true"]') as HTMLElement;
    const anchoredScrollTop = state.scrollTop;

    // Stream step 1: +150px -> spacer shrinks 400 -> 250, scrollTop stays fixed.
    state.liveTailHeight = 230;
    await act(async () => {
      triggerResize(liveTailEl, 230);
    });
    expect(getSpacerHeightPx()).toBe(250);
    expect(state.scrollTop).toBe(anchoredScrollTop);

    // Stream step 2: +200px -> spacer shrinks 250 -> 50, scrollTop stays fixed.
    state.liveTailHeight = 430;
    await act(async () => {
      triggerResize(liveTailEl, 430);
    });
    expect(getSpacerHeightPx()).toBe(50);
    expect(state.scrollTop).toBe(anchoredScrollTop);

    // Stream step 3: +120px exceeds usable height minus top inset -> spacer clears to 0
    // and following resumes stick-to-bottom instead of locking the viewport at the top.
    state.liveTailHeight = 550;
    await act(async () => {
      triggerResize(liveTailEl, 550);
    });
    expect(getSpacerHeightPx()).toBe(0);
    // max scrollTop = (900 + 550 + 0 + 100) - 600 = 950.
    expect(state.scrollTop).toBe(950);

    // Subsequent streaming continues sticking to bottom while pinned record stays alive.
    state.liveTailHeight = 700;
    await act(async () => {
      triggerResize(liveTailEl, 700);
    });
    // max scrollTop = (900 + 700 + 0 + 100) - 600 = 1100.
    expect(state.scrollTop).toBe(1100);

    // When tool collapse or permission dismissal shrinks total height back under one screen,
    // spacer automatically restores and re-anchors the turn at the 20px top inset.
    state.liveTailHeight = 140;
    state.scrollTop = 540;
    await act(async () => {
      scrollEl.dispatchEvent(new Event("scroll", { bubbles: true }));
      triggerResize(liveTailEl, 140);
    });
    expect(getSpacerHeightPx()).toBe(340);
    expect(state.scrollTop).toBe(880);
  });

  it("recycles spacer on manual upscroll out of viewport, back-to-bottom click, resize, switch, and toggle off without polluting scroll memory", async () => {
    const turn1 = makeTurnRows(1, 1, "历史");
    const turn2 = makeTurnRows(2, 4, "置顶消息");
    const topAnchorRef = { current: null as SubmittedTurnTopAnchorHandle | null };
    const bottomRef = { current: null as (() => void) | null };
    const state: LayoutState = {
      viewportHeight: 600,
      dockHeight: 100,
      historyHeight: 1200,
      liveTailHeight: 80,
      headerHeight: 0,
      scrollTop: 0,
    };

    const mountWithSpacer = async () => {
      await renderTimeline({
        rows: turn1,
        totalCount: turn1.length,
        sessionKey: "session-b",
        scrollMemoryKey: "ws::session:session-b",
        rowContext: ROW_CONTEXT,
        scrollSentMessageToTopEnabled: true,
        submittedTurnTopAnchorRef: topAnchorRef,
        scrollToBottomActionRef: bottomRef,
        bottomDock: <div data-mock-composer="true" />,
      });
      const scrollEl = document.querySelector(`[data-testid="${TID_V4_TIMELINE}"]`) as HTMLElement;
      installLayoutMetrics(
        scrollEl,
        () => document.querySelector('[data-v4-response-spacer="true"]') as HTMLElement | null,
        state,
      );
      topAnchorRef.current?.arm({ isDraft: false });
      await renderTimeline({
        rows: [...turn1, ...turn2],
        totalCount: turn1.length + turn2.length,
        sessionKey: "session-b",
        scrollMemoryKey: "ws::session:session-b",
        rowContext: ROW_CONTEXT,
        scrollSentMessageToTopEnabled: true,
        submittedTurnTopAnchorRef: topAnchorRef,
        scrollToBottomActionRef: bottomRef,
        bottomDock: <div data-mock-composer="true" />,
      });
      expect(getSpacerHeightPx()).toBe(400);
      return { scrollEl };
    };

    // 1. Viewport shrink reconciles spacer down.
    const { scrollEl } = await mountWithSpacer();
    state.viewportHeight = 420;
    await act(async () => {
      triggerResize(scrollEl, 420);
    });
    // usable = 420 - 100 = 320; liveTail = 80; topInset = 20 -> spacer = 220.
    expect(getSpacerHeightPx()).toBe(220);

    // 2. Manual upscroll detaches following and recycles spacer once live tail leaves viewport below.
    await act(async () => {
      scrollEl.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true }));
    });
    expect(scrollEl.getAttribute("data-following")).toBe("false");
    expect(document.querySelector(`[data-testid="${TID_V4_TIMELINE_BOTTOM}"]`)).not.toBeNull();
    state.scrollTop = 200;
    await act(async () => {
      scrollEl.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    expect(getSpacerHeightPx()).toBe(0);
    expect(state.scrollTop).toBe(200);

    // 3. Re-anchor a new turn, then click back-to-bottom button -> clears non-zero spacer and restores following.
    state.viewportHeight = 600;
    const turn3 = makeTurnRows(3, 7, "再发一条消息");
    topAnchorRef.current?.arm({ isDraft: false });
    await renderTimeline({
      rows: [...turn1, ...turn2, ...turn3],
      totalCount: turn1.length + turn2.length + turn3.length,
      sessionKey: "session-b",
      scrollMemoryKey: "ws::session:session-b",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      scrollToBottomActionRef: bottomRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    expect(getSpacerHeightPx()).toBe(400);
    await act(async () => {
      scrollEl.dispatchEvent(new WheelEvent("wheel", { deltaY: -40, bubbles: true }));
    });
    const backBtn = document.querySelector(
      `[data-testid="${TID_V4_TIMELINE_BOTTOM}"]`,
    ) as HTMLButtonElement | null;
    expect(backBtn).not.toBeNull();
    await act(async () => {
      backBtn!.click();
    });
    expect(getSpacerHeightPx()).toBe(0);
    expect(scrollEl.getAttribute("data-following")).toBe("true");

    // 4. Re-anchor via draft promotion and verify switch clears spacer without polluting scroll memory.
    await renderTimeline({
      rows: [],
      totalCount: 0,
      sessionKey: "draft",
      scrollMemoryKey: null,
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      scrollToBottomActionRef: bottomRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    const draftToken = topAnchorRef.current?.arm({ isDraft: true }) ?? 0;
    topAnchorRef.current?.expectDraftPromotion(draftToken, "session-promoted");
    state.historyHeight = 0;
    state.liveTailHeight = 80;
    await renderTimeline({
      rows: makeTurnRows(1, 1, "草稿首条消息"),
      totalCount: 3,
      sessionKey: "session-promoted",
      scrollMemoryKey: "ws::session:session-promoted",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      scrollToBottomActionRef: bottomRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    await act(async () => {
      flushAnimationFrames();
    });
    expect(getSpacerHeightPx()).toBe(400);

    // Switching to another existing session clears spacer and saves unpolluted scroll memory.
    await renderTimeline({
      rows: turn1,
      totalCount: turn1.length,
      sessionKey: "session-c",
      scrollMemoryKey: "ws::session:session-c",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      scrollToBottomActionRef: bottomRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    expect(getSpacerHeightPx()).toBe(0);
    const savedMemory = readChatSessionScrollMemoryState("ws::session:session-promoted");
    expect(savedMemory?.wasPinnedToBottom).toBe(true);
    expect(savedMemory?.scrollHeight).toBe(180);

    // Switching back to the running session restores following at bottom without recreating spacer.
    state.historyHeight = 900;
    state.liveTailHeight = 120;
    await renderTimeline({
      rows: makeTurnRows(1, 1, "草稿首条消息"),
      totalCount: 3,
      sessionKey: "session-promoted",
      scrollMemoryKey: "ws::session:session-promoted",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      scrollToBottomActionRef: bottomRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    expect(getSpacerHeightPx()).toBe(0);
    // max scrollTop = (900 + 120 + 0 + 100) - 600 = 520.
    expect(state.scrollTop).toBe(520);

    // 5. Turning setting off immediately clears an active spacer.
    state.historyHeight = 1200;
    state.liveTailHeight = 80;
    await renderTimeline({
      rows: turn1,
      totalCount: turn1.length,
      sessionKey: "session-c",
      scrollMemoryKey: "ws::session:session-c",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      scrollToBottomActionRef: bottomRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    topAnchorRef.current?.arm({ isDraft: false });
    await renderTimeline({
      rows: [...turn1, ...turn2],
      totalCount: turn1.length + turn2.length,
      sessionKey: "session-c",
      scrollMemoryKey: "ws::session:session-c",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      scrollToBottomActionRef: bottomRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    expect(getSpacerHeightPx()).toBe(400);

    await renderTimeline({
      rows: [...turn1, ...turn2],
      totalCount: turn1.length + turn2.length,
      sessionKey: "session-c",
      scrollMemoryKey: "ws::session:session-c",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: false,
      submittedTurnTopAnchorRef: topAnchorRef,
      scrollToBottomActionRef: bottomRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    expect(getSpacerHeightPx()).toBe(0);
  });

  it("clamps spacer to zero for a tall user message", async () => {
    const turn1 = makeTurnRows(1, 1, "历史");
    const turn2 = makeTurnRows(2, 4, "超高多行消息");
    const topAnchorRef = { current: null as SubmittedTurnTopAnchorHandle | null };
    const state: LayoutState = {
      viewportHeight: 500,
      dockHeight: 100,
      historyHeight: 600,
      liveTailHeight: 450,
      headerHeight: 0,
      scrollTop: 0,
    };

    await renderTimeline({
      rows: turn1,
      totalCount: turn1.length,
      sessionKey: "session-tall",
      scrollMemoryKey: "ws::session:session-tall",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    const scrollEl = document.querySelector(`[data-testid="${TID_V4_TIMELINE}"]`) as HTMLElement;
    installLayoutMetrics(
      scrollEl,
      () => document.querySelector('[data-v4-response-spacer="true"]') as HTMLElement | null,
      state,
    );

    topAnchorRef.current?.arm({ isDraft: false });
    await renderTimeline({
      rows: [...turn1, ...turn2],
      totalCount: turn1.length + turn2.length,
      sessionKey: "session-tall",
      scrollMemoryKey: "ws::session:session-tall",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });

    expect(getSpacerHeightPx()).toBe(0);
    // Still scrolls to keep the top of the tall message visible near 20px inset.
    expect(state.scrollTop).toBe(580);
  });

  it("keeps a tall message pinned at the top inset across streaming commits and height updates until user scrolls", async () => {
    const turn1 = makeTurnRows(1, 1, "历史");
    const makeTallTurnRows = (assistantText: string): ConversationRow[] => [
      {
        turnId: "turn-2",
        createdAt: 1_700_000_002_000,
        createdAtSeq: 2,
        rowId: 4,
        kind: "turnHeader",
        origin: "userInput",
        state: "running",
        startedAt: 1_700_000_002_000,
      } as ConversationRow,
      {
        turnId: "turn-2",
        createdAt: 1_700_000_002_000,
        createdAtSeq: 2,
        rowId: 5,
        kind: "userInput",
        origin: "realUser",
        entityId: "user-2",
        text: "超高多行消息",
        actions: {},
      } as ConversationRow,
      {
        turnId: "turn-2",
        createdAt: 1_700_000_002_000,
        createdAtSeq: 2,
        rowId: 6,
        kind: "assistantText",
        entityId: "assistant-2",
        state: "streaming",
        text: assistantText,
      } as ConversationRow,
    ];
    const topAnchorRef = { current: null as SubmittedTurnTopAnchorHandle | null };
    const state: LayoutState = {
      viewportHeight: 500,
      dockHeight: 100,
      historyHeight: 600,
      liveTailHeight: 450,
      headerHeight: 0,
      scrollTop: 0,
    };

    await renderTimeline({
      rows: turn1,
      totalCount: turn1.length,
      sessionKey: "session-tall-sticky",
      scrollMemoryKey: "ws::session:session-tall-sticky",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    const scrollEl = document.querySelector(`[data-testid="${TID_V4_TIMELINE}"]`) as HTMLElement;
    installLayoutMetrics(
      scrollEl,
      () => document.querySelector('[data-v4-response-spacer="true"]') as HTMLElement | null,
      state,
    );

    topAnchorRef.current?.arm({ isDraft: false });
    await renderTimeline({
      rows: [...turn1, ...makeTallTurnRows("流式 1")],
      totalCount: turn1.length + 3,
      sessionKey: "session-tall-sticky",
      scrollMemoryKey: "ws::session:session-tall-sticky",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    expect(getSpacerHeightPx()).toBe(0);
    expect(state.scrollTop).toBe(580);

    // Subsequent streaming commits grow the live tail: must stay pinned at top inset (580), not jump to bottom.
    const liveTailEl = document.querySelector('[data-v4-live-tail="true"]') as HTMLElement;
    state.liveTailHeight = 620;
    await renderTimeline({
      rows: [...turn1, ...makeTallTurnRows("流式 1 + 2")],
      totalCount: turn1.length + 3,
      sessionKey: "session-tall-sticky",
      scrollMemoryKey: "ws::session:session-tall-sticky",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    expect(state.scrollTop).toBe(580);

    state.liveTailHeight = 780;
    await act(async () => {
      triggerResize(liveTailEl, 780);
    });
    expect(state.scrollTop).toBe(580);

    // If history above shifts taller before user scrolls, viewport tracks the tall message top inset.
    state.historyHeight = 660;
    await renderTimeline({
      rows: [...turn1, ...makeTallTurnRows("流式 1 + 2 + 3")],
      totalCount: turn1.length + 3,
      sessionKey: "session-tall-sticky",
      scrollMemoryKey: "ws::session:session-tall-sticky",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    expect(state.scrollTop).toBe(640);

    // User active wheel scroll down releases the tall top-anchor hold so following resumes stick-to-bottom.
    await act(async () => {
      scrollEl.dispatchEvent(new WheelEvent("wheel", { deltaY: 120, bubbles: true }));
    });
    state.liveTailHeight = 900;
    await renderTimeline({
      rows: [...turn1, ...makeTallTurnRows("流式释放后")],
      totalCount: turn1.length + 3,
      sessionKey: "session-tall-sticky",
      scrollMemoryKey: "ws::session:session-tall-sticky",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    // max scrollTop = (660 + 900 + 0 + 100) - 500 = 1160.
    expect(state.scrollTop).toBe(1160);

    // Re-anchor a tall turn, then verify user upscroll releases hold without snapping back to top or bottom.
    const turn3 = makeTurnRows(3, 7, "第二个超高消息");
    state.historyHeight = 1600;
    state.liveTailHeight = 500;
    topAnchorRef.current?.arm({ isDraft: false });
    await renderTimeline({
      rows: [...turn1, ...makeTallTurnRows("完成"), ...turn3],
      totalCount: turn1.length + 6,
      sessionKey: "session-tall-sticky",
      scrollMemoryKey: "ws::session:session-tall-sticky",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    expect(getSpacerHeightPx()).toBe(0);
    expect(state.scrollTop).toBe(1580);

    await act(async () => {
      scrollEl.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true }));
    });
    state.scrollTop = 900;
    state.liveTailHeight = 760;
    await renderTimeline({
      rows: [...turn1, ...makeTallTurnRows("完成"), ...turn3],
      totalCount: turn1.length + 6,
      sessionKey: "session-tall-sticky",
      scrollMemoryKey: "ws::session:session-tall-sticky",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    expect(state.scrollTop).toBe(900);
  });

  it("releases initialOverflow lock after collapsing back under one screen so later assistant overflow follows bottom", async () => {
    const turn1 = makeTurnRows(1, 1, "历史");
    const turn2 = makeTurnRows(2, 4, "初始超高的含回复轮次");
    const topAnchorRef = { current: null as SubmittedTurnTopAnchorHandle | null };
    const state: LayoutState = {
      viewportHeight: 500,
      dockHeight: 100,
      historyHeight: 600,
      liveTailHeight: 450,
      headerHeight: 0,
      scrollTop: 0,
    };

    await renderTimeline({
      rows: turn1,
      totalCount: turn1.length,
      sessionKey: "session-tall-release",
      scrollMemoryKey: "ws::session:session-tall-release",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    const scrollEl = document.querySelector(`[data-testid="${TID_V4_TIMELINE}"]`) as HTMLElement;
    installLayoutMetrics(
      scrollEl,
      () => document.querySelector('[data-v4-response-spacer="true"]') as HTMLElement | null,
      state,
    );

    // 初始超高（usable=400, liveTail=450, inset=20 -> spacer=0, initialOverflow=true）
    topAnchorRef.current?.arm({ isDraft: false });
    await renderTimeline({
      rows: [...turn1, ...turn2],
      totalCount: turn1.length + turn2.length,
      sessionKey: "session-tall-release",
      scrollMemoryKey: "ws::session:session-tall-release",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    expect(getSpacerHeightPx()).toBe(0);
    expect(state.scrollTop).toBe(580);

    // 折叠回一屏内（usable=400, liveTail=120, inset=20 -> spacer=260）：释放 initialOverflow。
    const liveTailEl = document.querySelector('[data-v4-live-tail="true"]') as HTMLElement;
    state.liveTailHeight = 120;
    state.scrollTop = 320;
    await act(async () => {
      scrollEl.dispatchEvent(new Event("scroll", { bubbles: true }));
      triggerResize(liveTailEl, 120);
    });
    expect(getSpacerHeightPx()).toBe(260);
    expect(state.scrollTop).toBe(580);

    // 后续助手流式输出再次超屏：spacer 归零并正常转入贴底跟随，不再被永久锁顶。
    state.liveTailHeight = 620;
    await act(async () => {
      triggerResize(liveTailEl, 620);
    });
    expect(getSpacerHeightPx()).toBe(0);
    // max scrollTop = (600 + 620 + 0 + 100) - 500 = 820.
    expect(state.scrollTop).toBe(820);
  });

  it("clears orphaned spacer when an unanchored turn advances and resumes stick-to-bottom", async () => {
    const turn1 = makeTurnRows(1, 1, "历史");
    const turn2 = makeTurnRows(2, 4, "手动发送");
    const turn3 = makeTurnRows(3, 7, "队列自动出队轮次");
    const topAnchorRef = { current: null as SubmittedTurnTopAnchorHandle | null };
    const state: LayoutState = {
      viewportHeight: 600,
      dockHeight: 100,
      historyHeight: 900,
      liveTailHeight: 80,
      headerHeight: 0,
      scrollTop: 0,
    };

    await renderTimeline({
      rows: turn1,
      totalCount: turn1.length,
      sessionKey: "session-orphan",
      scrollMemoryKey: "ws::session:session-orphan",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    const scrollEl = document.querySelector(`[data-testid="${TID_V4_TIMELINE}"]`) as HTMLElement;
    installLayoutMetrics(
      scrollEl,
      () => document.querySelector('[data-v4-response-spacer="true"]') as HTMLElement | null,
      state,
    );

    topAnchorRef.current?.arm({ isDraft: false });
    await renderTimeline({
      rows: [...turn1, ...turn2],
      totalCount: turn1.length + turn2.length,
      sessionKey: "session-orphan",
      scrollMemoryKey: "ws::session:session-orphan",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    expect(getSpacerHeightPx()).toBe(400);

    // Next turn arrives without calling arm() (e.g. queue auto-drain or remote update).
    state.historyHeight = 1000;
    state.liveTailHeight = 120;
    await renderTimeline({
      rows: [...turn1, ...turn2, ...turn3],
      totalCount: turn1.length + turn2.length + turn3.length,
      sessionKey: "session-orphan",
      scrollMemoryKey: "ws::session:session-orphan",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    expect(getSpacerHeightPx()).toBe(0);

    // Streaming growth on the new turn sticks directly to bottom.
    const liveTailEl = document.querySelector('[data-v4-live-tail="true"]') as HTMLElement;
    state.liveTailHeight = 260;
    await act(async () => {
      triggerResize(liveTailEl, 260);
    });
    // max scrollTop = (1000 + 260 + 0 + 100) - 600 = 760
    expect(state.scrollTop).toBe(760);
  });

  it("anchors a completed first turn synchronously during same-commit draft promotion", async () => {
    const topAnchorRef = { current: null as SubmittedTurnTopAnchorHandle | null };
    const state: LayoutState = {
      viewportHeight: 600,
      dockHeight: 100,
      historyHeight: 0,
      liveTailHeight: 80,
      headerHeight: 0,
      scrollTop: 0,
    };

    await renderTimeline({
      rows: [],
      totalCount: 0,
      sessionKey: "draft",
      scrollMemoryKey: null,
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    const scrollEl = document.querySelector(`[data-testid="${TID_V4_TIMELINE}"]`) as HTMLElement;
    installLayoutMetrics(
      scrollEl,
      () => document.querySelector('[data-v4-response-spacer="true"]') as HTMLElement | null,
      state,
    );

    const token = topAnchorRef.current?.arm({ isDraft: true }) ?? 0;
    topAnchorRef.current?.expectDraftPromotion(token, "session-draft-done");

    const completedFirstTurn = makeTurnRows(1, 1, "草稿已完成首轮", { completed: true });
    await renderTimeline({
      rows: completedFirstTurn,
      totalCount: completedFirstTurn.length,
      sessionKey: "session-draft-done",
      scrollMemoryKey: "ws::session:session-draft-done",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });

    // No animation frames or running timer needed: anchored synchronously in the same commit.
    expect(getSpacerHeightPx()).toBe(400);
    expect(state.scrollTop).toBe(0);
    expect(scrollEl.getAttribute("data-following")).toBe("true");
  });

  it("does not consume editUserQuery top-anchor token on intermediate truncation snapshot", async () => {
    const turn1 = makeTurnRows(1, 1, "原始问题 1");
    const turn2 = makeTurnRows(2, 4, "原始问题 2");
    const turn2Edited = makeTurnRows(2, 10, "编辑后的问题 2");
    const topAnchorRef = { current: null as SubmittedTurnTopAnchorHandle | null };
    const state: LayoutState = {
      viewportHeight: 600,
      dockHeight: 100,
      historyHeight: 800,
      liveTailHeight: 80,
      headerHeight: 0,
      scrollTop: 0,
    };

    await renderTimeline({
      rows: [...turn1, ...turn2],
      totalCount: turn1.length + turn2.length,
      sessionKey: "session-edit",
      scrollMemoryKey: "ws::session:session-edit",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    const scrollEl = document.querySelector(`[data-testid="${TID_V4_TIMELINE}"]`) as HTMLElement;
    installLayoutMetrics(
      scrollEl,
      () => document.querySelector('[data-v4-response-spacer="true"]') as HTMLElement | null,
      state,
    );

    const token = topAnchorRef.current?.arm({ matchUserInputChange: true }) ?? 0;
    expect(token).toBeGreaterThan(0);

    // Intermediate branch-cut snapshot retains only Turn 1 -> must not consume token or reserve space.
    state.historyHeight = 0;
    await renderTimeline({
      rows: turn1,
      totalCount: turn1.length,
      sessionKey: "session-edit",
      scrollMemoryKey: "ws::session:session-edit",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    expect(getSpacerHeightPx()).toBe(0);

    // Replaced Turn 2' arrives (same turnId key, new userInput rowId=11) -> consumes token and anchors.
    state.historyHeight = 800;
    await renderTimeline({
      rows: [...turn1, ...turn2Edited],
      totalCount: turn1.length + turn2Edited.length,
      sessionKey: "session-edit",
      scrollMemoryKey: "ws::session:session-edit",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    expect(getSpacerHeightPx()).toBe(400);
    expect(state.scrollTop).toBe(780);
  });

  it("dynamically recalculates spacer across liveTail shrink and expand, and recycles spacer behind sticky dock", async () => {
    const turn1 = makeTurnRows(1, 1, "历史");
    const turn2 = makeTurnRows(2, 4, "可收缩轮次");
    const topAnchorRef = { current: null as SubmittedTurnTopAnchorHandle | null };
    const state: LayoutState = {
      viewportHeight: 600,
      dockHeight: 100,
      historyHeight: 900,
      liveTailHeight: 140,
      headerHeight: 0,
      scrollTop: 0,
    };

    await renderTimeline({
      rows: turn1,
      totalCount: turn1.length,
      sessionKey: "session-delta",
      scrollMemoryKey: "ws::session:session-delta",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    const scrollEl = document.querySelector(`[data-testid="${TID_V4_TIMELINE}"]`) as HTMLElement;
    installLayoutMetrics(
      scrollEl,
      () => document.querySelector('[data-v4-response-spacer="true"]') as HTMLElement | null,
      state,
    );

    topAnchorRef.current?.arm({ isDraft: false });
    await renderTimeline({
      rows: [...turn1, ...turn2],
      totalCount: turn1.length + turn2.length,
      sessionKey: "session-delta",
      scrollMemoryKey: "ws::session:session-delta",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    // usable = 600 - 100 = 500; liveTail = 140; inset = 20 -> spacer = 340
    expect(getSpacerHeightPx()).toBe(340);

    // Negative delta shrinks liveTail (e.g. collapsed block): spacer recalculates dynamically to preserve top anchor.
    const liveTailEl = document.querySelector('[data-v4-live-tail="true"]') as HTMLElement;
    state.liveTailHeight = 80;
    await act(async () => {
      triggerResize(liveTailEl, 80);
    });
    expect(getSpacerHeightPx()).toBe(400);
    expect(state.scrollTop).toBe(880);

    // Expanding a turn with assistant content past usable height clears spacer and sticks to bottom;
    // collapsing back under one screen restores spacer and top-inset anchoring.
    state.liveTailHeight = 520;
    await act(async () => {
      triggerResize(liveTailEl, 520);
    });
    expect(getSpacerHeightPx()).toBe(0);
    // max scrollTop = (900 + 520 + 0 + 100) - 600 = 920.
    expect(state.scrollTop).toBe(920);

    state.liveTailHeight = 140;
    state.scrollTop = 540;
    await act(async () => {
      scrollEl.dispatchEvent(new Event("scroll", { bubbles: true }));
      triggerResize(liveTailEl, 140);
    });
    expect(getSpacerHeightPx()).toBe(340);
    expect(state.scrollTop).toBe(880);

    // Re-anchor Turn 3, then scroll up so liveTail.top=520 is behind sticky dock (usableBottom=500 < 520 < viewportBottom=600).
    const turn3 = makeTurnRows(3, 7, "被底部 dock 遮挡的置顶消息");
    state.historyHeight = 1000;
    state.liveTailHeight = 80;
    topAnchorRef.current?.arm({ isDraft: false });
    await renderTimeline({
      rows: [...turn1, ...turn2, ...turn3],
      totalCount: turn1.length + turn2.length + turn3.length,
      sessionKey: "session-delta",
      scrollMemoryKey: "ws::session:session-delta",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    expect(getSpacerHeightPx()).toBe(400);

    await act(async () => {
      scrollEl.dispatchEvent(new WheelEvent("wheel", { deltaY: -400, bubbles: true }));
    });
    state.scrollTop = 480; // liveTail.top = 1000 - 480 = 520 >= usableBottom(500) && < viewportBottom(600)
    await act(async () => {
      scrollEl.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    expect(getSpacerHeightPx()).toBe(0);
    expect(state.scrollTop).toBe(480);
  });

  it("leaves no pending anchor token after rejected, noop, or non-turn dispatch outcomes", async () => {
    const turn1 = makeTurnRows(1, 1, "历史");
    const turn2 = makeTurnRows(2, 4, "无置顶意图的新轮次");
    const topAnchorRef = { current: null as SubmittedTurnTopAnchorHandle | null };
    const state: LayoutState = {
      viewportHeight: 600,
      dockHeight: 100,
      historyHeight: 900,
      liveTailHeight: 80,
      headerHeight: 0,
      scrollTop: 0,
    };

    await renderTimeline({
      rows: turn1,
      totalCount: turn1.length,
      sessionKey: "session-cancel",
      scrollMemoryKey: "ws::session:session-cancel",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    const scrollEl = document.querySelector(`[data-testid="${TID_V4_TIMELINE}"]`) as HTMLElement;
    installLayoutMetrics(
      scrollEl,
      () => document.querySelector('[data-v4-response-spacer="true"]') as HTMLElement | null,
      state,
    );

    const handle = topAnchorRef.current!;
    const simulateSend = (kind: string, ackStatus: string) => {
      const token = shouldArmTopAnchorForSubmissionKind(kind) ? handle.arm({ isDraft: false }) : 0;
      if (token > 0 && shouldCancelTopAnchorAfterCommandAck(ackStatus)) {
        handle.cancel(token);
      }
      return token;
    };

    // Non-turn paths never arm a token.
    expect(simulateSend("createSelectionSideSession", "accepted")).toBe(0);
    expect(simulateSend("compact", "accepted")).toBe(0);
    expect(simulateSend("resumeGoal", "accepted")).toBe(0);

    // sendGoalCommand rejected and sendQueuedNow noop cancel their armed tokens.
    expect(simulateSend("sendGoalCommand", "rejected")).toBeGreaterThan(0);
    expect(simulateSend("sendText", "noop")).toBeGreaterThan(0);

    // Edit resuming goal cancels its armed token.
    const editToken = handle.arm({ matchUserInputChange: true });
    expect(
      shouldCancelTopAnchorForEditResult({ type: "editUserQuery", replacementKind: "resumeGoal" }),
    ).toBe(true);
    handle.cancel(editToken);

    // An unrelated Turn 2 arriving afterward must NOT be anchored or open spacer.
    await renderTimeline({
      rows: [...turn1, ...turn2],
      totalCount: turn1.length + turn2.length,
      sessionKey: "session-cancel",
      scrollMemoryKey: "ws::session:session-cancel",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    expect(getSpacerHeightPx()).toBe(0);
  });

  it("animates top-anchor scroll over ~260ms ease-out cubic, cancels on user interaction, and respects reduced motion", async () => {
    const turn1 = makeTurnRows(1, 1, "历史");
    const turn2 = makeTurnRows(2, 4, "平滑置顶消息");
    const topAnchorRef = { current: null as SubmittedTurnTopAnchorHandle | null };
    const state: LayoutState = {
      viewportHeight: 600,
      dockHeight: 100,
      historyHeight: 900,
      liveTailHeight: 80,
      headerHeight: 0,
      scrollTop: 80,
    };

    mockReducedMotion(false);
    await renderTimeline({
      rows: turn1,
      totalCount: turn1.length,
      sessionKey: "session-smooth",
      scrollMemoryKey: "ws::session:session-smooth",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    const scrollEl = document.querySelector(`[data-testid="${TID_V4_TIMELINE}"]`) as HTMLElement;
    installLayoutMetrics(
      scrollEl,
      () => document.querySelector('[data-v4-response-spacer="true"]') as HTMLElement | null,
      state,
    );
    state.scrollTop = 80;

    topAnchorRef.current?.arm({ isDraft: false });
    await renderTimeline({
      rows: [...turn1, ...turn2],
      totalCount: turn1.length + turn2.length,
      sessionKey: "session-smooth",
      scrollMemoryKey: "ws::session:session-smooth",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });

    // 目标为 880，起步为 80；动画尚未推进前应停留在起始位置。
    expect(state.scrollTop).toBe(80);
    await act(async () => {
      flushAnimationFrames(0);
    });
    expect(state.scrollTop).toBe(80);
    // 130ms（progress = 0.5）：easeOutCubic(0.5) = 0.875 -> 80 + 800 * 0.875 = 780。
    await act(async () => {
      flushAnimationFrames(130);
    });
    expect(state.scrollTop).toBe(780);
    // 260ms（progress = 1）：抵达目标 880。
    await act(async () => {
      flushAnimationFrames(260);
    });
    expect(state.scrollTop).toBe(880);

    // 动画进行中捕获 wheel / touchstart / pointerdown / 导航键立即中断。
    const turn3 = makeTurnRows(3, 7, "可中断消息");
    state.historyHeight = 1400;
    state.scrollTop = 200;
    topAnchorRef.current?.arm({ isDraft: false });
    await renderTimeline({
      rows: [...turn1, ...turn2, ...turn3],
      totalCount: turn1.length + turn2.length + turn3.length,
      sessionKey: "session-smooth",
      scrollMemoryKey: "ws::session:session-smooth",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    await act(async () => {
      flushAnimationFrames(0);
    });
    await act(async () => {
      const touchStart = new Event("touchstart", { bubbles: true });
      Object.defineProperty(touchStart, "touches", { value: [{ clientY: 320 }] });
      scrollEl.dispatchEvent(touchStart);
    });
    await act(async () => {
      flushAnimationFrames(260);
    });
    expect(state.scrollTop).toBe(200);

    const turnWheel = makeTurnRows(4, 10, "滚轮中断消息");
    state.historyHeight = 1600;
    state.scrollTop = 250;
    topAnchorRef.current?.arm({ isDraft: false });
    await renderTimeline({
      rows: [...turn1, ...turn2, ...turn3, ...turnWheel],
      totalCount: turn1.length + 9,
      sessionKey: "session-smooth",
      scrollMemoryKey: "ws::session:session-smooth",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    await act(async () => {
      flushAnimationFrames(0);
    });
    await act(async () => {
      scrollEl.dispatchEvent(new WheelEvent("wheel", { deltaY: -60, bubbles: true }));
    });
    await act(async () => {
      flushAnimationFrames(260);
    });
    expect(state.scrollTop).toBe(250);

    const turnPointer = makeTurnRows(5, 13, "指针中断消息");
    state.historyHeight = 1700;
    state.scrollTop = 280;
    topAnchorRef.current?.arm({ isDraft: false });
    await renderTimeline({
      rows: [...turn1, ...turn2, ...turn3, ...turnWheel, ...turnPointer],
      totalCount: turn1.length + 12,
      sessionKey: "session-smooth",
      scrollMemoryKey: "ws::session:session-smooth",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    await act(async () => {
      flushAnimationFrames(0);
    });
    await act(async () => {
      scrollEl.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    await act(async () => {
      flushAnimationFrames(260);
    });
    expect(state.scrollTop).toBe(280);

    const turn4 = makeTurnRows(6, 16, "按键中断消息");
    state.historyHeight = 1800;
    state.scrollTop = 300;
    topAnchorRef.current?.arm({ isDraft: false });
    await renderTimeline({
      rows: [...turn1, ...turn2, ...turn3, ...turnWheel, ...turnPointer, ...turn4],
      totalCount: turn1.length + 15,
      sessionKey: "session-smooth",
      scrollMemoryKey: "ws::session:session-smooth",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    await act(async () => {
      flushAnimationFrames(0);
    });
    await act(async () => {
      scrollEl.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown", bubbles: true }));
    });
    await act(async () => {
      flushAnimationFrames(260);
    });
    expect(state.scrollTop).toBe(300);

    // prefers-reduced-motion: reduce 直达目标位置。
    mockReducedMotion(true);
    const turn5 = makeTurnRows(7, 19, "减少动效直达");
    state.historyHeight = 2000;
    state.scrollTop = 100;
    topAnchorRef.current?.arm({ isDraft: false });
    await renderTimeline({
      rows: [...turn1, ...turn2, ...turn3, ...turnWheel, ...turnPointer, ...turn4, ...turn5],
      totalCount: turn1.length + 18,
      sessionKey: "session-smooth",
      scrollMemoryKey: "ws::session:session-smooth",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    expect(state.scrollTop).toBe(1980);
  });

  it("keeps top anchor across permission dock close, long-message expand/collapse, and internal control interactions", async () => {
    const turn1 = makeTurnRows(1, 1, "历史");
    const turn2 = makeTurnRows(2, 4, "带权限确认与展开按钮的轮次");
    const topAnchorRef = { current: null as SubmittedTurnTopAnchorHandle | null };
    const state: LayoutState = {
      viewportHeight: 600,
      dockHeight: 100,
      historyHeight: 900,
      liveTailHeight: 140,
      headerHeight: 0,
      scrollTop: 0,
    };

    await renderTimeline({
      rows: turn1,
      totalCount: turn1.length,
      sessionKey: "session-anchor-hold",
      scrollMemoryKey: "ws::session:session-anchor-hold",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    const scrollEl = document.querySelector(`[data-testid="${TID_V4_TIMELINE}"]`) as HTMLElement;
    installLayoutMetrics(
      scrollEl,
      () => document.querySelector('[data-v4-response-spacer="true"]') as HTMLElement | null,
      state,
    );

    topAnchorRef.current?.arm({ isDraft: false });
    await renderTimeline({
      rows: [...turn1, ...turn2],
      totalCount: turn1.length + turn2.length,
      sessionKey: "session-anchor-hold",
      scrollMemoryKey: "ws::session:session-anchor-hold",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    // usable = 500, liveTail = 140, inset = 20 -> spacer = 340, scrollTop = 880
    expect(getSpacerHeightPx()).toBe(340);
    expect(state.scrollTop).toBe(880);

    // 点击轮次内部按钮与按空格激活按钮均不得误清置顶锚定。
    const controlBtn = document.querySelector(
      '[data-mock-turn-control="true"]',
    ) as HTMLButtonElement;
    await act(async () => {
      controlBtn.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      controlBtn.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    });

    // 权限卡片撑高 dock 至 480px（usable=120 < liveTail+inset）导致 spacer 临时归零；
    // 权限卡片消失（dock 恢复 100px）并模拟浏览器先钳制 scrollTop 后，必须补回 spacer 并维持顶距。
    const dockEl = document.querySelector('[data-v4-composer-dock="true"]') as HTMLElement;
    state.dockHeight = 480;
    await act(async () => {
      triggerResize(dockEl, 480);
    });
    expect(getSpacerHeightPx()).toBe(0);

    state.dockHeight = 100;
    // 无用户意图下高度收缩导致 scrollTop 钳制到 maxScrollTop = (900 + 140 + 0 + 100) - 600 = 540。
    state.scrollTop = 540;
    await act(async () => {
      scrollEl.dispatchEvent(new Event("scroll", { bubbles: true }));
      triggerResize(dockEl, 100);
    });
    expect(getSpacerHeightPx()).toBe(340);
    expect(state.scrollTop).toBe(880);

    // 超长消息（含回复）溢出超过一屏时先放行贴底跟随；再次折叠回一屏内（先触发钳制事件）仍补回 spacer 并恢复顶距。
    const liveTailEl = document.querySelector('[data-v4-live-tail="true"]') as HTMLElement;
    state.liveTailHeight = 700;
    await act(async () => {
      triggerResize(liveTailEl, 700);
    });
    expect(getSpacerHeightPx()).toBe(0);
    // max scrollTop = (900 + 700 + 0 + 100) - 600 = 1100.
    expect(state.scrollTop).toBe(1100);

    state.liveTailHeight = 140;
    state.scrollTop = 540;
    await act(async () => {
      scrollEl.dispatchEvent(new Event("scroll", { bubbles: true }));
      triggerResize(liveTailEl, 140);
    });
    expect(getSpacerHeightPx()).toBe(340);
    expect(state.scrollTop).toBe(880);
  });

  it("ignores arrow keys inside permission card dock, prevents dock-expansion collapse, and keeps normal timeline scrolling and streaming overflow working", async () => {
    const turn1 = makeTurnRows(1, 1, "历史");
    const makeTurn2 = (assistantText: string): ConversationRow[] => [
      {
        turnId: "turn-2",
        createdAt: 1_700_000_002_000,
        createdAtSeq: 2,
        rowId: 4,
        kind: "turnHeader",
        origin: "userInput",
        state: "running",
        startedAt: 1_700_000_002_000,
      } as ConversationRow,
      {
        turnId: "turn-2",
        createdAt: 1_700_000_002_000,
        createdAtSeq: 2,
        rowId: 5,
        kind: "userInput",
        origin: "realUser",
        entityId: "user-2",
        text: "触发权限卡片的置顶消息",
        actions: {},
      } as ConversationRow,
      {
        turnId: "turn-2",
        createdAt: 1_700_000_002_000,
        createdAtSeq: 2,
        rowId: 6,
        kind: "assistantText",
        entityId: "assistant-2",
        state: "streaming",
        text: assistantText,
      } as ConversationRow,
    ];
    const topAnchorRef = { current: null as SubmittedTurnTopAnchorHandle | null };
    const state: LayoutState = {
      viewportHeight: 600,
      dockHeight: 100,
      historyHeight: 900,
      liveTailHeight: 220,
      headerHeight: 0,
      scrollTop: 0,
    };
    const permissionDock = (
      <div data-mock-permission-card="true">
        <div role="option" tabIndex={0} data-mock-permission-option="true">
          允许一次
        </div>
      </div>
    );

    await renderTimeline({
      rows: turn1,
      totalCount: turn1.length,
      sessionKey: "session-permission-guard",
      scrollMemoryKey: "ws::session:session-permission-guard",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: permissionDock,
    });
    const scrollEl = document.querySelector(`[data-testid="${TID_V4_TIMELINE}"]`) as HTMLElement;
    installLayoutMetrics(
      scrollEl,
      () => document.querySelector('[data-v4-response-spacer="true"]') as HTMLElement | null,
      state,
    );

    topAnchorRef.current?.arm({ isDraft: false });
    await renderTimeline({
      rows: [...turn1, ...makeTurn2("准备请求权限")],
      totalCount: turn1.length + 3,
      sessionKey: "session-permission-guard",
      scrollMemoryKey: "ws::session:session-permission-guard",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: permissionDock,
    });
    // usable = 500, liveTail = 220, inset = 20 -> spacer = 260, scrollTop = 880
    expect(getSpacerHeightPx()).toBe(260);
    expect(state.scrollTop).toBe(880);

    // 权限卡片弹出撑高 dock 至 410px（压缩后 usable=190 < liveTail+inset=240）。
    const dockEl = document.querySelector('[data-v4-composer-dock="true"]') as HTMLElement;
    state.dockHeight = 410;
    await act(async () => {
      triggerResize(dockEl, 410);
    });
    expect(getSpacerHeightPx()).toBe(0);
    // 仅因 dock 临时增高压缩可用高度时不得误触发 scrollToBottom()（否则会跳至 maxScrollTop=930）。
    expect(state.scrollTop).toBe(880);

    // 卡片展开期间发生正文小幅重排/重渲染（仍未超出基线视口可用高度 480px），继续保持置顶。
    const liveTailEl = document.querySelector('[data-v4-live-tail="true"]') as HTMLElement;
    state.liveTailHeight = 320;
    await act(async () => {
      triggerResize(liveTailEl, 320);
    });
    await renderTimeline({
      rows: [...turn1, ...makeTurn2("等待权限确认")],
      totalCount: turn1.length + 3,
      sessionKey: "session-permission-guard",
      scrollMemoryKey: "ws::session:session-permission-guard",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: permissionDock,
    });
    expect(getSpacerHeightPx()).toBe(0);
    // 若误调 scrollToBottom()，scrollTop 会被拉到 (900 + 320 + 0 + 410) - 600 = 1030。
    expect(state.scrollTop).toBe(880);

    // 在权限卡片选项节点上按 ArrowDown / ArrowUp 不得触发用户滚动意图或清空置顶锚定。
    const optionEl = document.querySelector('[data-mock-permission-option="true"]') as HTMLElement;
    await act(async () => {
      optionEl.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      optionEl.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    });

    // 关闭权限卡片（dock 回缩至 100px），即使先触发高度收缩钳制 scroll 事件（maxScrollTop=720），
    // 也必须保留置顶锚定并恢复目标 spacer（500 - 20 - 320 = 160）与顶距（880）。
    state.dockHeight = 100;
    state.scrollTop = 720;
    await act(async () => {
      scrollEl.dispatchEvent(new Event("scroll", { bubbles: true }));
      triggerResize(dockEl, 100);
    });
    expect(getSpacerHeightPx()).toBe(160);
    expect(state.scrollTop).toBe(880);

    // 正文真实流式输出超过基线视口（liveTail=560 > 480）仍正常释放并贴底跟随。
    state.liveTailHeight = 560;
    await act(async () => {
      triggerResize(liveTailEl, 560);
    });
    expect(getSpacerHeightPx()).toBe(0);
    // maxScrollTop = (900 + 560 + 0 + 100) - 600 = 960
    expect(state.scrollTop).toBe(960);

    // 重新置顶后，在时间线正文区（dock 外）按 ArrowUp 仍正常登记用户滚动意图并解除跟随。
    const turn3 = makeTurnRows(3, 7, "时间线键盘滚动回归");
    state.historyHeight = 1500;
    state.liveTailHeight = 120;
    topAnchorRef.current?.arm({ isDraft: false });
    await renderTimeline({
      rows: [...turn1, ...makeTurn2("完成"), ...turn3],
      totalCount: turn1.length + 6,
      sessionKey: "session-permission-guard",
      scrollMemoryKey: "ws::session:session-permission-guard",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: permissionDock,
    });
    expect(getSpacerHeightPx()).toBe(360);
    expect(state.scrollTop).toBe(1480);

    const turnContentEl = document.querySelector('[data-mock-turn-group="turn-3"]') as HTMLElement;
    await act(async () => {
      turnContentEl.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    });
    expect(scrollEl.getAttribute("data-following")).toBe("false");
  });

  it("keeps top anchor when expanding and collapsing a folded long user-only message", async () => {
    const turn1 = makeTurnRows(1, 1, "历史");
    const turn2 = makeUserOnlyTurnRows(2, 4, "默认折叠的超长用户消息");
    const topAnchorRef = { current: null as SubmittedTurnTopAnchorHandle | null };
    const state: LayoutState = {
      viewportHeight: 600,
      dockHeight: 100,
      historyHeight: 900,
      liveTailHeight: 140,
      headerHeight: 0,
      scrollTop: 0,
    };

    await renderTimeline({
      rows: turn1,
      totalCount: turn1.length,
      sessionKey: "session-user-expand",
      scrollMemoryKey: "ws::session:session-user-expand",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    const scrollEl = document.querySelector(`[data-testid="${TID_V4_TIMELINE}"]`) as HTMLElement;
    installLayoutMetrics(
      scrollEl,
      () => document.querySelector('[data-v4-response-spacer="true"]') as HTMLElement | null,
      state,
    );

    topAnchorRef.current?.arm({ isDraft: false });
    await renderTimeline({
      rows: [...turn1, ...turn2],
      totalCount: turn1.length + turn2.length,
      sessionKey: "session-user-expand",
      scrollMemoryKey: "ws::session:session-user-expand",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      bottomDock: <div data-mock-composer="true" />,
    });
    expect(getSpacerHeightPx()).toBe(340);
    expect(state.scrollTop).toBe(880);

    // 点击自身长气泡展开按钮超过一屏（无 AI 回复/工具/权限条目）：维持顶距对齐，不被拽到底部。
    const controlBtn = document.querySelector(
      '[data-mock-turn-control="true"]',
    ) as HTMLButtonElement;
    await act(async () => {
      controlBtn.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    const liveTailEl = document.querySelector('[data-v4-live-tail="true"]') as HTMLElement;
    state.liveTailHeight = 720;
    await act(async () => {
      triggerResize(liveTailEl, 720);
    });
    expect(getSpacerHeightPx()).toBe(0);
    expect(state.scrollTop).toBe(880);

    // 再次点击折叠回一屏内（先触发高度收缩钳制事件）：补回 spacer 并保持顶部 20px 锚定。
    state.liveTailHeight = 140;
    state.scrollTop = 540;
    await act(async () => {
      scrollEl.dispatchEvent(new Event("scroll", { bubbles: true }));
      triggerResize(liveTailEl, 140);
    });
    expect(getSpacerHeightPx()).toBe(340);
    expect(state.scrollTop).toBe(880);
  });

  it("clears pending guide reveal token when a newly submitted turn anchors", async () => {
    const turn1 = makeTurnRows(1, 1, "历史");
    const turn2 = makeTurnRows(2, 4, "第一轮");
    const turn3 = makeTurnRows(3, 7, "新轮次");
    const topAnchorRef = { current: null as SubmittedTurnTopAnchorHandle | null };
    const guideRevealRef = { current: null as GuideBubbleRevealHandle | null };
    const state: LayoutState = {
      viewportHeight: 600,
      dockHeight: 100,
      historyHeight: 900,
      liveTailHeight: 120,
      pendingGuideTop: 1500,
      pendingGuideHeight: 60,
      pendingGuidesTotalHeight: 60,
      headerHeight: 0,
      scrollTop: 0,
    };

    await renderTimeline({
      rows: [...turn1, ...turn2],
      totalCount: turn1.length + turn2.length,
      sessionKey: "session-guide-clear",
      scrollMemoryKey: "ws::session:session-guide-clear",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      guideBubbleRevealRef: guideRevealRef,
      pendingGuides: [],
      bottomDock: <div data-mock-composer="true" />,
    });
    const scrollEl = document.querySelector(`[data-testid="${TID_V4_TIMELINE}"]`) as HTMLElement;
    installLayoutMetrics(
      scrollEl,
      () => document.querySelector('[data-v4-response-spacer="true"]') as HTMLElement | null,
      state,
    );

    const staleGuideToken = guideRevealRef.current?.arm() ?? 0;
    guideRevealRef.current?.bindCommandId(staleGuideToken, "cmd-stale-guide");

    topAnchorRef.current?.arm({ isDraft: false });
    await renderTimeline({
      rows: [...turn1, ...turn2, ...turn3],
      totalCount: turn1.length + turn2.length + turn3.length,
      sessionKey: "session-guide-clear",
      scrollMemoryKey: "ws::session:session-guide-clear",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      guideBubbleRevealRef: guideRevealRef,
      pendingGuides: [],
      bottomDock: <div data-mock-composer="true" />,
    });
    expect(getSpacerHeightPx()).toBe(360);
    expect(state.scrollTop).toBe(880);

    // 迟到的旧 guide 到达时不得再把新轮次滚离顶部锚定。
    await renderTimeline({
      rows: [...turn1, ...turn2, ...turn3],
      totalCount: turn1.length + turn2.length + turn3.length,
      sessionKey: "session-guide-clear",
      scrollMemoryKey: "ws::session:session-guide-clear",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      guideBubbleRevealRef: guideRevealRef,
      pendingGuides: [makePendingGuide("q-stale", "cmd-stale-guide", 1, "迟到旧引导")],
      bottomDock: <div data-mock-composer="true" />,
    });
    expect(getSpacerHeightPx()).toBe(360);
    expect(state.scrollTop).toBe(880);
  });

  it("reveals overflowing pending guide bubbles without creating or inflating spacer", async () => {
    const turn1 = makeTurnRows(1, 1, "历史");
    const turn2 = makeTurnRows(2, 4, "进行中轮次");
    const topAnchorRef = { current: null as SubmittedTurnTopAnchorHandle | null };
    const guideRevealRef = { current: null as GuideBubbleRevealHandle | null };
    const state: LayoutState = {
      viewportHeight: 600,
      dockHeight: 100,
      historyHeight: 900,
      liveTailHeight: 120,
      pendingGuideHeight: 60,
      headerHeight: 0,
      scrollTop: 0,
    };

    await renderTimeline({
      rows: turn1,
      totalCount: turn1.length,
      sessionKey: "session-guide",
      scrollMemoryKey: "ws::session:session-guide",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      guideBubbleRevealRef: guideRevealRef,
      pendingGuides: [],
      bottomDock: <div data-mock-composer="true" />,
    });
    const scrollEl = document.querySelector(`[data-testid="${TID_V4_TIMELINE}"]`) as HTMLElement;
    installLayoutMetrics(
      scrollEl,
      () => document.querySelector('[data-v4-response-spacer="true"]') as HTMLElement | null,
      state,
    );

    topAnchorRef.current?.arm({ isDraft: false });
    await renderTimeline({
      rows: [...turn1, ...turn2],
      totalCount: turn1.length + turn2.length,
      sessionKey: "session-guide",
      scrollMemoryKey: "ws::session:session-guide",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      guideBubbleRevealRef: guideRevealRef,
      pendingGuides: [],
      bottomDock: <div data-mock-composer="true" />,
    });
    // usable = 500, liveTail = 120, inset = 20 -> spacer = 360, scrollTop = 880
    expect(getSpacerHeightPx()).toBe(360);
    expect(state.scrollTop).toBe(880);

    // 引导气泡完全落在可视区内（top=140, bottom=200 <= 500）：不滚动、不改 spacer。
    const token1 = guideRevealRef.current?.arm() ?? 0;
    guideRevealRef.current?.bindCommandId(token1, "cmd-guide-1");
    await renderTimeline({
      rows: [...turn1, ...turn2],
      totalCount: turn1.length + turn2.length,
      sessionKey: "session-guide",
      scrollMemoryKey: "ws::session:session-guide",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      guideBubbleRevealRef: guideRevealRef,
      pendingGuides: [makePendingGuide("q-1", "cmd-guide-1", 1, "视口内引导")],
      bottomDock: <div data-mock-composer="true" />,
    });
    expect(getSpacerHeightPx()).toBe(360);
    expect(state.scrollTop).toBe(880);

    // 引导气泡超出可用视口底边（liveTail=460, spacer=20, top=480, bottom=540 > 500）：
    // 纯滚动 +40 至 920（低于 maxScrollTop=940），且不生成或撑大 spacer。
    state.liveTailHeight = 460;
    state.pendingGuideTop = 900 + 460;
    state.pendingGuideHeight = 60;
    state.pendingGuidesTotalHeight = 60;
    await act(async () => {
      triggerResize(document.querySelector('[data-v4-live-tail="true"]') as HTMLElement, 460);
    });
    expect(getSpacerHeightPx()).toBe(20);
    expect(state.scrollTop).toBe(880);

    const token2 = guideRevealRef.current?.arm() ?? 0;
    guideRevealRef.current?.bindCommandId(token2, "cmd-guide-2");
    await renderTimeline({
      rows: [...turn1, ...turn2],
      totalCount: turn1.length + turn2.length,
      sessionKey: "session-guide",
      scrollMemoryKey: "ws::session:session-guide",
      rowContext: ROW_CONTEXT,
      scrollSentMessageToTopEnabled: true,
      submittedTurnTopAnchorRef: topAnchorRef,
      guideBubbleRevealRef: guideRevealRef,
      pendingGuides: [
        makePendingGuide("q-1", "cmd-guide-1", 1, "视口内引导"),
        makePendingGuide("q-2", "cmd-guide-2", 2, "超出底边引导"),
      ],
      bottomDock: <div data-mock-composer="true" />,
    });
    // maxScrollTop = (900 + 460 + 60 + 20 + 100) - 600 = 940.
    // targetTop = 1360 - 880 = 480, targetBottom = 540, usableBottom = 500 -> delta = +40 -> scrollTop = 920.
    // spacer 保持 20，不因引导消息生成、撑大或重置。
    expect(getSpacerHeightPx()).toBe(20);
    expect(state.scrollTop).toBe(920);
  });
});
