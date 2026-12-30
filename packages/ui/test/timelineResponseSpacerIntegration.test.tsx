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
import type { ConversationRow } from "@zcode/shared/zcode-protocol-v4";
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
    </div>
  ),
}));

vi.mock("@/v4/ConversationPendingGuideList.js", () => ({
  ConversationPendingGuideList: () => null,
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

function flushAnimationFrames() {
  const callbacks = [...pendingRafCallbacks.values()];
  pendingRafCallbacks.clear();
  for (const callback of callbacks) {
    callback(performance.now());
  }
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

  it("anchors a newly sent turn to top, shrinks spacer 1:1 while streaming, and resumes stick-to-bottom after exhaustion", async () => {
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

    // Stream step 3: +120px exceeds remaining 50px -> spacer exhausted to 0, resumes stick-to-bottom.
    state.liveTailHeight = 550;
    await act(async () => {
      triggerResize(liveTailEl, 550);
    });
    expect(getSpacerHeightPx()).toBe(0);
    // New max scrollTop = (900 + 550 + 0 + 100) - 600 = 950.
    expect(state.scrollTop).toBe(950);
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

    // 5. Turning setting off immediately clears an active spacer.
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

  it("handles negative liveTail delta without breaking stick-to-bottom and recycles spacer behind sticky dock", async () => {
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

    // Negative delta shrinks liveTail (e.g. collapsed block): spacer does not re-inflate,
    // scrollTop stays tracked so subsequent exhaustion still sticks to bottom.
    const liveTailEl = document.querySelector('[data-v4-live-tail="true"]') as HTMLElement;
    state.liveTailHeight = 80;
    await act(async () => {
      triggerResize(liveTailEl, 80);
    });
    expect(getSpacerHeightPx()).toBe(340);

    // Grow past remaining 340px spacer -> exhausts to 0 and resumes stick-to-bottom.
    state.liveTailHeight = 520;
    await act(async () => {
      triggerResize(liveTailEl, 520);
    });
    expect(getSpacerHeightPx()).toBe(0);
    // max scrollTop = (900 + 520 + 0 + 100) - 600 = 920
    expect(state.scrollTop).toBe(920);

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
});
