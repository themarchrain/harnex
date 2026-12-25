export const CONVERSATION_CONTENT_WIDTH_CLASS_NAME = "harnex-conversation-width";

export function getConversationContentWidthClassName(params: {
  centeredEmptyLayout: boolean;
}): string {
  // 草稿空态与会话态共用同一阅读宽度变量，避免发出首条消息时水平跳变。
  void params;
  return CONVERSATION_CONTENT_WIDTH_CLASS_NAME;
}
