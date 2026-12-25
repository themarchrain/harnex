import { describe, expect, it } from "vitest";
import type { ModelSelectionView } from "@zcode/services";
import type { ModelSelection } from "@zcode/shared";
import {
  buildSessionTitleModelSelectGroups,
  isUuidLikeProviderId,
  resolveSessionTitleModelSelectionPatch,
  resolveSessionTitleModelTriggerLabel,
  resolveSessionTitleReasoningLevelPatch,
  resolveSessionTitleReasoningLevels,
  resolveSessionTitleThoughtLevelState,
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
          config: {
            properties: { inputFormat: { supportsImage: false } },
            optionSpecs: { reasoningLevel: { values: ["low", "medium", "high"] } },
          },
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
          config: {
            properties: { inputFormat: { supportsImage: false } },
            optionSpecs: { reasoningLevel: { values: ["low"] } },
          },
        },
      ],
    },
    {
      providerId: "plain-provider",
      providerName: "Plain Provider",
      config: { api: { type: "openai-compatible" } },
      models: [
        {
          modelId: "plain-model",
          config: {
            properties: { inputFormat: { supportsImage: false } },
            optionSpecs: { reasoningLevel: { values: [] } },
          },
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
    expect(groups.map((group) => group.label)).toEqual([
      "Custom Provider",
      "自定义供应商",
      "Plain Provider",
    ]);
    expect(groups.flatMap((group) => group.items.map((item) => item.name))).toEqual([
      "custom-model",
      "team-model",
      "plain-model",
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

describe("session title settings reasoning level", () => {
  const modelGroups = buildSessionTitleModelSelectGroups(view, "自定义供应商");

  it("selects the lowest reasoning level and echoes it when choosing a concrete model", () => {
    const patch = resolveSessionTitleModelSelectionPatch(
      "custom:custom-provider:custom-model",
      view,
    );
    expect(patch).toEqual({
      sessionTitleGenerationModelSelection: {
        providerId: "custom-provider",
        modelId: "custom-model",
        options: { reasoningLevel: "low" },
      },
    });
    const selection = patch!.sessionTitleGenerationModelSelection;
    const state = resolveSessionTitleThoughtLevelState({
      selection,
      modelGroups,
      modelSelectionView: view,
      modelCatalogStatus: "ready",
    });
    expect(state.kind).toBe("supported");
    if (state.kind !== "supported") throw new Error("expected supported state");
    expect(state.option.currentValue).toBe("low");
    expect(state.option.options?.map((option) => option.value)).toEqual(["low", "medium", "high"]);

    const legacyState = resolveSessionTitleThoughtLevelState({
      selection: { providerId: "custom-provider", modelId: "custom-model" },
      modelGroups,
      modelSelectionView: view,
      modelCatalogStatus: "ready",
    });
    expect(legacyState.kind).toBe("supported");
    if (legacyState.kind === "supported") {
      expect(legacyState.option.currentValue).toBe("low");
    }
  });

  it("persists a manually changed reasoning level and reflects it back", () => {
    const patch = resolveSessionTitleReasoningLevelPatch(
      {
        providerId: "custom-provider",
        modelId: "custom-model",
        options: { reasoningLevel: "low" },
      },
      "high",
    );
    expect(patch).toEqual({
      sessionTitleGenerationModelSelection: {
        providerId: "custom-provider",
        modelId: "custom-model",
        options: { reasoningLevel: "high" },
      },
    });
    const state = resolveSessionTitleThoughtLevelState({
      selection: patch!.sessionTitleGenerationModelSelection,
      modelGroups,
      modelSelectionView: view,
      modelCatalogStatus: "ready",
    });
    expect(state.kind).toBe("supported");
    if (state.kind === "supported") {
      expect(state.option.currentValue).toBe("high");
    }
    expect(resolveSessionTitleReasoningLevelPatch(null, "high")).toBeNull();
    expect(
      resolveSessionTitleReasoningLevelPatch(patch!.sessionTitleGenerationModelSelection, " "),
    ).toBeNull();
  });

  it("clears the model selection and hides reasoning when switching back to follow session", () => {
    const patch = resolveSessionTitleModelSelectionPatch(SESSION_TITLE_FOLLOW_MODEL_VALUE, view);
    expect(patch).toEqual({ sessionTitleGenerationModelSelection: null });
    const state = resolveSessionTitleThoughtLevelState({
      selection: null,
      modelGroups,
      modelSelectionView: view,
      modelCatalogStatus: "ready",
    });
    expect(state).toEqual({ kind: "not-applicable" });
  });

  it("handles single-level and no-reasoning models", () => {
    expect(resolveSessionTitleReasoningLevels(view, "plain-provider", "plain-model")).toEqual([]);
    const singlePatch = resolveSessionTitleModelSelectionPatch(
      `custom:${uuidProviderId}:team-model`,
      view,
    );
    expect(singlePatch).toEqual({
      sessionTitleGenerationModelSelection: {
        providerId: uuidProviderId,
        modelId: "team-model",
        options: { reasoningLevel: "low" },
      },
    });
    const singleState = resolveSessionTitleThoughtLevelState({
      selection: singlePatch!.sessionTitleGenerationModelSelection,
      modelGroups,
      modelSelectionView: view,
      modelCatalogStatus: "ready",
    });
    expect(singleState.kind).toBe("supported");
    if (singleState.kind === "supported") {
      expect(singleState.option.currentValue).toBe("low");
      expect(singleState.option.options?.map((option) => option.value)).toEqual(["low"]);
    }

    const plainPatch = resolveSessionTitleModelSelectionPatch(
      "custom:plain-provider:plain-model",
      view,
    );
    expect(plainPatch).toEqual({
      sessionTitleGenerationModelSelection: {
        providerId: "plain-provider",
        modelId: "plain-model",
      },
    });
    const plainState = resolveSessionTitleThoughtLevelState({
      selection: plainPatch!.sessionTitleGenerationModelSelection,
      modelGroups,
      modelSelectionView: view,
      modelCatalogStatus: "ready",
    });
    expect(plainState).toEqual({ kind: "unsupported" });
  });
});
