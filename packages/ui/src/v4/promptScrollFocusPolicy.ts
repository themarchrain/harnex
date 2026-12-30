import type { InputRouting } from "@zcode/shared/zcode-protocol-v4";
import type { ConversationComposerSendOptions } from "@/v4/ConversationComposer.js";

export interface PromptScrollFocusPolicyInput {
  draftMode: boolean;
  inputRoutingMode: InputRouting["mode"] | null;
  requestedDelivery?: ConversationComposerSendOptions["requestedDelivery"];
  heldQueueDisposition?: ConversationComposerSendOptions["heldQueueDisposition"];
}

/**
 * 新 prompt 只有真正走立即发送路径时才聚焦时间线底部或触发置顶。
 * 原因：显式 requestedDelivery 优先反映本次发送意图（queue/guide 不抢阅读位置，startNow 立即聚焦）；
 * 未指定 requestedDelivery 时，held choice 的显式 disposition 会立即 startNow，其余按路由模式裁决。
 */
export function shouldFocusTimelineAfterComposerSend(input: PromptScrollFocusPolicyInput): boolean {
  if (input.draftMode) return true;
  if (input.requestedDelivery !== undefined) return input.requestedDelivery === "startNow";
  if (input.heldQueueDisposition) return true;
  return input.inputRoutingMode === "startNow";
}

/**
 * 判定本次发送是否属于进行中轮次内的引导消息（guide）。
 * 引导消息不触发置顶与回复留白，仅在气泡未完整落入可视区时执行纯滚动。
 */
export function shouldRevealGuideAfterComposerSend(input: PromptScrollFocusPolicyInput): boolean {
  if (input.draftMode) return false;
  if (input.requestedDelivery !== undefined) return input.requestedDelivery === "guide";
  if (input.heldQueueDisposition) return false;
  return input.inputRoutingMode === "guide";
}
