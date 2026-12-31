import { afterEach, describe, expect, it } from "vitest";
import {
  RESPONSE_SPACER_TOP_INSET_PX,
  TOP_ANCHOR_SCROLL_DURATION_MS,
  computeScrollDeltaToRevealElement,
  computeTargetResponseSpacerHeight,
  computeUsableViewportHeight,
  consumeResponseSpacerGrowth,
  easeOutCubic,
  interpolateTopAnchorScrollTop,
  isLayoutScrollHeightClamp,
  reconcileResponseSpacerOnViewportResize,
  settleSendQueuedNowAck,
  shouldArmTopAnchorForSubmissionKind,
  shouldCancelTopAnchorAfterCommandAck,
  shouldCancelTopAnchorForEditResult,
  shouldHoldTopAnchorOnOverflow,
  shouldUseInstantTopAnchorScroll,
} from "@/v4/timelineResponseSpacer.js";
import {
  shouldFocusTimelineAfterComposerSend,
  shouldRevealGuideAfterComposerSend,
} from "@/v4/promptScrollFocusPolicy.js";

describe("timelineResponseSpacer", () => {
  it("exposes the default top breathing inset", () => {
    expect(RESPONSE_SPACER_TOP_INSET_PX).toBe(20);
  });

  describe("computeUsableViewportHeight", () => {
    it("subtracts sticky dock height when composer dock is inside the scroller", () => {
      expect(
        computeUsableViewportHeight({
          viewportHeight: 720,
          stickyDockHeight: 140,
          floatingComposerDock: false,
        }),
      ).toBe(580);
    });

    it("uses full viewport height in floating dock mode", () => {
      expect(
        computeUsableViewportHeight({
          viewportHeight: 720,
          stickyDockHeight: 140,
          floatingComposerDock: true,
        }),
      ).toBe(720);
    });

    it("clamps dock overflow and invalid numbers safely to zero", () => {
      expect(
        computeUsableViewportHeight({
          viewportHeight: 120,
          stickyDockHeight: 200,
          floatingComposerDock: false,
        }),
      ).toBe(0);
      expect(
        computeUsableViewportHeight({
          viewportHeight: Number.NaN,
          stickyDockHeight: 80,
          floatingComposerDock: false,
        }),
      ).toBe(0);
      expect(
        computeUsableViewportHeight({
          viewportHeight: 500,
          stickyDockHeight: -30,
          floatingComposerDock: false,
        }),
      ).toBe(500);
    });
  });

  describe("computeTargetResponseSpacerHeight", () => {
    it("reserves remaining viewport height below a short submitted turn", () => {
      expect(
        computeTargetResponseSpacerHeight({
          usableViewportHeight: 600,
          liveUnitHeight: 84,
        }),
      ).toBe(496);
    });

    it("rounds fractional pixels and honors a custom top inset", () => {
      expect(
        computeTargetResponseSpacerHeight({
          usableViewportHeight: 500.4,
          liveUnitHeight: 99.8,
          topInsetPx: 24,
        }),
      ).toBe(377);
    });

    it("clamps tall multi-line messages to zero so message top stays visible", () => {
      expect(
        computeTargetResponseSpacerHeight({
          usableViewportHeight: 600,
          liveUnitHeight: 580,
        }),
      ).toBe(0);
      expect(
        computeTargetResponseSpacerHeight({
          usableViewportHeight: 600,
          liveUnitHeight: 920,
        }),
      ).toBe(0);
    });

    it("returns zero for non-finite heights", () => {
      expect(
        computeTargetResponseSpacerHeight({
          usableViewportHeight: Number.POSITIVE_INFINITY,
          liveUnitHeight: 80,
        }),
      ).toBe(0);
      expect(
        computeTargetResponseSpacerHeight({
          usableViewportHeight: 600,
          liveUnitHeight: Number.NaN,
        }),
      ).toBe(0);
    });
  });

  describe("consumeResponseSpacerGrowth", () => {
    it("contracts spacer 1:1 across multiple streaming deltas", () => {
      const step1 = consumeResponseSpacerGrowth({
        spacerHeight: 300,
        contentGrowthDeltaPx: 80,
      });
      expect(step1).toEqual({
        nextSpacerHeight: 220,
        consumed: 80,
        exhausted: false,
      });

      const step2 = consumeResponseSpacerGrowth({
        spacerHeight: step1.nextSpacerHeight,
        contentGrowthDeltaPx: 140,
      });
      expect(step2).toEqual({
        nextSpacerHeight: 80,
        consumed: 140,
        exhausted: false,
      });
    });

    it("marks exhausted when growth exactly matches remaining spacer", () => {
      expect(
        consumeResponseSpacerGrowth({
          spacerHeight: 80,
          contentGrowthDeltaPx: 80,
        }),
      ).toEqual({
        nextSpacerHeight: 0,
        consumed: 80,
        exhausted: true,
      });
    });

    it("clamps at zero and reports only consumed height when growth exceeds spacer", () => {
      expect(
        consumeResponseSpacerGrowth({
          spacerHeight: 80,
          contentGrowthDeltaPx: 150,
        }),
      ).toEqual({
        nextSpacerHeight: 0,
        consumed: 80,
        exhausted: true,
      });
    });

    it("treats zero or negative growth deltas as no-ops", () => {
      expect(
        consumeResponseSpacerGrowth({
          spacerHeight: 120,
          contentGrowthDeltaPx: 0,
        }),
      ).toEqual({
        nextSpacerHeight: 120,
        consumed: 0,
        exhausted: false,
      });
      expect(
        consumeResponseSpacerGrowth({
          spacerHeight: 120,
          contentGrowthDeltaPx: -25,
        }),
      ).toEqual({
        nextSpacerHeight: 120,
        consumed: 0,
        exhausted: false,
      });
      expect(
        consumeResponseSpacerGrowth({
          spacerHeight: 0,
          contentGrowthDeltaPx: 40,
        }),
      ).toEqual({
        nextSpacerHeight: 0,
        consumed: 0,
        exhausted: true,
      });
    });
  });

  describe("shouldHoldTopAnchorOnOverflow", () => {
    it("always holds for initialOverflow and user-only turns", () => {
      expect(
        shouldHoldTopAnchorOnOverflow({
          initialOverflow: true,
          userOnlyTurn: false,
          viewportHeight: 600,
          currentDockHeight: 100,
          baselineDockHeight: 100,
          liveUnitHeight: 700,
          floatingComposerDock: false,
        }),
      ).toBe(true);
      expect(
        shouldHoldTopAnchorOnOverflow({
          initialOverflow: false,
          userOnlyTurn: true,
          viewportHeight: 600,
          currentDockHeight: 100,
          baselineDockHeight: 100,
          liveUnitHeight: 700,
          floatingComposerDock: false,
        }),
      ).toBe(true);
    });

    it("holds when overflow is caused only by temporary bottom dock expansion", () => {
      expect(
        shouldHoldTopAnchorOnOverflow({
          initialOverflow: false,
          userOnlyTurn: false,
          viewportHeight: 600,
          currentDockHeight: 410,
          baselineDockHeight: 100,
          liveUnitHeight: 220,
          floatingComposerDock: false,
        }),
      ).toBe(true);
    });

    it("releases when content overflows the baseline viewport or dock is not expanded", () => {
      expect(
        shouldHoldTopAnchorOnOverflow({
          initialOverflow: false,
          userOnlyTurn: false,
          viewportHeight: 600,
          currentDockHeight: 410,
          baselineDockHeight: 100,
          liveUnitHeight: 480,
          floatingComposerDock: false,
        }),
      ).toBe(false);
      expect(
        shouldHoldTopAnchorOnOverflow({
          initialOverflow: false,
          userOnlyTurn: false,
          viewportHeight: 600,
          currentDockHeight: 100,
          baselineDockHeight: 100,
          liveUnitHeight: 480,
          floatingComposerDock: false,
        }),
      ).toBe(false);
      expect(
        shouldHoldTopAnchorOnOverflow({
          initialOverflow: false,
          userOnlyTurn: false,
          viewportHeight: 600,
          currentDockHeight: 410,
          baselineDockHeight: 100,
          liveUnitHeight: 220,
          floatingComposerDock: true,
        }),
      ).toBe(false);
    });

    it("treats non-finite dock heights safely and respects custom top inset", () => {
      expect(
        shouldHoldTopAnchorOnOverflow({
          initialOverflow: false,
          userOnlyTurn: false,
          viewportHeight: 600,
          currentDockHeight: Number.NaN,
          baselineDockHeight: Number.NaN,
          liveUnitHeight: 220,
          floatingComposerDock: false,
        }),
      ).toBe(false);
      expect(
        shouldHoldTopAnchorOnOverflow({
          initialOverflow: false,
          userOnlyTurn: false,
          viewportHeight: 600,
          currentDockHeight: 410,
          baselineDockHeight: 100,
          liveUnitHeight: 470,
          floatingComposerDock: false,
          topInsetPx: 30,
        }),
      ).toBe(false);
    });
  });

  describe("reconcileResponseSpacerOnViewportResize", () => {
    it("shrinks active spacer when viewport gets shorter", () => {
      expect(
        reconcileResponseSpacerOnViewportResize({
          spacerHeight: 420,
          usableViewportHeight: 400,
          liveUnitHeight: 100,
        }),
      ).toBe(280);
    });

    it("clamps spacer to zero when viewport shrinks below message height", () => {
      expect(
        reconcileResponseSpacerOnViewportResize({
          spacerHeight: 280,
          usableViewportHeight: 110,
          liveUnitHeight: 100,
        }),
      ).toBe(0);
    });

    it("never re-inflates spacer when viewport grows taller", () => {
      expect(
        reconcileResponseSpacerOnViewportResize({
          spacerHeight: 150,
          usableViewportHeight: 900,
          liveUnitHeight: 100,
        }),
      ).toBe(150);
    });

    it("keeps inactive spacer at zero", () => {
      expect(
        reconcileResponseSpacerOnViewportResize({
          spacerHeight: 0,
          usableViewportHeight: 900,
          liveUnitHeight: 100,
        }),
      ).toBe(0);
    });
  });

  describe("submitted turn top-anchor dispatch guards", () => {
    it("arms only for sendText and sendGoalCommand", () => {
      expect(shouldArmTopAnchorForSubmissionKind("sendText")).toBe(true);
      expect(shouldArmTopAnchorForSubmissionKind("sendGoalCommand")).toBe(true);
      expect(shouldArmTopAnchorForSubmissionKind("createSelectionSideSession")).toBe(false);
      expect(shouldArmTopAnchorForSubmissionKind("compact")).toBe(false);
      expect(shouldArmTopAnchorForSubmissionKind("resumeGoal")).toBe(false);
      expect(shouldArmTopAnchorForSubmissionKind("emptyGoal")).toBe(false);
      expect(shouldArmTopAnchorForSubmissionKind("unsupportedGoal")).toBe(false);
    });

    it("cancels pending tokens whenever ack status is not accepted", () => {
      expect(shouldCancelTopAnchorAfterCommandAck("accepted")).toBe(false);
      expect(shouldCancelTopAnchorAfterCommandAck("noop")).toBe(true);
      expect(shouldCancelTopAnchorAfterCommandAck("rejected")).toBe(true);
      expect(shouldCancelTopAnchorAfterCommandAck("failed")).toBe(true);
    });

    it("cancels edit top-anchor tokens for side chat and non-turn replacement commands", () => {
      expect(shouldCancelTopAnchorForEditResult({ type: "createSelectionSideSession" })).toBe(true);
      expect(
        shouldCancelTopAnchorForEditResult({
          type: "editUserQuery",
          replacementKind: "resumeGoal",
        }),
      ).toBe(true);
      expect(
        shouldCancelTopAnchorForEditResult({
          type: "editUserQuery",
          replacementKind: "compact",
        }),
      ).toBe(true);
      expect(
        shouldCancelTopAnchorForEditResult({
          type: "editUserQuery",
          replacementKind: "sendText",
        }),
      ).toBe(false);
      expect(
        shouldCancelTopAnchorForEditResult({
          type: "editUserQuery",
          replacementKind: "sendGoalCommand",
        }),
      ).toBe(false);
      expect(shouldCancelTopAnchorForEditResult({ type: "editUserQuery" })).toBe(false);
      expect(shouldCancelTopAnchorForEditResult(undefined)).toBe(false);
    });
  });

  describe("shouldFocusTimelineAfterComposerSend", () => {
    it("always focuses timeline in draft mode", () => {
      expect(
        shouldFocusTimelineAfterComposerSend({
          draftMode: true,
          inputRoutingMode: "enqueue",
          requestedDelivery: "queue",
        }),
      ).toBe(true);
    });

    it("prioritizes explicit requestedDelivery over inputRoutingMode and heldQueueDisposition", () => {
      expect(
        shouldFocusTimelineAfterComposerSend({
          draftMode: false,
          inputRoutingMode: "enqueue",
          requestedDelivery: "startNow",
        }),
      ).toBe(true);
      expect(
        shouldFocusTimelineAfterComposerSend({
          draftMode: false,
          inputRoutingMode: "startNow",
          requestedDelivery: "queue",
        }),
      ).toBe(false);
      expect(
        shouldFocusTimelineAfterComposerSend({
          draftMode: false,
          inputRoutingMode: "startNow",
          requestedDelivery: "guide",
        }),
      ).toBe(false);
      expect(
        shouldFocusTimelineAfterComposerSend({
          draftMode: false,
          inputRoutingMode: "startNow",
          requestedDelivery: "queue",
          heldQueueDisposition: "clearQueueAndSend",
        }),
      ).toBe(false);
    });

    it("falls back to heldQueueDisposition and inputRoutingMode when requestedDelivery is omitted", () => {
      expect(
        shouldFocusTimelineAfterComposerSend({
          draftMode: false,
          inputRoutingMode: "enqueue",
          heldQueueDisposition: "clearQueueAndSend",
        }),
      ).toBe(true);
      expect(
        shouldFocusTimelineAfterComposerSend({
          draftMode: false,
          inputRoutingMode: "startNow",
        }),
      ).toBe(true);
      expect(
        shouldFocusTimelineAfterComposerSend({
          draftMode: false,
          inputRoutingMode: "enqueue",
        }),
      ).toBe(false);
      expect(
        shouldFocusTimelineAfterComposerSend({
          draftMode: false,
          inputRoutingMode: null,
        }),
      ).toBe(false);
    });
  });

  describe("settleSendQueuedNowAck", () => {
    it("keeps anchor token when ack is accepted", async () => {
      const cancelled: number[] = [];
      const warnings: Array<[string, { error: string } | undefined]> = [];

      await settleSendQueuedNowAck({
        ack: Promise.resolve({ status: "accepted" }),
        anchorToken: 7,
        cancelTopAnchor: (token) => cancelled.push(token),
        onWarn: (message, details) => warnings.push([message, details]),
      });

      expect(cancelled).toEqual([]);
      expect(warnings).toEqual([]);
    });

    it("cancels anchor token on noop without warning and warns on rejected status", async () => {
      const cancelled: number[] = [];
      const warnings: Array<[string, { error: string } | undefined]> = [];

      await settleSendQueuedNowAck({
        ack: Promise.resolve({ status: "noop" }),
        anchorToken: 8,
        cancelTopAnchor: (token) => cancelled.push(token),
        onWarn: (message, details) => warnings.push([message, details]),
      });
      expect(cancelled).toEqual([8]);
      expect(warnings).toEqual([]);

      await settleSendQueuedNowAck({
        ack: Promise.resolve({ status: "rejected", reasonCode: "guard.busy" }),
        anchorToken: 9,
        cancelTopAnchor: (token) => cancelled.push(token),
        onWarn: (message, details) => warnings.push([message, details]),
      });
      expect(cancelled).toEqual([8, 9]);
      expect(warnings).toEqual([
        ["[v4-pane] sendQueuedNow 被拒绝: rejected guard.busy", undefined],
      ]);
    });

    it("cancels anchor token and logs warning when sendQueuedNow promise rejects", async () => {
      const cancelled: number[] = [];
      const warnings: Array<[string, { error: string } | undefined]> = [];

      await settleSendQueuedNowAck({
        ack: Promise.reject(new Error("transport closed")),
        anchorToken: 12,
        cancelTopAnchor: (token) => cancelled.push(token),
        onWarn: (message, details) => warnings.push([message, details]),
      });

      expect(cancelled).toEqual([12]);
      expect(warnings).toEqual([
        ["[v4-pane] sendQueuedNow 提交失败", { error: "transport closed" }],
      ]);
    });

    it("logs warning without calling cancel when anchorToken is zero on rejection", async () => {
      const cancelled: number[] = [];
      const warnings: Array<[string, { error: string } | undefined]> = [];

      await settleSendQueuedNowAck({
        ack: Promise.reject("raw failure"),
        anchorToken: 0,
        cancelTopAnchor: (token) => cancelled.push(token),
        onWarn: (message, details) => warnings.push([message, details]),
      });

      expect(cancelled).toEqual([]);
      expect(warnings).toEqual([["[v4-pane] sendQueuedNow 提交失败", { error: "raw failure" }]]);
    });
  });

  describe("smooth top-anchor animation helpers", () => {
    const originalWindow = (globalThis as { window?: unknown }).window;

    afterEach(() => {
      if (originalWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = originalWindow;
      }
    });

    it("uses 260ms ease-out cubic interpolation and clamps out-of-range progress", () => {
      expect(TOP_ANCHOR_SCROLL_DURATION_MS).toBe(260);
      expect(easeOutCubic(-0.2)).toBe(0);
      expect(easeOutCubic(0)).toBe(0);
      expect(easeOutCubic(0.5)).toBe(0.875);
      expect(easeOutCubic(1)).toBe(1);
      expect(easeOutCubic(1.5)).toBe(1);
      expect(easeOutCubic(Number.NaN)).toBe(1);

      expect(interpolateTopAnchorScrollTop(100, 900, 0)).toBe(100);
      expect(interpolateTopAnchorScrollTop(100, 900, 0.5)).toBe(800);
      expect(interpolateTopAnchorScrollTop(100, 900, 1)).toBe(900);
      expect(interpolateTopAnchorScrollTop(500, 100, 1)).toBe(100);
    });

    it("jumps instantly without rAF, without matchMedia, or when reduced motion is enabled", () => {
      delete (globalThis as { window?: unknown }).window;
      expect(shouldUseInstantTopAnchorScroll()).toBe(true);

      (globalThis as { window?: unknown }).window = {
        requestAnimationFrame: () => 1,
      };
      expect(shouldUseInstantTopAnchorScroll()).toBe(true);

      (globalThis as { window?: unknown }).window = {
        requestAnimationFrame: undefined,
        matchMedia: () => ({ matches: false }),
      };
      expect(shouldUseInstantTopAnchorScroll()).toBe(true);

      (globalThis as { window?: unknown }).window = {
        requestAnimationFrame: () => 1,
        matchMedia: () => ({ matches: true }),
      };
      expect(shouldUseInstantTopAnchorScroll()).toBe(true);

      (globalThis as { window?: unknown }).window = {
        requestAnimationFrame: () => 1,
        matchMedia: () => ({ matches: false }),
      };
      expect(shouldUseInstantTopAnchorScroll()).toBe(false);
    });
  });

  describe("isLayoutScrollHeightClamp", () => {
    it("detects scrollTop clamping caused by collapsing content or closing a tall dock", () => {
      expect(
        isLayoutScrollHeightClamp({
          previousScrollHeight: 1700,
          nextScrollHeight: 1140,
          previousScrollTop: 880,
          nextScrollTop: 540,
          viewportHeight: 600,
        }),
      ).toBe(true);
    });

    it("does not misclassify manual upscroll or unchanged height as layout clamp", () => {
      expect(
        isLayoutScrollHeightClamp({
          previousScrollHeight: 1700,
          nextScrollHeight: 1140,
          previousScrollTop: 880,
          nextScrollTop: 200,
          viewportHeight: 600,
        }),
      ).toBe(false);
      expect(
        isLayoutScrollHeightClamp({
          previousScrollHeight: 1700,
          nextScrollHeight: 1700,
          previousScrollTop: 880,
          nextScrollTop: 700,
          viewportHeight: 600,
        }),
      ).toBe(false);
    });
  });

  describe("computeScrollDeltaToRevealElement", () => {
    it("returns zero when bubble is already fully visible", () => {
      expect(
        computeScrollDeltaToRevealElement({
          viewportTop: 0,
          usableViewportBottom: 500,
          targetTop: 100,
          targetBottom: 180,
        }),
      ).toBe(0);
    });

    it("returns minimal delta to reveal bubbles above top or below usable bottom", () => {
      expect(
        computeScrollDeltaToRevealElement({
          viewportTop: 0,
          usableViewportBottom: 500,
          targetTop: 460,
          targetBottom: 540,
        }),
      ).toBe(40);
      expect(
        computeScrollDeltaToRevealElement({
          viewportTop: 0,
          usableViewportBottom: 500,
          targetTop: -35,
          targetBottom: 40,
        }),
      ).toBe(-35);
      expect(
        computeScrollDeltaToRevealElement({
          viewportTop: 0,
          usableViewportBottom: 500,
          targetTop: 60,
          targetBottom: 700,
        }),
      ).toBe(60);
    });
  });

  describe("shouldRevealGuideAfterComposerSend", () => {
    it("only matches non-draft guide deliveries", () => {
      expect(
        shouldRevealGuideAfterComposerSend({
          draftMode: true,
          inputRoutingMode: "guide",
          requestedDelivery: "guide",
        }),
      ).toBe(false);
      expect(
        shouldRevealGuideAfterComposerSend({
          draftMode: false,
          inputRoutingMode: "enqueue",
          requestedDelivery: "guide",
        }),
      ).toBe(true);
      expect(
        shouldRevealGuideAfterComposerSend({
          draftMode: false,
          inputRoutingMode: "guide",
          requestedDelivery: "startNow",
        }),
      ).toBe(false);
      expect(
        shouldRevealGuideAfterComposerSend({
          draftMode: false,
          inputRoutingMode: "guide",
          requestedDelivery: "queue",
        }),
      ).toBe(false);
      expect(
        shouldRevealGuideAfterComposerSend({
          draftMode: false,
          inputRoutingMode: "guide",
          heldQueueDisposition: "keepQueueAndSend",
        }),
      ).toBe(false);
      expect(
        shouldRevealGuideAfterComposerSend({
          draftMode: false,
          inputRoutingMode: "guide",
        }),
      ).toBe(true);
      expect(
        shouldRevealGuideAfterComposerSend({
          draftMode: false,
          inputRoutingMode: "startNow",
        }),
      ).toBe(false);
      expect(
        shouldRevealGuideAfterComposerSend({
          draftMode: false,
          inputRoutingMode: null,
        }),
      ).toBe(false);
    });
  });
});
