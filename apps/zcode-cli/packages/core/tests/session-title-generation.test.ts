import { describe, expect, it } from "vitest";
import {
  SessionEventType,
  createSessionId,
  type ModelSelection,
  type SessionStorePort,
} from "@zcode/contracts";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { createTestSessionEventStore } from "./test-event-store.js";
import { createTestModelSelection } from "./test-model-selection.js";
import {
  createTestModelFactory,
  type TestModelExecutionObservation,
} from "./test-runtime-model.js";
import { createRecordingSubagentSessionStore } from "./subagent-test-store.js";
import type { AgentRuntimeInternal } from "../src/runtime/internal.js";

const MAIN_SELECTION = createTestModelSelection("main-provider/main-model", {});
const TITLE_SELECTION: ModelSelection = { providerId: "title-provider", modelId: "title-model" };

function isTitleGeneration(observation: TestModelExecutionObservation): boolean {
  return observation.invocationContext?.modelCall?.operation === "session_title_generation";
}

function createTitleSessionStore(): SessionStorePort {
  const base = createRecordingSubagentSessionStore();
  return {
    ...base,
    async updateSession(input) {
      const current = await base.getSession(input.id);
      if (!current) throw new Error(`Session not found: ${input.id}`);
      if (
        input.title !== undefined &&
        input.expectedTitleSources &&
        !input.expectedTitleSources.includes(current.titleSource ?? "first_input")
      ) {
        return current;
      }
      return base.updateSession(input);
    },
  } as SessionStorePort;
}

function createTitleRuntime(
  sessionId: string,
  options: {
    titleGeneration?: {
      enabled?: boolean;
      modelSelection?: ModelSelection;
      timeoutMs?: number;
    };
    mainSelection?: ModelSelection;
    reasoningLevels?: readonly string[] | null;
    generateText: (
      request: Parameters<Parameters<typeof createTestModelFactory>[0]["generateText"]>[0],
      observation: TestModelExecutionObservation,
    ) => Promise<{
      finishReason: "stop";
      text: string;
      usage: { inputTokens: number; outputTokens: number; totalTokens: number };
    }>;
    store?: SessionStorePort;
  },
) {
  const store = options.store ?? createTitleSessionStore();
  const eventStore = createTestSessionEventStore();
  const runtime = createTestAgentRuntime(
    createSessionId(sessionId),
    {
      mode: "plan",
      modelSelection: createTestModelSelection(options.mainSelection ?? MAIN_SELECTION),
      titleGeneration: options.titleGeneration ?? { timeoutMs: 1_000 },
      workingDirectory: "/workspace",
    },
    {
      eventStore,
      sessionStore: store,
      modelFactory: createTestModelFactory({
        generateText: options.generateText,
        ...(options.reasoningLevels !== undefined
          ? { reasoningLevels: options.reasoningLevels }
          : {}),
      } as never),
    },
  );
  return { eventStore, runtime, store };
}

async function waitFor(predicate: () => boolean | Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await predicate()) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 5));
  }
  expect(await predicate()).toBe(true);
}

async function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  await new Promise<void>((resolveAbort) => {
    signal.addEventListener("abort", () => resolveAbort(), { once: true });
  });
}

describe("session title generation concurrency and retry policy", () => {
  it("starts title generation immediately after persisting the first message without waiting for the main turn", async () => {
    const mainStarted = Promise.withResolvers<void>();
    const mainRelease = Promise.withResolvers<void>();
    const requests: string[] = [];
    const { runtime, store } = createTitleRuntime("title-immediate-concurrent", {
      generateText: async (_request, observation) => {
        const operation = observation.invocationContext?.modelCall?.operation ?? "none";
        requests.push(operation);
        if (operation === "session_title_generation") {
          return {
            finishReason: "stop",
            text: '{"title":"Concurrent title"}',
            usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
          };
        }
        mainStarted.resolve();
        await mainRelease.promise;
        return {
          finishReason: "stop",
          text: "main done",
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        };
      },
    });

    let turnSettled = false;
    const pendingTurn = runtime
      .executeTurn("please explain the concurrent title generation flow")
      .finally(() => {
        turnSettled = true;
      });
    try {
      await mainStarted.promise;
      await waitFor(
        async () => (await store.getSession(runtime.sessionId))?.title === "Concurrent title",
      );
      expect(requests).toEqual(["session_title_generation", "agent_step"]);
      expect(turnSettled).toBe(false);
      expect(await store.getSession(runtime.sessionId)).toMatchObject({
        title: "Concurrent title",
        titleSource: "generated",
      });
    } finally {
      mainRelease.resolve();
    }
    await pendingTurn;
  });

  it("keeps an already issued title request and persists it after the main turn is cancelled", async () => {
    const controller = new AbortController();
    const mainStarted = Promise.withResolvers<void>();
    const titleStarted = Promise.withResolvers<void>();
    const titleRelease = Promise.withResolvers<void>();
    const { runtime, store } = createTitleRuntime("title-main-cancelled", {
      generateText: async (request, observation) => {
        if (isTitleGeneration(observation)) {
          titleStarted.resolve();
          await titleRelease.promise;
          return {
            finishReason: "stop",
            text: '{"title":"Survives cancellation"}',
            usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
          };
        }
        mainStarted.resolve();
        await waitForAbort(request.abortSignal!);
        throw request.abortSignal!.reason ?? new Error("main turn cancelled");
      },
    });

    const pendingTurn = runtime.executeTurn(
      "explain why the title request survives main turn cancellation",
      undefined,
      { abortSignal: controller.signal },
    );
    await mainStarted.promise;
    await titleStarted.promise;
    controller.abort(new Error("test cancelled"));
    await expect(pendingTurn).rejects.toBeDefined();
    titleRelease.resolve();
    await waitFor(
      async () => (await store.getSession(runtime.sessionId))?.title === "Survives cancellation",
    );
    expect((await store.getSession(runtime.sessionId))?.titleSource).toBe("generated");
  });

  it("never overwrites a manual rename that happens while title generation is in flight", async () => {
    const titleStarted = Promise.withResolvers<void>();
    const titleRelease = Promise.withResolvers<void>();
    const { runtime, eventStore, store } = createTitleRuntime("title-manual-rename-race", {
      generateText: async (_request, observation) => {
        if (isTitleGeneration(observation)) {
          titleStarted.resolve();
          await titleRelease.promise;
          return {
            finishReason: "stop",
            text: '{"title":"Stale generated title"}',
            usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
          };
        }
        return {
          finishReason: "stop",
          text: "main done",
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        };
      },
    });

    const pendingTurn = runtime.executeTurn("explain the manual rename protection behavior");
    await titleStarted.promise;
    await runtime.setCustomSessionTitle({
      title: "Manual title",
      traceContext: runtime.rootTraceContext,
    });
    titleRelease.resolve();
    await pendingTurn;
    await waitFor(() => !runtime.hasResidencyBlockingWork());

    const session = await store.getSession(runtime.sessionId);
    expect(session).toMatchObject({ title: "Manual title", titleSource: "custom" });
    const events = await eventStore.getEvents(runtime.sessionId);
    expect(
      events.some(
        (event) =>
          event.type === SessionEventType.SessionTitleUpdated &&
          (event.payload as { source?: string }).source === "generated",
      ),
    ).toBe(false);
  });

  it("skips a short first input and self-heals on the second turn", async () => {
    const titleRequests: string[] = [];
    const { runtime, store } = createTitleRuntime("title-short-input-heal", {
      generateText: async (_request, observation) => {
        if (isTitleGeneration(observation)) {
          titleRequests.push(observation.invocationContext?.modelCall?.operation ?? "title");
          return {
            finishReason: "stop",
            text: '{"title":"Billing workflow overview"}',
            usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
          };
        }
        return {
          finishReason: "stop",
          text: "main done",
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        };
      },
    });

    await runtime.executeTurn("hi");
    await waitFor(() => !runtime.hasResidencyBlockingWork());
    expect(await store.getSession(runtime.sessionId)).toMatchObject({
      title: "hi",
      titleSource: "first_input",
    });
    expect(titleRequests).toHaveLength(0);

    await runtime.executeTurn("please explain the complete billing workflow for this project");
    await waitFor(
      async () => (await store.getSession(runtime.sessionId))?.titleSource === "generated",
    );
    expect(titleRequests).toHaveLength(1);
    expect(await store.getSession(runtime.sessionId)).toMatchObject({
      title: "Billing workflow overview",
      titleSource: "generated",
    });
  });

  it("self-heals a failed attempt on a later turn instead of locking the session", async () => {
    let titleAttempts = 0;
    const { runtime, store } = createTitleRuntime("title-failure-heal", {
      generateText: async (_request, observation) => {
        if (isTitleGeneration(observation)) {
          titleAttempts += 1;
          if (titleAttempts === 1) {
            throw Object.assign(new Error("model not found"), { code: "model_not_found" });
          }
          return {
            finishReason: "stop",
            text: '{"title":"Recovered on later turn"}',
            usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
          };
        }
        return {
          finishReason: "stop",
          text: "main done",
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        };
      },
    });

    await runtime.executeTurn("explain why a failed title generation can retry later");
    await waitFor(() => !runtime.hasResidencyBlockingWork());
    expect(await store.getSession(runtime.sessionId)).toMatchObject({
      titleSource: "first_input",
    });
    expect(titleAttempts).toBe(1);

    await runtime.executeTurn("send another detailed message to trigger title self healing");
    await waitFor(
      async () => (await store.getSession(runtime.sessionId))?.title === "Recovered on later turn",
    );
    expect(titleAttempts).toBe(2);
    expect((await store.getSession(runtime.sessionId))?.titleSource).toBe("generated");
  });

  it("skips title generation silently when the toggle is disabled and applies live config updates", async () => {
    const requests: Array<string | undefined> = [];
    const { runtime, store } = createTitleRuntime("title-toggle-disabled", {
      titleGeneration: { enabled: false, timeoutMs: 1_000 },
      generateText: async (_request, observation) => {
        requests.push(observation.invocationContext?.modelCall?.operation);
        if (isTitleGeneration(observation)) {
          return {
            finishReason: "stop",
            text: '{"title":"Enabled later"}',
            usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
          };
        }
        return {
          finishReason: "stop",
          text: "main done",
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        };
      },
    });

    await runtime.executeTurn("explain why disabled title generation must stay silent");
    await waitFor(() => !runtime.hasResidencyBlockingWork());
    expect(requests).toEqual(["agent_step"]);
    expect(await store.getSession(runtime.sessionId)).toMatchObject({
      titleSource: "first_input",
    });

    runtime.setTitleGenerationConfig({ enabled: true });
    await runtime.executeTurn("enable title generation for the next detailed message");
    await waitFor(
      async () => (await store.getSession(runtime.sessionId))?.title === "Enabled later",
    );
    expect(requests).toContain("session_title_generation");
  });

  it("updates runtime title config while preserving timeout and clearing or replacing the model selection", () => {
    const { runtime } = createTitleRuntime("title-config-live-update", {
      titleGeneration: {
        enabled: true,
        modelSelection: TITLE_SELECTION,
        timeoutMs: 12_345,
      },
      generateText: async () => ({
        finishReason: "stop",
        text: "done",
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
      }),
    });
    const internal = runtime as unknown as AgentRuntimeInternal;
    expect(internal.config.titleGeneration).toEqual({
      enabled: true,
      modelSelection: TITLE_SELECTION,
      timeoutMs: 12_345,
    });

    runtime.setTitleGenerationConfig({ enabled: true });
    expect(internal.config.titleGeneration).toEqual({
      enabled: true,
      timeoutMs: 12_345,
    });

    const replacement: ModelSelection = {
      providerId: "next-provider",
      modelId: "next-model",
      options: { reasoningLevel: "low" },
    };
    runtime.setTitleGenerationConfig({ enabled: false, modelSelection: replacement });
    expect(internal.config.titleGeneration).toEqual({
      enabled: false,
      modelSelection: replacement,
      timeoutMs: 12_345,
    });
  });

  it.each([
    ["model_not_found", { code: "model_not_found" }],
    ["provider_not_configured", { code: "provider_not_configured" }],
    ["http_401", { statusCode: 401 }],
    ["http_403", { statusCode: 403 }],
    ["http_404", { statusCode: 404 }],
  ])(
    "falls back immediately with zero primary retries on hard failure %s",
    async (_label, errorShape) => {
      const titleCalls: Array<{ providerId: string; modelId: string }> = [];
      const { runtime, store } = createTitleRuntime("title-hard-error-fallback", {
        titleGeneration: { modelSelection: TITLE_SELECTION, timeoutMs: 1_000 },
        generateText: async (_request, observation) => {
          if (isTitleGeneration(observation)) {
            titleCalls.push({
              providerId: String(observation.model.providerId),
              modelId: String(observation.model.modelId),
            });
            if (String(observation.model.providerId) === TITLE_SELECTION.providerId) {
              throw Object.assign(new Error("title model unavailable"), errorShape);
            }
            return {
              finishReason: "stop",
              text: '{"title":"Fallback generated title"}',
              usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
            };
          }
          return {
            finishReason: "stop",
            text: "main done",
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          };
        },
      });

      await runtime.executeTurn("explain the hard error fallback behavior for title generation");
      await waitFor(
        async () =>
          (await store.getSession(runtime.sessionId))?.title === "Fallback generated title",
      );
      expect(titleCalls).toEqual([
        { providerId: TITLE_SELECTION.providerId, modelId: TITLE_SELECTION.modelId },
        { providerId: MAIN_SELECTION.providerId, modelId: MAIN_SELECTION.modelId },
      ]);
    },
  );

  it.each([
    ["rate_limited_429", { statusCode: 429 }],
    ["server_error_503", { statusCode: 503 }],
    ["timeout", { code: "model_request_timeout" }],
    ["network_reset", { code: "ECONNRESET" }],
  ])(
    "limits transient retries to three total primary attempts before fallback for %s",
    async (_label, errorShape) => {
      const titleCalls: Array<{
        providerId: string;
        modelId: string;
        retryBudget: string | undefined;
      }> = [];
      const { runtime, store } = createTitleRuntime("title-transient-error-fallback", {
        titleGeneration: { modelSelection: TITLE_SELECTION, timeoutMs: 1_000 },
        generateText: async (_request, observation) => {
          if (isTitleGeneration(observation)) {
            titleCalls.push({
              providerId: String(observation.model.providerId),
              modelId: String(observation.model.modelId),
              retryBudget: observation.invocationContext?.modelRetryBudget,
            });
            if (String(observation.model.providerId) === TITLE_SELECTION.providerId) {
              throw Object.assign(new Error("transient title failure"), errorShape);
            }
            return {
              finishReason: "stop",
              text: '{"title":"Transient fallback title"}',
              usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
            };
          }
          return {
            finishReason: "stop",
            text: "main done",
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          };
        },
      });

      await runtime.executeTurn("explain how transient title failures are retried and degraded");
      await waitFor(
        async () =>
          (await store.getSession(runtime.sessionId))?.title === "Transient fallback title",
      );
      expect(titleCalls).toHaveLength(4);
      expect(
        titleCalls.filter((call) => call.providerId === TITLE_SELECTION.providerId),
      ).toHaveLength(3);
      expect(titleCalls.at(-1)).toMatchObject({
        providerId: MAIN_SELECTION.providerId,
        modelId: MAIN_SELECTION.modelId,
      });
      expect(titleCalls.every((call) => call.retryBudget === "single-attempt")).toBe(true);
    },
  );

  it("treats a per-attempt timeout as transient, retries three times, then falls back", async () => {
    const titleCalls: Array<{ providerId: string; attemptAborted: boolean }> = [];
    const { runtime, store } = createTitleRuntime("title-timeout-fallback", {
      titleGeneration: { modelSelection: TITLE_SELECTION, timeoutMs: 25 },
      generateText: async (request, observation) => {
        if (isTitleGeneration(observation)) {
          const providerId = String(observation.model.providerId);
          if (providerId === TITLE_SELECTION.providerId) {
            titleCalls.push({ providerId, attemptAborted: false });
            await new Promise<void>((_, reject) => {
              const signal = request.abortSignal;
              if (!signal) {
                reject(new Error("missing title abort signal"));
                return;
              }
              signal.addEventListener(
                "abort",
                () => {
                  titleCalls[titleCalls.length - 1]!.attemptAborted = signal.aborted;
                  reject(signal.reason ?? new Error("title request timed out"));
                },
                { once: true },
              );
            });
          }
          titleCalls.push({ providerId, attemptAborted: false });
          return {
            finishReason: "stop",
            text: '{"title":"Timeout fallback title"}',
            usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
          };
        }
        return {
          finishReason: "stop",
          text: "main done",
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        };
      },
    });

    await runtime.executeTurn("explain how title request timeouts retry and fall back safely");
    await waitFor(
      async () => (await store.getSession(runtime.sessionId))?.title === "Timeout fallback title",
    );
    const primaryCalls = titleCalls.filter(
      (call) => call.providerId === TITLE_SELECTION.providerId,
    );
    expect(primaryCalls).toHaveLength(3);
    expect(primaryCalls.every((call) => call.attemptAborted)).toBe(true);
    expect(titleCalls.at(-1)).toEqual({
      providerId: MAIN_SELECTION.providerId,
      attemptAborted: false,
    });
  });

  it("dedupes fallback when title model equals session model and self-heals on the next turn", async () => {
    const titleCalls: Array<{ providerId: string; modelId: string }> = [];
    let succeed = false;
    const { runtime, store } = createTitleRuntime("title-same-model-dedupe", {
      titleGeneration: {
        modelSelection: {
          providerId: MAIN_SELECTION.providerId,
          modelId: MAIN_SELECTION.modelId,
          options: { reasoningLevel: "low" },
        },
        timeoutMs: 1_000,
      },
      generateText: async (_request, observation) => {
        if (isTitleGeneration(observation)) {
          titleCalls.push({
            providerId: String(observation.model.providerId),
            modelId: String(observation.model.modelId),
          });
          if (!succeed) {
            throw Object.assign(new Error("title model unavailable"), {
              code: "model_not_found",
            });
          }
          return {
            finishReason: "stop",
            text: '{"title":"Same model later title"}',
            usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
          };
        }
        return {
          finishReason: "stop",
          text: "main done",
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        };
      },
    });

    await runtime.executeTurn("explain the same model dedupe behavior for title generation");
    await waitFor(() => !runtime.hasResidencyBlockingWork());
    expect(titleCalls).toEqual([
      { providerId: MAIN_SELECTION.providerId, modelId: MAIN_SELECTION.modelId },
    ]);
    expect((await store.getSession(runtime.sessionId))?.titleSource).toBe("first_input");

    succeed = true;
    await runtime.executeTurn("send another long message so the title can self heal");
    await waitFor(
      async () => (await store.getSession(runtime.sessionId))?.title === "Same model later title",
    );
    expect(titleCalls).toHaveLength(2);
  });

  it("rejects a concurrent title start while another title generation is in flight", async () => {
    const titleStarted = Promise.withResolvers<void>();
    const titleRelease = Promise.withResolvers<void>();
    let titleRequests = 0;
    const { runtime, store } = createTitleRuntime("title-inflight-mutex", {
      generateText: async (_request, observation) => {
        if (isTitleGeneration(observation)) {
          titleRequests += 1;
          titleStarted.resolve();
          await titleRelease.promise;
          return {
            finishReason: "stop",
            text: '{"title":"Mutex protected title"}',
            usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
          };
        }
        return {
          finishReason: "stop",
          text: "main done",
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        };
      },
    });
    const internal = runtime as unknown as AgentRuntimeInternal;

    const pendingTurn = runtime.executeTurn("explain the in-flight title generation mutex");
    await titleStarted.promise;
    expect(internal.sessionTitleGenerationInFlight).toBe(true);
    runtime.maybeStartSessionTitleGenerationFromExternalInput(
      "another long message while the title request is still running",
    );
    await new Promise((resolveWait) => setTimeout(resolveWait, 20));
    expect(titleRequests).toBe(1);
    expect(internal.sessionTitleGenerationInFlight).toBe(true);
    titleRelease.resolve();
    await pendingTurn;
    await waitFor(
      async () => (await store.getSession(runtime.sessionId))?.title === "Mutex protected title",
    );
    await waitFor(() => !runtime.hasResidencyBlockingWork());
    expect(internal.sessionTitleGenerationInFlight).toBe(false);
  });
});

describe("session title model reasoning level", () => {
  it("passes an explicit title model reasoning level and keeps the auxiliary output cap", async () => {
    const titleRequests: Array<{
      providerId: string;
      reasoningLevel: string | undefined;
      maxOutputTokens: number | undefined;
    }> = [];
    const { runtime, store } = createTitleRuntime("title-explicit-reasoning", {
      titleGeneration: {
        modelSelection: {
          providerId: "title-provider",
          modelId: "title-model",
          options: { reasoningLevel: "high" },
        },
        timeoutMs: 1_000,
      },
      reasoningLevels: ["low", "medium", "high"],
      generateText: async (_request, observation) => {
        if (isTitleGeneration(observation)) {
          titleRequests.push({
            providerId: String(observation.model.providerId),
            reasoningLevel: observation.model.options.reasoningLevel,
            maxOutputTokens: observation.model.options.maxOutputTokens,
          });
          return {
            finishReason: "stop",
            text: '{"title":"Explicit reasoning title"}',
            usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
          };
        }
        return {
          finishReason: "stop",
          text: "main done",
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        };
      },
    });

    await runtime.executeTurn("explain how the explicit title reasoning level reaches the model");
    await waitFor(
      async () => (await store.getSession(runtime.sessionId))?.title === "Explicit reasoning title",
    );
    expect(titleRequests).toEqual([
      {
        providerId: "title-provider",
        reasoningLevel: "high",
        maxOutputTokens: 5_000,
      },
    ]);
  });

  it.each([
    ["absent", undefined],
    ["unsupported", "ultra"],
  ])(
    "uses the lowest supported reasoning level when the explicit option is %s",
    async (label, reasoningLevel) => {
      const titleRequests: Array<string | undefined> = [];
      const { runtime, store } = createTitleRuntime(`title-lowest-reasoning-${label}`, {
        titleGeneration: {
          modelSelection: {
            providerId: "title-provider",
            modelId: "title-model",
            ...(reasoningLevel ? { options: { reasoningLevel } } : {}),
          },
          timeoutMs: 1_000,
        },
        reasoningLevels: ["minimal", "low", "high"],
        generateText: async (_request, observation) => {
          if (isTitleGeneration(observation)) {
            titleRequests.push(observation.model.options.reasoningLevel);
            return {
              finishReason: "stop",
              text: '{"title":"Lowest reasoning title"}',
              usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
            };
          }
          return {
            finishReason: "stop",
            text: "main done",
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          };
        },
      });

      await runtime.executeTurn("explain how the lowest title reasoning level is selected");
      await waitFor(
        async () => (await store.getSession(runtime.sessionId))?.title === "Lowest reasoning title",
      );
      expect(titleRequests).toEqual(["minimal"]);
    },
  );

  it("uses the lowest reasoning level when following the session model", async () => {
    const titleRequests: Array<string | undefined> = [];
    const { runtime, store } = createTitleRuntime("title-follow-lowest-reasoning", {
      mainSelection: createTestModelSelection(MAIN_SELECTION, { reasoningLevel: "high" }),
      titleGeneration: { timeoutMs: 1_000 },
      reasoningLevels: ["low", "high"],
      generateText: async (_request, observation) => {
        if (isTitleGeneration(observation)) {
          titleRequests.push(observation.model.options.reasoningLevel);
          return {
            finishReason: "stop",
            text: '{"title":"Follow session title"}',
            usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
          };
        }
        return {
          finishReason: "stop",
          text: "main done",
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        };
      },
    });

    await runtime.executeTurn("explain how following the session model picks the lowest level");
    await waitFor(
      async () => (await store.getSession(runtime.sessionId))?.title === "Follow session title",
    );
    expect(titleRequests).toEqual(["low"]);
  });

  it("uses the lowest reasoning level when falling back to the session main model", async () => {
    const titleRequests: Array<{ providerId: string; reasoningLevel: string | undefined }> = [];
    const { runtime, store } = createTitleRuntime("title-fallback-lowest-reasoning", {
      mainSelection: createTestModelSelection(MAIN_SELECTION, { reasoningLevel: "high" }),
      titleGeneration: {
        modelSelection: {
          providerId: "title-provider",
          modelId: "title-model",
          options: { reasoningLevel: "high" },
        },
        timeoutMs: 1_000,
      },
      reasoningLevels: ["low", "high"],
      generateText: async (_request, observation) => {
        if (isTitleGeneration(observation)) {
          const providerId = String(observation.model.providerId);
          titleRequests.push({
            providerId,
            reasoningLevel: observation.model.options.reasoningLevel,
          });
          if (providerId === "title-provider") {
            throw Object.assign(new Error("title model missing"), { code: "model_not_found" });
          }
          return {
            finishReason: "stop",
            text: '{"title":"Fallback lowest title"}',
            usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
          };
        }
        return {
          finishReason: "stop",
          text: "main done",
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        };
      },
    });

    await runtime.executeTurn("explain how fallback title generation picks the lowest level");
    await waitFor(
      async () => (await store.getSession(runtime.sessionId))?.title === "Fallback lowest title",
    );
    expect(titleRequests).toEqual([
      { providerId: "title-provider", reasoningLevel: "high" },
      { providerId: "main-provider", reasoningLevel: "low" },
    ]);
  });
});
