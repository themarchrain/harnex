// 发送后用户消息置顶与 AI 回复区留白的纯高度计算（无 DOM/React 依赖）。

/** 置顶后用户消息顶部相对对话区可视顶部的呼吸间距（px）。 */
export const RESPONSE_SPACER_TOP_INSET_PX = 20;

/** 发送置顶平滑滚动动画时长（ms）。 */
export const TOP_ANCHOR_SCROLL_DURATION_MS = 260;

/** 三次缓出曲线（ease-out cubic），将 [0, 1] 进度映射到平滑位移比例。 */
export function easeOutCubic(progress: number): number {
  if (!Number.isFinite(progress)) return 1;
  const clamped = Math.max(0, Math.min(1, progress));
  return 1 - (1 - clamped) ** 3;
}

/** 按三次缓出进度计算置顶动画当前帧的目标 scrollTop。 */
export function interpolateTopAnchorScrollTop(
  startScrollTop: number,
  targetScrollTop: number,
  progress: number,
): number {
  if (!Number.isFinite(startScrollTop) || !Number.isFinite(targetScrollTop)) {
    return Number.isFinite(targetScrollTop) ? Math.max(0, Math.round(targetScrollTop)) : 0;
  }
  if (progress >= 1) {
    return Math.max(0, Math.round(targetScrollTop));
  }
  const eased = easeOutCubic(progress);
  return Math.max(0, Math.round(startScrollTop + (targetScrollTop - startScrollTop) * eased));
}

/**
 * 判定置顶滚动是否应跳过 rAF 动画并直达目标位置。
 * 启用 prefers-reduced-motion: reduce、缺少 rAF 或无 matchMedia（如无动画推进的测试环境）时直达目标。
 */
export function shouldUseInstantTopAnchorScroll(): boolean {
  if (typeof window === "undefined") return true;
  if (typeof window.requestAnimationFrame !== "function") return true;
  if (typeof window.matchMedia !== "function") return true;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export interface LayoutScrollHeightClampInput {
  previousScrollHeight: number;
  nextScrollHeight: number;
  previousScrollTop: number;
  nextScrollTop: number;
  viewportHeight: number;
}

/**
 * 判定一次无显式用户滚动意图的 scrollTop 下落是否源于高度收缩引发的浏览器钳制。
 * 例如权限卡片消失或超长消息折叠会先缩短 scrollHeight 再触发布局测量，
 * 此时 scrollTop 被钳至新的最大可滚动位置，不应误判为用户主动滚离。
 */
export function isLayoutScrollHeightClamp({
  previousScrollHeight,
  nextScrollHeight,
  previousScrollTop,
  nextScrollTop,
  viewportHeight,
}: LayoutScrollHeightClampInput): boolean {
  if (
    !Number.isFinite(previousScrollHeight) ||
    !Number.isFinite(nextScrollHeight) ||
    !Number.isFinite(previousScrollTop) ||
    !Number.isFinite(nextScrollTop) ||
    !Number.isFinite(viewportHeight)
  ) {
    return false;
  }
  if (nextScrollHeight >= previousScrollHeight - 1) return false;
  if (nextScrollTop >= previousScrollTop - 1) return false;
  const maxScrollTop = Math.max(0, nextScrollHeight - Math.max(0, viewportHeight));
  return Math.abs(nextScrollTop - maxScrollTop) <= 1;
}

export interface RevealElementInViewportInput {
  viewportTop: number;
  usableViewportBottom: number;
  targetTop: number;
  targetBottom: number;
}

/**
 * 计算将引导气泡完整滚入可用可视区所需的最小 scrollTop 增量。
 * 已完整落在可视区内时返回 0；目标超出可视区时只滚动必要距离，
 * 若目标自身高度超过可用视口，则对齐其顶部。
 */
export function computeScrollDeltaToRevealElement({
  viewportTop,
  usableViewportBottom,
  targetTop,
  targetBottom,
}: RevealElementInViewportInput): number {
  if (
    !Number.isFinite(viewportTop) ||
    !Number.isFinite(usableViewportBottom) ||
    !Number.isFinite(targetTop) ||
    !Number.isFinite(targetBottom)
  ) {
    return 0;
  }
  const usableHeight = Math.max(0, usableViewportBottom - viewportTop);
  if (usableHeight === 0) return 0;
  const targetHeight = Math.max(0, targetBottom - targetTop);
  if (targetHeight > usableHeight) {
    return Math.round(targetTop - viewportTop);
  }
  if (targetTop < viewportTop) {
    return Math.round(targetTop - viewportTop);
  }
  if (targetBottom > usableViewportBottom) {
    return Math.round(targetBottom - usableViewportBottom);
  }
  return 0;
}

export interface UsableViewportHeightInput {
  viewportHeight: number;
  stickyDockHeight: number;
  floatingComposerDock: boolean;
}

/**
 * 计算可供消息展示和留白的有效视口高度。
 * 非浮窗模式下 sticky bottomDock 位于滚动容器内部，需扣除其高度避免把输入框算进阅读区；
 * 浮窗模式外层容器已让出输入区高度，直接使用 viewportHeight。
 */
export function computeUsableViewportHeight({
  viewportHeight,
  stickyDockHeight,
  floatingComposerDock,
}: UsableViewportHeightInput): number {
  const safeViewportHeight = Number.isFinite(viewportHeight) ? Math.max(0, viewportHeight) : 0;
  if (floatingComposerDock) {
    return safeViewportHeight;
  }
  const safeDockHeight = Number.isFinite(stickyDockHeight) ? Math.max(0, stickyDockHeight) : 0;
  return Math.max(0, safeViewportHeight - safeDockHeight);
}

export interface TargetResponseSpacerHeightInput {
  usableViewportHeight: number;
  liveUnitHeight: number;
  topInsetPx?: number;
}

/**
 * 计算将新发送的用户轮次顶至视口上方所需的底部 spacer 高度。
 * 当消息自身高度达到或超过可用高度减去顶部留白时收敛为 0，避免把消息顶部推离可视区。
 */
export function computeTargetResponseSpacerHeight({
  usableViewportHeight,
  liveUnitHeight,
  topInsetPx = RESPONSE_SPACER_TOP_INSET_PX,
}: TargetResponseSpacerHeightInput): number {
  if (!Number.isFinite(usableViewportHeight) || !Number.isFinite(liveUnitHeight)) {
    return 0;
  }
  const safeTopInset = Number.isFinite(topInsetPx) ? Math.max(0, topInsetPx) : 0;
  const safeLiveUnitHeight = Math.max(0, liveUnitHeight);
  return Math.max(0, Math.round(usableViewportHeight - safeTopInset - safeLiveUnitHeight));
}

export interface ConsumeResponseSpacerGrowthInput {
  spacerHeight: number;
  contentGrowthDeltaPx: number;
}

export interface ConsumeResponseSpacerGrowthResult {
  nextSpacerHeight: number;
  consumed: number;
  exhausted: boolean;
}

/**
 * 流式输出使尾轮增高时，按 1:1 消耗底部 spacer，保持总内容高度与视口锚点稳定。
 */
export function consumeResponseSpacerGrowth({
  spacerHeight,
  contentGrowthDeltaPx,
}: ConsumeResponseSpacerGrowthInput): ConsumeResponseSpacerGrowthResult {
  const safeSpacerHeight = Number.isFinite(spacerHeight) ? Math.max(0, spacerHeight) : 0;
  const safeDelta = Number.isFinite(contentGrowthDeltaPx) ? Math.max(0, contentGrowthDeltaPx) : 0;
  if (safeSpacerHeight === 0 || safeDelta === 0) {
    return {
      nextSpacerHeight: safeSpacerHeight,
      consumed: 0,
      exhausted: safeSpacerHeight === 0,
    };
  }
  const consumed = Math.min(safeSpacerHeight, safeDelta);
  const nextSpacerHeight = Math.max(0, safeSpacerHeight - consumed);
  return {
    nextSpacerHeight,
    consumed,
    exhausted: nextSpacerHeight === 0,
  };
}

export interface ReconcileResponseSpacerOnViewportResizeInput {
  spacerHeight: number;
  usableViewportHeight: number;
  liveUnitHeight: number;
  topInsetPx?: number;
}

export interface ShouldHoldTopAnchorOnOverflowInput {
  initialOverflow: boolean;
  userOnlyTurn: boolean;
  viewportHeight: number;
  currentDockHeight: number;
  baselineDockHeight: number;
  liveUnitHeight: number;
  floatingComposerDock: boolean;
  topInsetPx?: number;
}

/**
 * 当前可用视口下目标 spacer 已归零时，判定是否继续保持置顶对齐并阻止贴底跟随。
 * 除初始即超屏和纯用户轮次外，若仅因底部 dock 临时增高（如权限或问答卡片弹出）
 * 压缩了可用高度、按基线 dock 高度计算仍未超屏，也保持置顶，避免误触发贴底拉偏消息。
 */
export function shouldHoldTopAnchorOnOverflow({
  initialOverflow,
  userOnlyTurn,
  viewportHeight,
  currentDockHeight,
  baselineDockHeight,
  liveUnitHeight,
  floatingComposerDock,
  topInsetPx = RESPONSE_SPACER_TOP_INSET_PX,
}: ShouldHoldTopAnchorOnOverflowInput): boolean {
  if (initialOverflow || userOnlyTurn) {
    return true;
  }
  if (floatingComposerDock) {
    return false;
  }
  const safeCurrentDockHeight = Number.isFinite(currentDockHeight)
    ? Math.max(0, currentDockHeight)
    : 0;
  const safeBaselineDockHeight = Number.isFinite(baselineDockHeight)
    ? Math.max(0, baselineDockHeight)
    : 0;
  if (safeCurrentDockHeight <= safeBaselineDockHeight + 1) {
    return false;
  }
  const baselineUsableViewportHeight = computeUsableViewportHeight({
    viewportHeight,
    stickyDockHeight: safeBaselineDockHeight,
    floatingComposerDock: false,
  });
  return (
    computeTargetResponseSpacerHeight({
      usableViewportHeight: baselineUsableViewportHeight,
      liveUnitHeight,
      topInsetPx,
    }) > 0
  );
}

/**
 * 视口或底部输入区尺寸变化时收敛剩余 spacer，避免窗口变矮后残留多余空白；
 * 视口变高时不主动回弹放大已消耗的留白。
 */
export function reconcileResponseSpacerOnViewportResize({
  spacerHeight,
  usableViewportHeight,
  liveUnitHeight,
  topInsetPx = RESPONSE_SPACER_TOP_INSET_PX,
}: ReconcileResponseSpacerOnViewportResizeInput): number {
  const safeSpacerHeight = Number.isFinite(spacerHeight) ? Math.max(0, spacerHeight) : 0;
  if (safeSpacerHeight === 0) {
    return 0;
  }
  const maxSpacerHeight = computeTargetResponseSpacerHeight({
    usableViewportHeight,
    liveUnitHeight,
    topInsetPx,
  });
  return Math.min(safeSpacerHeight, maxSpacerHeight);
}

/**
 * 判定本次提交类型是否会向当前时间线追加可置顶的新轮次。
 * 仅普通消息（sendText）与新目标命令（sendGoalCommand）登记置顶意图；
 * 旁路会话、压缩、恢复目标及无效命令等控制路径不得登记令牌。
 */
export function shouldArmTopAnchorForSubmissionKind(kind: string): boolean {
  return kind === "sendText" || kind === "sendGoalCommand";
}

/**
 * 命令确认非 accepted（含 noop 与 rejected）时撤销已登记的待置顶令牌，避免挂起泄漏。
 */
export function shouldCancelTopAnchorAfterCommandAck(status: string): boolean {
  return status !== "accepted";
}

/**
 * 处理 sendQueuedNow 命令 Promise 的结算结果：非 accepted ACK 或 Promise 拒绝时
 * 撤销已登记的待置顶令牌并上报 warning，避免过期焦点令牌遗留。
 */
export function settleSendQueuedNowAck(options: {
  ack: Promise<{ status: string; reasonCode?: string | null }>;
  anchorToken: number;
  cancelTopAnchor: (token: number) => void;
  onWarn: (message: string, details?: { error: string }) => void;
}): Promise<void> {
  return options.ack
    .then((result) => {
      if (shouldCancelTopAnchorAfterCommandAck(result.status)) {
        if (options.anchorToken > 0) options.cancelTopAnchor(options.anchorToken);
        if (result.status !== "noop") {
          options.onWarn(
            `[v4-pane] sendQueuedNow 被拒绝: ${result.status} ${result.reasonCode ?? ""}`,
          );
        }
      }
    })
    .catch((error: unknown) => {
      if (options.anchorToken > 0) options.cancelTopAnchor(options.anchorToken);
      options.onWarn("[v4-pane] sendQueuedNow 提交失败", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
}

/**
 * 判定编辑重发返回值是否属于不会替换当前时间线轮次的分支，命中时必须撤销待置顶令牌。
 */
export function shouldCancelTopAnchorForEditResult(result?: {
  type?: string;
  replacementKind?: string | null;
}): boolean {
  if (!result) return false;
  if (result.type === "createSelectionSideSession") return true;
  if (result.type === "editUserQuery" && result.replacementKind) {
    return !shouldArmTopAnchorForSubmissionKind(result.replacementKind);
  }
  return false;
}
