import {
  zcodeWorkspaceUpdateTitleGenerationPreferencesParamsSchema,
  type ModelSelection,
} from "@zcode/shared";
import { parseParams, type ZCodeProtocolAgentServerContext } from "./server-types.js";

function cloneSelection(selection: ModelSelection): ModelSelection {
  return {
    providerId: selection.providerId,
    modelId: selection.modelId,
    ...(selection.options ? { options: { ...selection.options } } : {}),
  };
}

/**
 * 标题生成配置属于 App 全局偏好：协议层缓存供后续会话读取，同时更新常驻会话的
 * runtime.config.titleGeneration，避免新旧会话行为分裂。自动化会话显式关闭标题时保留原值。
 */
export async function updateTitleGenerationPreferences(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
) {
  const params = parseParams(zcodeWorkspaceUpdateTitleGenerationPreferencesParamsSchema, rawParams);
  const enabled = params.preferences.enabled;
  const modelSelection = params.preferences.modelSelection
    ? cloneSelection(params.preferences.modelSelection)
    : undefined;
  context.appRuntimePreferences.titleGenerationEnabled = enabled;
  context.appRuntimePreferences.titleGenerationModelSelection = modelSelection;

  let updatedSessionCount = 0;
  for (const record of context.sessions.values()) {
    if (record.titleGenerationExplicitlyDisabled) continue;
    if (!record.app.setTitleGenerationConfig) continue;
    record.app.setTitleGenerationConfig({
      enabled,
      ...(modelSelection ? { modelSelection: cloneSelection(modelSelection) } : {}),
    });
    record.titleGenerationEnabled = enabled;
    record.titleGenerationModelSelection = modelSelection;
    updatedSessionCount += 1;
  }

  return {
    workspace: params.workspace,
    enabled,
    updatedSessionCount,
  };
}
