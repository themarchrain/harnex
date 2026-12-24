import { describe, expect, it } from "vitest";
import type { ModelSelectionView } from "@zcode/services";
import type { ModelSelection } from "@zcode/shared";
import {
  buildSessionTitleModelSelectGroups,
  isUuidLikeProviderId,
  resolveSessionTitleModelSelectionPatch,
  resolveSessionTitleModelTriggerLabel,
  SESSION_TITLE_FOLLOW_MODEL_VALUE,
} from "@/settings/SessionTitleSettings.js";

const uuidProviderId = "123e4567-e89b-42d3-a456-426614174000";

const view = {
  revision: 1,
  providers: [
    {
      providerId: "custom-provider",
      providerName: "Custom Provider",
      config: { api: { type: "openai-compatible" } },
      models: [
        {
          modelId: "custom-model",
          config: { properties: { inputFormat: { supportsImage: false } } },
        },
      ],
    },
    {
      providerId: uuidProviderId,
      providerName: uuidProviderId,
      config: { api: { type: "openai-compatible" } },
      models: [
        {
          modelId: "team-model",
          config: { properties: { inputFormat: { supportsImage: false } } },
        },
      ],
    },
  ],
} as unknown as ModelSelectionView;

describe("session title settings model picker", () => {
  it("detects internal UUID-like provider ids", () => {
    expect(isUuidLikeProviderId(uuidProviderId)).toBe(true);
    expect(isUuidLikeProviderId("123E4567-E89B-42D3-A456-426614174000")).toBe(true);
    expect(isUuidLikeProviderId("123e4567e89b42d3a456426614174000")).toBe(true);
    expect(isUuidLikeProviderId("custom-provider")).toBe(false);
  });

  it("lists all configured models and hides UUID-like provider labels", () => {
    const groups = buildSessionTitleModelSelectGroups(view, "自定义供应商");
    expect(groups.map((group) => group.label)).toEqual(["Custom Provider", "自定义供应商"]);
    expect(groups.flatMap((group) => group.items.map((item) => item.name))).toEqual([
      "custom-model",
      "team-model",
    ]);
    expect(
      groups.flatMap((group) => group.items).every((item) => !item.value.includes("team-model/")),
    ).toBe(true);
  });

  it("builds labels with the follow-session default and without exposing UUID provider ids", () => {
    const groups = buildSessionTitleModelSelectGroups(view, "自定义供应商");
    expect(resolveSessionTitleModelTriggerLabel(null, groups, "跟随当前会话模型（默认）")).toBe(
      "跟随当前会话模型（默认）",
    );
    const customSelection: ModelSelection = {
      providerId: "custom-provider",
      modelId: "custom-model",
    };
    expect(
      resolveSessionTitleModelTriggerLabel(customSelection, groups, "跟随当前会话模型（默认）"),
    ).toBe("Custom Provider/custom-model");
    const hiddenSelection: ModelSelection = {
      providerId: uuidProviderId,
      modelId: "team-model",
    };
    const hiddenLabel = resolveSessionTitleModelTriggerLabel(
      hiddenSelection,
      groups,
      "跟随当前会话模型（默认）",
    );
    expect(hiddenLabel).toBe("自定义供应商/team-model");
    expect(hiddenLabel).not.toContain(uuidProviderId);
  });

  it("maps follow-session and explicit model picker values to persisted settings patches", () => {
    expect(resolveSessionTitleModelSelectionPatch(SESSION_TITLE_FOLLOW_MODEL_VALUE)).toEqual({
      sessionTitleGenerationModelSelection: null,
    });
    expect(resolveSessionTitleModelSelectionPatch("custom:custom-provider:custom-model")).toEqual({
      sessionTitleGenerationModelSelection: {
        providerId: "custom-provider",
        modelId: "custom-model",
      },
    });
    expect(resolveSessionTitleModelSelectionPatch("custom:custom-provider")).toBeNull();
  });
});
