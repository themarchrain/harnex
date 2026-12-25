import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SESSION_ENTRY_LATEST_TURN_METRICS,
  SessionEventType,
  createProjectId,
  createSessionEvent,
  createSessionId,
  latestTurnMetricsEntryId,
  type SessionEvent,
  type SessionId,
  type TraceContext,
} from "@zcode/contracts";
import { createSqliteSessionStore } from "../../adapters/src/storage/session-store/sqlite-session-store.js";
import type { AgentRuntimeInternal } from "../src/runtime/internal.js";
import { appendEvent } from "../src/runtime/methods/events.js";
import { syncLatestTurnMetricsSnapshot } from "../src/runtime/methods/latest-turn-metrics-snapshot.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function runtimeFor(store: unknown) {
  const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  const runtime = {
    sessionStore: store,
    logger,
    eventStore: { append: async (event: SessionEvent) => event },
    notifyEventSinks: async () => {},
  } as unknown as AgentRuntimeInternal;
  return { runtime, logger };
}

function traceOf(event: SessionEvent): TraceContext {
  return { traceId: event.traceId };
}

async function createFixture() {
  const root = await mkdtemp(join(tmpdir(), "latest-turn-metrics-"));
  roots.push(root);
  const dbPath = join(root, "sessions.sqlite");
  const sessionId = createSessionId("latest-turn-metrics");
  const store = await createSqliteSessionStore({ dbPath });
  await store.createSession({
    id: sessionId,
    projectID: createProjectId("test"),
    slug: "latest-turn-metrics",
    title: "latest turn metrics",
    directory: root,
    version: "test",
  });
  return { dbPath, sessionId, store };
}

function networkCompletedEvent(
  sessionId: SessionId,
  overrides: Record<string, unknown> = {},
  eventId = "event-metrics-1",
): SessionEvent {
  return {
    id: eventId,
    sessionId,
    traceId: "trace-metrics",
    sequenceNumber: 1,
    timestamp: new Date(10_000),
    type: SessionEventType.ModelNetworkStatus,
    payload: {
      type: "model_request_completed",
      requestId: "request-1",
      querySource: "main_turn",
      providerId: "provider",
      modelId: "model",
      transport: "sse",
      attempt: 1,
      maxAttempts: 3,
      timestamp: new Date(10_000).toISOString(),
      durationMs: 5000,
      timeToFirstContentMs: 2000,
      usage: { inputTokens: 1000, outputTokens: 120, cacheReadTokens: 800 },
      ...overrides,
    },
  } as SessionEvent;
}

function compactCompletedEvent(sessionId: SessionId, status = "completed"): SessionEvent {
  return createSessionEvent(SessionEventType.CompactCompleted, sessionId, {
    operationId: "op-1",
    messageId: "msg-1",
    status,
    trigger: "manual",
  });
}

function rewindEvent(sessionId: SessionId, payload: Record<string, unknown>): SessionEvent {
  return createSessionEvent(SessionEventType.RewindTriggered, sessionId, {
    rewindId: "rewind-1",
    strategy: "active_chain",
    targetMessageId: "msg-1",
    ...payload,
  });
}

describe("latest turn metrics persistence", () => {
  it("persists main_turn completions through the durable event hook and overwrites one snapshot", async () => {
    const { dbPath, sessionId, store } = await createFixture();
    try {
      const { runtime } = runtimeFor(store);
      const updatedBefore = (await store.getSession(sessionId))?.time.updated;
      const first = networkCompletedEvent(sessionId, {}, "event-metrics-1");
      await appendEvent.call(runtime, first, traceOf(first));

      const entries = () =>
        store.sessionEntries({
          sessionID: sessionId,
          type: SESSION_ENTRY_LATEST_TURN_METRICS,
        });
      expect(await entries()).toHaveLength(1);
      expect((await entries())[0]).toMatchObject({
        id: latestTurnMetricsEntryId(sessionId),
        data: {
          eventKey: "event-metrics-1",
          requestId: "request-1",
          recordedAt: 10_000,
          tokensPerSecond: 40,
          timeToFirstContentMs: 2000,
          generationDurationMs: 3000,
          hitRate: 0.8,
        },
      });

      const second = networkCompletedEvent(
        sessionId,
        {
          requestId: "request-2",
          timestamp: new Date(20_000).toISOString(),
          durationMs: 6000,
          timeToFirstContentMs: 1000,
          usage: { inputTokens: 2000, outputTokens: 300, cacheReadTokens: 500 },
        },
        "event-metrics-2",
      );
      await appendEvent.call(runtime, second, traceOf(second));
      const afterSecond = await entries();
      expect(afterSecond).toHaveLength(1);
      expect(afterSecond[0]?.data).toEqual({
        eventKey: "event-metrics-2",
        requestId: "request-2",
        recordedAt: 20_000,
        tokensPerSecond: 60,
        timeToFirstContentMs: 1000,
        generationDurationMs: 5000,
        hitRate: 0.25,
      });
      expect((await store.getSession(sessionId))?.time.updated).toBe(updatedBefore);
    } finally {
      store.close();
    }

    const reopened = await createSqliteSessionStore({ dbPath });
    try {
      const entries = await reopened.sessionEntries({
        sessionID: sessionId,
        type: SESSION_ENTRY_LATEST_TURN_METRICS,
      });
      expect(entries).toHaveLength(1);
      expect(entries[0]?.id).toBe(latestTurnMetricsEntryId(sessionId));
      expect(entries[0]?.data).toMatchObject({ requestId: "request-2", tokensPerSecond: 60 });
    } finally {
      reopened.close();
    }
  });

  it("falls back to the event timestamp and allows snapshots with partial metrics", async () => {
    const { sessionId, store } = await createFixture();
    try {
      const { runtime } = runtimeFor(store);
      const event = networkCompletedEvent(sessionId, {
        requestId: "request-partial",
        timestamp: "not-a-date",
        durationMs: 5000,
        timeToFirstContentMs: 1000,
        usage: { outputTokens: 100 },
      });
      await syncLatestTurnMetricsSnapshot.call(runtime, event, traceOf(event));
      const [entry] = await store.sessionEntries({
        sessionID: sessionId,
        type: SESSION_ENTRY_LATEST_TURN_METRICS,
      });
      expect(entry?.data).toEqual({
        eventKey: "event-metrics-1",
        requestId: "request-partial",
        recordedAt: 10_000,
        tokensPerSecond: 25,
        timeToFirstContentMs: 1000,
        generationDurationMs: 4000,
        hitRate: null,
      });
    } finally {
      store.close();
    }
  });

  it("never writes or overwrites for non-main_turn or metric-less completions", async () => {
    const { sessionId, store } = await createFixture();
    try {
      const { runtime } = runtimeFor(store);
      const entries = () =>
        store.sessionEntries({
          sessionID: sessionId,
          type: SESSION_ENTRY_LATEST_TURN_METRICS,
        });
      const initial = networkCompletedEvent(sessionId, {}, "event-main");
      await appendEvent.call(runtime, initial, traceOf(initial));
      const snapshotBefore = (await entries())[0]?.data;

      const ignored: SessionEvent[] = [
        networkCompletedEvent(sessionId, { querySource: "session_title" }, "event-title"),
        networkCompletedEvent(sessionId, { querySource: "subagent" }, "event-subagent"),
        networkCompletedEvent(sessionId, { querySource: "compact" }, "event-compact"),
        networkCompletedEvent(sessionId, { querySource: undefined }, "event-unknown-source"),
        networkCompletedEvent(
          sessionId,
          { type: "model_request_failed", reason: "timeout", retryable: true, message: "failed" },
          "event-failed",
        ),
        networkCompletedEvent(
          sessionId,
          { usage: {}, timeToFirstContentMs: undefined },
          "event-empty-metrics",
        ),
      ];
      for (const event of ignored) {
        await appendEvent.call(runtime, event, traceOf(event));
      }
      const afterIgnored = await entries();
      expect(afterIgnored).toHaveLength(1);
      expect(afterIgnored[0]?.data).toEqual(snapshotBefore);
    } finally {
      store.close();
    }
  });

  it("clears on compact and committed conversation rewind while preserving workspace rewind", async () => {
    const { sessionId, store } = await createFixture();
    try {
      const { runtime } = runtimeFor(store);
      const entries = () =>
        store.sessionEntries({
          sessionID: sessionId,
          type: SESSION_ENTRY_LATEST_TURN_METRICS,
        });
      const write = async (eventId = "event-write") => {
        const event = networkCompletedEvent(sessionId, {}, eventId);
        await appendEvent.call(runtime, event, traceOf(event));
      };
      const emit = async (event: SessionEvent) => {
        await appendEvent.call(runtime, event, traceOf(event));
      };

      await write();
      await emit(
        rewindEvent(sessionId, {
          rewindId: "rewind-workspace",
          scope: "workspace",
        }),
      );
      expect(await entries()).toHaveLength(1);

      await emit(compactCompletedEvent(sessionId, "failed"));
      expect(await entries()).toHaveLength(1);

      await emit(
        createSessionEvent(SessionEventType.CompactBoundary, sessionId, {
          boundaryId: "boundary-1",
          trigger: "manual",
          preCompactTokenCount: 26_347,
          summarizedMessageCount: 2,
          summaryMessageIds: [],
          traceId: "trace-1",
        }),
      );
      expect(await entries()).toEqual([]);

      await write();
      await emit(
        createSessionEvent(SessionEventType.SessionCompacted, sessionId, {
          compactBoundary: {
            boundaryId: "boundary-2",
            trigger: "manual",
            preCompactTokenCount: 26_347,
            summarizedMessageCount: 2,
            summaryMessageIds: [],
            traceId: "trace-1",
          },
        }),
      );
      expect(await entries()).toEqual([]);

      await write();
      await emit(compactCompletedEvent(sessionId, "completed"));
      expect(await entries()).toEqual([]);

      await write();
      await emit(
        rewindEvent(sessionId, {
          rewindId: "rewind-uncommitted",
          scope: "conversation",
        }),
      );
      expect(await entries()).toHaveLength(1);

      await emit(
        rewindEvent(sessionId, {
          rewindId: "rewind-conversation",
          scope: "conversation",
          branchCutAfterMessageId: "msg-root",
          branchGeneration: 1,
        }),
      );
      expect(await entries()).toEqual([]);

      await write();
      await emit(
        rewindEvent(sessionId, {
          rewindId: "rewind-both",
          scope: "both",
          branchCutAfterMessageId: "msg-root",
          branchGeneration: 2,
        }),
      );
      expect(await entries()).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("overwrites with a null tombstone when the store cannot delete", async () => {
    const entries = new Map<string, unknown>();
    const store = {
      saveSessionEntry: vi.fn(async (entry: { id: string; data: unknown }) => {
        entries.set(entry.id, entry.data);
      }),
    };
    const { runtime } = runtimeFor(store);
    const sessionId = createSessionId("latest-turn-metrics-tombstone");
    const write = networkCompletedEvent(sessionId);
    await syncLatestTurnMetricsSnapshot.call(runtime, write, traceOf(write));
    expect(entries.size).toBe(1);
    const compact = compactCompletedEvent(sessionId);
    await syncLatestTurnMetricsSnapshot.call(runtime, compact, traceOf(compact));
    expect(entries.get(latestTurnMetricsEntryId(sessionId))).toEqual({
      tokensPerSecond: null,
      timeToFirstContentMs: null,
      generationDurationMs: null,
      hitRate: null,
    });
  });
});
