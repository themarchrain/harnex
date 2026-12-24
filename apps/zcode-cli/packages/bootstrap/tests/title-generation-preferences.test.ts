import { describe, expect, it, vi } from "vitest";
import { zcodeWorkspaceUpdateTitleGenerationPreferencesResultSchema } from "@zcode/shared";
import { updateTitleGenerationPreferences } from "../src/zcode-protocol/title-generation-preferences.js";
import type { ZCodeProtocolAgentServerContext } from "../src/zcode-protocol/server-types.js";
import { createFakeApp } from "./helpers/fake-zcode-app.js";

const workspace = {
  workspacePath: "/workspace/app",
  workspaceKey: "/workspace/app",
};

describe("title generation runtime preferences", () => {
  it("updates resident apps and caches the selection while skipping explicitly disabled sessions", async () => {
    const normalSet = vi.fn();
    const disabledSet = vi.fn();
    const normalRecord = {
      app: createFakeApp(undefined, { setTitleGenerationConfig: normalSet }),
      titleGenerationEnabled: true,
      titleGenerationModelSelection: { providerId: "old", modelId: "old-model" },
    };
    const disabledRecord = {
      app: createFakeApp(undefined, { setTitleGenerationConfig: disabledSet }),
      titleGenerationEnabled: false,
      titleGenerationExplicitlyDisabled: true,
    };
    const context = {
      appRuntimePreferences: {
        askUserQuestionAutoResolutionEnabled: true,
        modelIoFullRetentionEnabled: false,
        offPeakToolEnabled: false,
        titleGenerationEnabled: true,
      },
      sessions: new Map([
        ["sess_normal", normalRecord],
        ["sess_disabled", disabledRecord],
      ]),
    } as unknown as ZCodeProtocolAgentServerContext;

    const cleared = zcodeWorkspaceUpdateTitleGenerationPreferencesResultSchema.parse(
      await updateTitleGenerationPreferences(context, {
        workspace,
        preferences: { enabled: true },
      }),
    );

    expect(cleared).toEqual({
      workspace,
      enabled: true,
      updatedSessionCount: 1,
    });
    expect(context.appRuntimePreferences).toMatchObject({
      titleGenerationEnabled: true,
      titleGenerationModelSelection: undefined,
    });
    expect(normalSet).toHaveBeenCalledWith({ enabled: true });
    expect(disabledSet).not.toHaveBeenCalled();
    expect(normalRecord.titleGenerationEnabled).toBe(true);
    expect(normalRecord.titleGenerationModelSelection).toBeUndefined();
    expect(disabledRecord.titleGenerationEnabled).toBe(false);

    const selection = {
      providerId: "title-provider",
      modelId: "title-model",
      options: { reasoningLevel: "low" },
    };
    const updated = zcodeWorkspaceUpdateTitleGenerationPreferencesResultSchema.parse(
      await updateTitleGenerationPreferences(context, {
        workspace,
        preferences: { enabled: true, modelSelection: selection },
      }),
    );

    expect(updated).toEqual({
      workspace,
      enabled: true,
      updatedSessionCount: 1,
    });
    expect(context.appRuntimePreferences).toMatchObject({
      titleGenerationEnabled: true,
      titleGenerationModelSelection: selection,
    });
    expect(normalSet).toHaveBeenLastCalledWith({
      enabled: true,
      modelSelection: selection,
    });
    expect(normalRecord.titleGenerationModelSelection).toEqual(selection);
    expect(disabledSet).not.toHaveBeenCalled();

    const disabled = zcodeWorkspaceUpdateTitleGenerationPreferencesResultSchema.parse(
      await updateTitleGenerationPreferences(context, {
        workspace,
        preferences: { enabled: false },
      }),
    );
    expect(disabled).toEqual({
      workspace,
      enabled: false,
      updatedSessionCount: 1,
    });
    expect(context.appRuntimePreferences).toMatchObject({
      titleGenerationEnabled: false,
      titleGenerationModelSelection: undefined,
    });
    expect(normalSet).toHaveBeenLastCalledWith({ enabled: false });
    expect(normalRecord.titleGenerationEnabled).toBe(false);
    expect(disabledRecord.titleGenerationEnabled).toBe(false);
  });
});
