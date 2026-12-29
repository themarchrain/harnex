// 发送后用户消息置顶与 AI 回复区留白的纯高度计算（无 DOM/React 依赖）。

/** 置顶后用户消息顶部相对对话区可视顶部的呼吸间距（px）。 */
export const RESPONSE_SPACER_TOP_INSET_PX = 20;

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
