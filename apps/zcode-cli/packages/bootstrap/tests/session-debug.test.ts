import { describe, expect, it, vi } from "vitest";
import {
  SESSION_ENTRY_LATEST_TURN_METRICS,
  SessionEventType,
  createSessionEvent,
  latestTurnMetricsEntryId,
  type SessionEvent,
} from "@zcode/contracts";
import { sessionDebugSnapshotSchema } from "@zcode/shared";
import {
  observeSessionDebug,
  readSessionDebug,
  querySessionDebug,
} from "../src/zcode-protocol/session-debug.js";
import { onSessionEvent } from "../src/zcode-protocol/server-operations.js";

const record = () => ({ app: { sessionId: "session-1" } });
function event(id: number, overrides: Record<string, unknown> = {}): SessionEvent {
  return {
    id: `event-${id}`,
    sessionId: "session-1",
    traceId: "trace-1",
    turnId: "turn-1",
    sequenceNumber: id,
    timestamp: new Date(10_000),
    type: SessionEventType.ModelNetworkStatus,
    payload: {
      type: "model_request_completed",
      requestId: `request-${id}`,
      querySource: "main_turn",
      providerId: "provider",
      modelId: "model",
      transport: "sse",
      attempt: 1,
      maxAttempts: 3,
      timestamp: new Date(10_000).toISOString(),
      durationMs: 5000,
      timeToFirstContentMs: 2000,
      usage: { inputTokens: 1000, outputTokens: 120, cacheReadTokens: 800, reasoningTokens: 20 },
      requestHeaders: { authorization: "[redacted]" },
      responseHeaders: { "x-request-id": "upstream" },
      ...overrides,
    },
  } as SessionEvent;
}

describe("session debug observation", () => {
  it("collects without a legacy chat subscription and reads provider request TPS", () => {
    const target = record();
    onSessionEvent(
      { v4Gateway: { ingest: vi.fn() } } as never,
      target as never,
      event(1, { responseBody: "debug-body-must-not-be-forwarded" }),
    );
    const snapshot = sessionDebugSnapshotSchema.parse(readSessionDebug(target));
    expect(snapshot.rounds[0]).toMatchObject({
      tokensPerSecond: 40,
      timeToFirstContentMs: 2000,
      generationDurationMs: 3000,
      usage: { outputTokens: 120, reasoningTokens: 20 },
    });
    expect(snapshot.cache).toMatchObject({
      hitRateRequestCount: 1,
      totalInputTokens: 1000,
      totalCacheReadTokens: 800,
      hitRate: 0.8,
    });
    expect(snapshot.networkEntries[0]?.requestHeaders.authorization).toBe("[redacted]");
    expect(JSON.stringify(snapshot)).not.toContain("responseBody");
    expect(JSON.stringify(snapshot)).not.toContain("debug-body-must-not-be-forwarded");
  });

  it("deduplicates physical completions, excludes sidecars/failed attempts and isolates sessions", () => {
    const target = record();
    observeSessionDebug(target, event(1));
    observeSessionDebug(target, event(1));
    observeSessionDebug(target, event(2, { requestId: "request-1" }));
    observeSessionDebug(target, event(3, { querySource: "session_title" }));
    observeSessionDebug(
      target,
      event(4, { type: "model_request_failed", reason: "timeout", retryable: true }),
    );
    expect(readSessionDebug(target).rounds).toHaveLength(1);
    expect(readSessionDebug(target).cache?.hitRateRequestCount).toBe(1);
    expect(readSessionDebug(record()).rounds).toHaveLength(0);
    const child = { ...event(5), sessionId: "child" } as SessionEvent;
    observeSessionDebug(target, child);
    expect(readSessionDebug(target).rounds).toHaveLength(1);
  });

  it.each([undefined, 5000, 6000, Number.NaN])(
    "does not invent TPS for invalid first content time %s",
    (first) => {
      const target = record();
      observeSessionDebug(target, event(1, { timeToFirstContentMs: first }));
      expect(readSessionDebug(target).rounds[0]?.tokensPerSecond).toBeNull();
      expect(readSessionDebug(target).rounds[0]?.timeToFirstContentMs).toBe(
        typeof first === "number" && Number.isFinite(first) ? first : null,
      );
    },
  );

  it("keeps TTFT compatibility for snapshots without the optional field", () => {
    const legacy = {
      sessionId: "session-1",
      rounds: [
        {
          eventKey: "event-1",
          requestId: "request-1",
          requestIndex: 1,
          recordedAt: 10_000,
          usage: {},
          hitRate: null,
          generationDurationMs: 3000,
          tokensPerSecond: 40,
        },
      ],
      networkEntries: [],
      cache: null,
    };
    expect(
      sessionDebugSnapshotSchema.parse(legacy).rounds[0]?.timeToFirstContentMs,
    ).toBeUndefined();
  });

  it("querying cannot resume a cold session or alter activity", async () => {
    const target = { ...record(), updatedAt: 123 };
    const context = { sessions: new Map([["session-1", target]]), deps: {} };
    expect((await querySessionDebug(context as never, { sessionId: "session-1" })).rounds).toEqual(
      [],
    );
    expect(target.updatedAt).toBe(123);
    await expect(querySessionDebug(context as never, { sessionId: "cold" })).rejects.toThrow(
      "Session is not active",
    );
    expect(context.sessions.size).toBe(1);
  });

  it("keeps zero output but never adds reasoning to the TPS numerator", () => {
    const target = record();
    observeSessionDebug(target, event(1, { usage: { outputTokens: 0, reasoningTokens: 100 } }));
    expect(readSessionDebug(target).rounds[0]?.tokensPerSecond).toBe(0);
    observeSessionDebug(target, event(2, { usage: {} }));
    expect(readSessionDebug(target).rounds[1]?.tokensPerSecond).toBeNull();
  });

  it("keeps bounded rows while preserving the observation aggregate", () => {
    const target = record();
    for (let i = 1; i <= 250; i++) observeSessionDebug(target, event(i));
    expect(readSessionDebug(target).rounds).toHaveLength(200);
    expect(readSessionDebug(target).networkEntries).toHaveLength(100);
    expect(readSessionDebug(target).cache?.hitRateRequestCount).toBe(250);
    expect(readSessionDebug(target).rounds[0]?.requestIndex).toBe(51);
  });
});

function persistedMetricsEntry(data: unknown, sessionId = "session-1") {
  return {
    id: latestTurnMetricsEntryId(sessionId),
    sessionID: sessionId,
    type: SESSION_ENTRY_LATEST_TURN_METRICS,
    time: { created: 1, updated: 1 },
    data,
  };
}

function coldContext(target: { app: { sessionId: string } }, data: unknown) {
  const sessionEntries = vi.fn(async () => [persistedMetricsEntry(data)]);
  const context = {
    sessions: new Map([[target.app.sessionId, target]]),
    deps: { sessionStore: { sessionEntries } },
    logger: { warn: vi.fn() },
  };
  return { context, sessionEntries };
}

describe("session debug persisted metrics", () => {
  it("cold restores a valid snapshot once and caches it across repeated queries", async () => {
    const target = record();
    const snapshot = {
      eventKey: "evt-cold",
      requestId: "req-cold",
      recordedAt: 123_456,
      tokensPerSecond: 68.4,
      timeToFirstContentMs: 1180,
      generationDurationMs: 8820,
      hitRate: 0.423,
    };
    const { context, sessionEntries } = coldContext(target, snapshot);
    const first = await querySessionDebug(context as never, { sessionId: "session-1" });
    expect(sessionEntries).toHaveBeenCalledTimes(1);
    expect(sessionEntries).toHaveBeenCalledWith({
      sessionID: "session-1",
      type: SESSION_ENTRY_LATEST_TURN_METRICS,
    });
    expect(sessionDebugSnapshotSchema.parse(first).rounds).toEqual([
      {
        eventKey: "evt-cold",
        requestId: "req-cold",
        requestIndex: 1,
        recordedAt: 123_456,
        usage: {},
        hitRate: 0.423,
        timeToFirstContentMs: 1180,
        generationDurationMs: 8820,
        tokensPerSecond: 68.4,
      },
    ]);
    const second = await querySessionDebug(context as never, { sessionId: "session-1" });
    expect(sessionEntries).toHaveBeenCalledTimes(1);
    expect(second.rounds).toEqual(first.rounds);
    expect(readSessionDebug(target).rounds).toEqual(first.rounds);
  });

  it("ignores tombstones and malformed snapshots without querying again", async () => {
    for (const data of [
      {
        tokensPerSecond: null,
        timeToFirstContentMs: null,
        generationDurationMs: null,
        hitRate: null,
      },
      { eventKey: "evt-only" },
      {
        eventKey: "evt-empty",
        requestId: "req-empty",
        recordedAt: 1,
        tokensPerSecond: null,
        timeToFirstContentMs: null,
        generationDurationMs: null,
        hitRate: null,
      },
    ]) {
      const target = record();
      const { context, sessionEntries } = coldContext(target, data);
      expect(
        (await querySessionDebug(context as never, { sessionId: "session-1" })).rounds,
      ).toEqual([]);
      expect(
        (await querySessionDebug(context as never, { sessionId: "session-1" })).rounds,
      ).toEqual([]);
      expect(sessionEntries).toHaveBeenCalledTimes(1);
    }
  });

  it("clears live rounds on successful compact and committed conversation rewind", async () => {
    const target = record();
    observeSessionDebug(target, event(1));
    expect(readSessionDebug(target).rounds).toHaveLength(1);

    const compact = createSessionEvent(SessionEventType.CompactCompleted, "session-1" as never, {
      operationId: "op-1",
      messageId: "msg-1",
      status: "completed",
      trigger: "manual",
    });
    observeSessionDebug(target, compact);
    expect(readSessionDebug(target).rounds).toEqual([]);

    const snapshot = {
      eventKey: "evt-stale",
      requestId: "req-stale",
      recordedAt: 123_456,
      tokensPerSecond: 68.4,
      timeToFirstContentMs: 1180,
      generationDurationMs: 8820,
      hitRate: 0.423,
    };
    const { context, sessionEntries } = coldContext(target, snapshot);
    expect((await querySessionDebug(context as never, { sessionId: "session-1" })).rounds).toEqual(
      [],
    );
    expect(sessionEntries).not.toHaveBeenCalled();

    observeSessionDebug(target, event(2));
    expect(readSessionDebug(target).rounds).toHaveLength(1);

    const rewind = createSessionEvent(SessionEventType.RewindTriggered, "session-1" as never, {
      rewindId: "rewind-1",
      scope: "conversation",
      strategy: "active_chain",
      targetMessageId: "msg-1",
      branchCutAfterMessageId: "msg-root",
      branchGeneration: 1,
    });
    observeSessionDebug(target, rewind);
    expect(readSessionDebug(target).rounds).toEqual([]);
  });

  it("preserves live rounds on workspace rewind and non-committed conversation rewind", () => {
    const target = record();
    observeSessionDebug(target, event(1));
    observeSessionDebug(
      target,
      createSessionEvent(SessionEventType.RewindTriggered, "session-1" as never, {
        rewindId: "rewind-workspace",
        scope: "workspace",
        strategy: "active_chain",
        targetMessageId: "msg-1",
      }),
    );
    observeSessionDebug(
      target,
      createSessionEvent(SessionEventType.RewindTriggered, "session-1" as never, {
        rewindId: "rewind-uncommitted",
        scope: "conversation",
        strategy: "active_chain",
        targetMessageId: "msg-1",
      }),
    );
    observeSessionDebug(
      target,
      createSessionEvent(SessionEventType.CompactCompleted, "session-1" as never, {
        operationId: "op-failed",
        messageId: "msg-1",
        status: "failed",
        trigger: "auto",
      }),
    );
    expect(readSessionDebug(target).rounds).toHaveLength(1);
  });
});
