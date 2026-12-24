import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SESSION_ENTRY_CONTEXT_USAGE_BREAKDOWN,
  SessionEventType,
  contextUsageBreakdownEntryId,
  createProjectId,
  createSessionEvent,
  createSessionId,
  type SessionEvent,
  type SessionId,
  type TraceContext,
} from "@zcode/contracts";
import { createSqliteSessionStore } from "../../adapters/src/storage/session-store/sqlite-session-store.js";
import type { AgentRuntimeInternal } from "../src/runtime/internal.js";
import { syncContextUsageBreakdownSnapshot } from "../src/runtime/methods/context-usage-snapshot.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function runtimeFor(store: unknown) {
  const logger = { warn: vi.fn() };
  return { runtime: { sessionStore: store, logger } as unknown as AgentRuntimeInternal, logger };
}

function traceOf(event: SessionEvent): TraceContext {
  return { traceId: event.traceId };
}

async function createFixture() {
  const root = await mkdtemp(join(tmpdir(), "context-usage-snapshot-"));
  roots.push(root);
  const dbPath = join(root, "sessions.sqlite");
  const sessionId = createSessionId("ctx-usage-snapshot");
  const store = await createSqliteSessionStore({ dbPath });
  await store.createSession({
    id: sessionId,
    projectID: createProjectId("test"),
    slug: "ctx-usage-snapshot",
    title: "ctx usage snapshot",
    directory: root,
    version: "test",
  });
  return { dbPath, sessionId, store };
}

function modelCompleteEvent(sessionId: SessionId, payload: Record<string, unknown>): SessionEvent {
  return createSessionEvent(SessionEventType.ModelComplete, sessionId, {
    content: "",
    stopReason: "end_turn",
    querySource: "main_turn",
    contextWindow: 1_000_000,
    usage: { inputTokens: 25_913, outputTokens: 434, totalTokens: 26_347 },
    ...payload,
  });
}

const breakdown = [
  { source: "system_tool_schemas", chars: 89_047 },
  { source: "mcp_tool_schemas", chars: 43_644 },
  { source: "messages", chars: 9_104 },
];

describe("context usage breakdown persistence", () => {
  it("overwrites one per-session snapshot and survives reopening the store", async () => {
    const { dbPath, sessionId, store } = await createFixture();
    try {
      const { runtime } = runtimeFor(store);
      const first = modelCompleteEvent(sessionId, { contextUsageBreakdown: breakdown });
      await syncContextUsageBreakdownSnapshot.call(runtime, first, traceOf(first));
      const second = modelCompleteEvent(sessionId, {
        contextUsageBreakdown: [{ source: "messages", chars: 120 }],
        usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
        contextWindow: 500_000,
      });
      await syncContextUsageBreakdownSnapshot.call(runtime, second, traceOf(second));

      const entries = await store.sessionEntries({
        sessionID: sessionId,
        type: SESSION_ENTRY_CONTEXT_USAGE_BREAKDOWN,
      });
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        id: contextUsageBreakdownEntryId(sessionId),
        data: {
          breakdown: [{ source: "messages", chars: 120 }],
          used: 120,
          contextWindow: 500_000,
        },
      });
    } finally {
      store.close();
    }

    const reopened = await createSqliteSessionStore({ dbPath });
    try {
      const entries = await reopened.sessionEntries({
        sessionID: sessionId,
        type: SESSION_ENTRY_CONTEXT_USAGE_BREAKDOWN,
      });
      expect(entries).toHaveLength(1);
      expect(entries[0]?.data).toEqual({
        breakdown: [{ source: "messages", chars: 120 }],
        used: 120,
        contextWindow: 500_000,
      });
    } finally {
      reopened.close();
    }
  });

  it("only persists valid non-empty main-turn snapshots", async () => {
    const { sessionId, store } = await createFixture();
    try {
      const { runtime } = runtimeFor(store);
      const subagent = modelCompleteEvent(sessionId, {
        contextUsageBreakdown: breakdown,
        querySource: "subagent",
      });
      await syncContextUsageBreakdownSnapshot.call(runtime, subagent, traceOf(subagent));
      const empty = modelCompleteEvent(sessionId, { contextUsageBreakdown: [] });
      await syncContextUsageBreakdownSnapshot.call(runtime, empty, traceOf(empty));
      const malformed = modelCompleteEvent(sessionId, {
        contextUsageBreakdown: [{ source: "messages", chars: -1 }],
      });
      await syncContextUsageBreakdownSnapshot.call(runtime, malformed, traceOf(malformed));
      expect(
        await store.sessionEntries({
          sessionID: sessionId,
          type: SESSION_ENTRY_CONTEXT_USAGE_BREAKDOWN,
        }),
      ).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("clears the snapshot on successful compact and committed conversation rewind", async () => {
    const { sessionId, store } = await createFixture();
    try {
      const { runtime } = runtimeFor(store);
      const write = async () => {
        const event = modelCompleteEvent(sessionId, { contextUsageBreakdown: breakdown });
        await syncContextUsageBreakdownSnapshot.call(runtime, event, traceOf(event));
      };
      const entries = () =>
        store.sessionEntries({
          sessionID: sessionId,
          type: SESSION_ENTRY_CONTEXT_USAGE_BREAKDOWN,
        });

      await write();
      const compactBoundary = createSessionEvent(SessionEventType.CompactBoundary, sessionId, {
        boundaryId: "boundary-1",
        trigger: "manual",
        preCompactTokenCount: 26_347,
        summarizedMessageCount: 2,
        summaryMessageIds: [],
        traceId: "trace-1",
      });
      await syncContextUsageBreakdownSnapshot.call(
        runtime,
        compactBoundary,
        traceOf(compactBoundary),
      );
      expect(await entries()).toEqual([]);

      await write();
      const workspaceRewind = createSessionEvent(SessionEventType.RewindTriggered, sessionId, {
        rewindId: "rewind-workspace",
        scope: "workspace",
        strategy: "active_chain",
        targetMessageId: "msg-1",
      });
      await syncContextUsageBreakdownSnapshot.call(
        runtime,
        workspaceRewind,
        traceOf(workspaceRewind),
      );
      expect(await entries()).toHaveLength(1);

      const conversationRewind = createSessionEvent(SessionEventType.RewindTriggered, sessionId, {
        rewindId: "rewind-conversation",
        scope: "conversation",
        strategy: "active_chain",
        targetMessageId: "msg-1",
        branchCutAfterMessageId: "msg-root",
        branchGeneration: 1,
      });
      await syncContextUsageBreakdownSnapshot.call(
        runtime,
        conversationRewind,
        traceOf(conversationRewind),
      );
      expect(await entries()).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("overwrites with an empty tombstone when the store cannot delete", async () => {
    const entries = new Map<string, unknown>();
    const store = {
      saveSessionEntry: vi.fn(async (entry: { id: string; data: unknown }) => {
        entries.set(entry.id, entry.data);
      }),
    };
    const { runtime } = runtimeFor(store);
    const sessionId = createSessionId("ctx-usage-tombstone");
    const write = modelCompleteEvent(sessionId, { contextUsageBreakdown: breakdown });
    await syncContextUsageBreakdownSnapshot.call(runtime, write, traceOf(write));
    expect(entries.size).toBe(1);
    const compact = createSessionEvent(SessionEventType.CompactCompleted, sessionId, {
      operationId: "op-1",
      messageId: "msg-1",
      status: "completed",
      trigger: "manual",
    });
    await syncContextUsageBreakdownSnapshot.call(runtime, compact, traceOf(compact));
    expect(entries.get(contextUsageBreakdownEntryId(sessionId))).toEqual({
      breakdown: [],
      used: 0,
    });
  });
});
