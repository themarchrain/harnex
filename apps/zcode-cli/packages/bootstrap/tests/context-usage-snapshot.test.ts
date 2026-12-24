import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSqliteSessionStore } from "@zcode/adapters/storage";
import {
  SESSION_ENTRY_CONTEXT_USAGE_BREAKDOWN,
  SessionEventType,
  contextUsageBreakdownEntryId,
  createProjectId,
  createSessionId,
  type MessageWithParts,
  type SessionEvent,
  type SessionId,
} from "@zcode/contracts";
import {
  buildSessionSnapshot,
  cumulativeUsageFromPersistedMessages,
} from "../src/zcode-protocol/mapper.js";
import {
  parseContextUsageBreakdownSnapshot,
  resolveSessionContextUsage,
} from "../src/zcode-protocol/session-mapper.js";
import { readSessionContextUsage } from "../src/zcode-protocol/server-operations.js";
import type { ZCodeProtocolAgentServerContext } from "../src/zcode-protocol/server-types.js";
import { createFakeApp } from "./helpers/fake-zcode-app.js";

const workspace = {
  workspacePath: "/workspace/app",
  workspaceKey: "/workspace/app",
};
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const breakdown = [
  { source: "system_tool_schemas" as const, chars: 89_047 },
  { source: "mcp_tool_schemas" as const, chars: 43_644 },
  { source: "messages" as const, chars: 9_104 },
];

function fakeProjection(sessionId: SessionId, contextUsed = 26_347, contextWindow = 1_000_000) {
  return {
    activeToolCalls: [],
    backgroundTasks: [],
    contextUsed,
    contextWindow,
    createdAt: new Date(1),
    id: sessionId,
    mode: "build",
    pendingPermissions: [],
    pendingSteerInputs: [],
    status: "idle",
    streamingToolLedger: [],
    target: null,
    totalTokenCount: 0,
    turnCount: 0,
    updatedAt: new Date(1),
  };
}

async function createPersistedFixture() {
  const root = await mkdtemp(join(tmpdir(), "bootstrap-context-usage-"));
  roots.push(root);
  const dbPath = join(root, "sessions.sqlite");
  const sessionId = createSessionId(`ctx-usage-${Math.random().toString(16).slice(2)}`);
  let store = await createSqliteSessionStore({ dbPath });
  await store.createSession({
    id: sessionId,
    projectID: createProjectId("test"),
    slug: "ctx-usage",
    title: "ctx usage",
    directory: root,
    path: root,
    version: "test",
  });
  return { dbPath, sessionId, store, root };
}

function usageContext(input: {
  sessionId: string;
  store: unknown;
  projection: ReturnType<typeof fakeProjection>;
  events?: SessionEvent[];
  latestSequenceNumber?: number;
}) {
  const getEvents = vi.fn(async () => input.events ?? []);
  const getLatestSequenceNumber = vi.fn(
    async () => input.latestSequenceNumber ?? input.events?.length ?? 0,
  );
  const record = {
    app: {
      sessionId: input.sessionId,
      runtime: {
        getProjection: async () => input.projection,
      },
    },
    eventStore: { getEvents, getLatestSequenceNumber },
  };
  const context = {
    sessions: new Map([[input.sessionId, record]]),
    deps: { sessionStore: input.store },
    logger: { warn: vi.fn() },
  } as unknown as ZCodeProtocolAgentServerContext;
  return { context, getEvents, getLatestSequenceNumber };
}

function modelCompleteEvent(sessionId: SessionId, eventBreakdown = breakdown): SessionEvent {
  return {
    id: "event-ctx-breakdown",
    sessionId,
    sequenceNumber: 4,
    timestamp: new Date(4),
    traceId: "trace-ctx-breakdown" as never,
    type: SessionEventType.ModelComplete,
    payload: {
      content: "",
      contextUsageBreakdown: eventBreakdown,
      contextWindow: 1_000_000,
      querySource: "main_turn",
      stopReason: "stop",
      usage: { inputTokens: 25_913, outputTokens: 434, totalTokens: 26_347 },
    },
  } as SessionEvent;
}

describe("context usage breakdown snapshot read path", () => {
  it("cold restore reads the persisted snapshot O(1) without scanning memory events", async () => {
    const { dbPath, sessionId, store, root } = await createPersistedFixture();
    try {
      await store.saveSessionEntry({
        id: contextUsageBreakdownEntryId(sessionId),
        sessionID: sessionId,
        type: SESSION_ENTRY_CONTEXT_USAGE_BREAKDOWN,
        touchSession: false,
        time: { created: 4, updated: 4 },
        data: { breakdown, used: 26_347, contextWindow: 1_000_000 },
      });
    } finally {
      store.close();
    }

    const reopened = await createSqliteSessionStore({ dbPath });
    try {
      const projection = fakeProjection(sessionId);
      const { context, getEvents, getLatestSequenceNumber } = usageContext({
        sessionId,
        store: reopened,
        projection,
        events: [],
        latestSequenceNumber: 0,
      });
      const result = await readSessionContextUsage(context, sessionId, []);
      expect(result).toEqual({
        used: 26_347,
        size: 1_000_000,
        cost: null,
        breakdown,
      });
      expect(getLatestSequenceNumber).toHaveBeenCalled();
      expect(getEvents).not.toHaveBeenCalled();
      expect(root).toContain("bootstrap-context-usage-");
    } finally {
      reopened.close();
    }
  });

  it("returns no breakdown after the persisted snapshot is cleared", async () => {
    const { sessionId, store } = await createPersistedFixture();
    try {
      const entryId = contextUsageBreakdownEntryId(sessionId);
      await store.saveSessionEntry({
        id: entryId,
        sessionID: sessionId,
        type: SESSION_ENTRY_CONTEXT_USAGE_BREAKDOWN,
        touchSession: false,
        time: { created: 4, updated: 4 },
        data: { breakdown, used: 26_347, contextWindow: 1_000_000 },
      });
      const projection = fakeProjection(sessionId, 26_347, 1_000_000);
      const { context, getEvents } = usageContext({
        sessionId,
        store,
        projection,
        events: [],
        latestSequenceNumber: 0,
      });
      expect((await readSessionContextUsage(context, sessionId, []))?.breakdown).toEqual(breakdown);

      await store.deleteSessionEntry({ id: entryId, sessionID: sessionId });
      const cleared = await readSessionContextUsage(context, sessionId, []);
      expect(cleared).toMatchObject({ used: 26_347, size: 1_000_000 });
      expect(cleared?.breakdown).toBeUndefined();
      expect(getEvents).not.toHaveBeenCalled();

      await store.saveSessionEntry({
        id: entryId,
        sessionID: sessionId,
        type: SESSION_ENTRY_CONTEXT_USAGE_BREAKDOWN,
        touchSession: false,
        time: { created: 5, updated: 5 },
        data: { breakdown: [], used: 0 },
      });
      expect((await readSessionContextUsage(context, sessionId, []))?.breakdown).toBeUndefined();
      expect(
        await store.sessionEntries({
          sessionID: sessionId,
          type: SESSION_ENTRY_CONTEXT_USAGE_BREAKDOWN,
        }),
      ).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  it("memory fallback stops at a committed conversation rewind or successful compact", async () => {
    const { sessionId, store } = await createPersistedFixture();
    try {
      const projection = fakeProjection(sessionId);
      const rewound = usageContext({
        sessionId,
        store,
        projection,
        events: [
          modelCompleteEvent(sessionId),
          {
            id: "event-rewind",
            sessionId,
            sequenceNumber: 5,
            timestamp: new Date(5),
            traceId: "trace-rewind" as never,
            type: SessionEventType.RewindTriggered,
            payload: {
              rewindId: "rewind-1",
              scope: "conversation",
              strategy: "active_chain",
              targetMessageId: "msg-1",
              branchCutAfterMessageId: "msg-root",
              branchGeneration: 1,
            },
          } as SessionEvent,
        ],
        latestSequenceNumber: 5,
      });
      const rewoundResult = await readSessionContextUsage(rewound.context, sessionId, []);
      expect(rewoundResult).toMatchObject({ used: 26_347, size: 1_000_000 });
      expect(rewoundResult?.breakdown).toBeUndefined();

      const compacted = usageContext({
        sessionId,
        store,
        projection,
        events: [
          modelCompleteEvent(sessionId),
          {
            id: "event-compact",
            sessionId,
            sequenceNumber: 5,
            timestamp: new Date(5),
            traceId: "trace-compact" as never,
            type: SessionEventType.CompactCompleted,
            payload: {
              operationId: "op-1",
              messageId: "msg-1",
              status: "completed",
              trigger: "manual",
            },
          } as SessionEvent,
        ],
        latestSequenceNumber: 5,
      });
      const compactedResult = await readSessionContextUsage(compacted.context, sessionId, []);
      expect(compactedResult).toMatchObject({ used: 26_347, size: 1_000_000 });
      expect(compactedResult?.breakdown).toBeUndefined();
    } finally {
      store.close();
    }
  });
});

describe("context usage breakdown candidate validation", () => {
  it("uses a persisted candidate in session snapshots and rejects forged or model-switch mismatches", async () => {
    const sessionId = "sess_context_breakdown_candidate" as SessionId;
    const createApp = (contextUsed: number, contextWindow: number) =>
      createFakeApp(
        { sessionId },
        {
          runtime: {
            getSessionModelSelection: () => undefined,
            getProjection: async () =>
              fakeProjection(sessionId, contextUsed, contextWindow) as never,
            getActiveTurnInfo: () => undefined,
            subscribeEvents: () => () => {},
          } as never,
        },
      );

    const matching = await buildSessionSnapshot({
      app: createApp(26_347, 1_000_000),
      eventSeq: 4,
      messages: [],
      persistedContextUsageBreakdown: {
        breakdown,
        used: 26_347,
        contextWindow: 1_000_000,
      },
      stateRevision: 1,
      workspace,
    });
    expect(matching.runtime.contextUsage).toEqual({
      used: 26_347,
      size: 1_000_000,
      cost: null,
      breakdown,
    });

    const usedMismatch = await buildSessionSnapshot({
      app: createApp(26_347, 1_000_000),
      eventSeq: 4,
      messages: [],
      persistedContextUsageBreakdown: { breakdown, used: 999, contextWindow: 1_000_000 },
      stateRevision: 1,
      workspace,
    });
    expect(usedMismatch.runtime.contextUsage?.breakdown).toBeUndefined();

    const modelSwitchMismatch = await buildSessionSnapshot({
      app: createApp(26_347, 200_000),
      eventSeq: 4,
      messages: [],
      persistedContextUsageBreakdown: { breakdown, used: 26_347, contextWindow: 1_000_000 },
      stateRevision: 1,
      workspace,
    });
    expect(modelSwitchMismatch.runtime.contextUsage?.breakdown).toBeUndefined();
  });

  it("parse rejects malformed snapshots and the resolver rejects forged candidates", () => {
    expect(
      parseContextUsageBreakdownSnapshot({ breakdown: [], used: 1, contextWindow: 1_000 }),
    ).toBeUndefined();
    expect(
      parseContextUsageBreakdownSnapshot({
        breakdown: [{ source: "messages", chars: -1 }],
        used: 1,
      }),
    ).toBeUndefined();
    expect(
      parseContextUsageBreakdownSnapshot({
        breakdown,
        used: 26_347,
        contextWindow: 0,
      }),
    ).toEqual({ breakdown, used: 26_347 });

    const projection = fakeProjection("sess_validate" as SessionId) as never;
    expect(
      resolveSessionContextUsage({
        messages: [],
        persistedContextUsageBreakdown: {
          breakdown,
          used: 1,
          contextWindow: 1_000_000,
        },
        projection,
      })?.breakdown,
    ).toBeUndefined();
  });
});

describe("cold restore cumulative usage", () => {
  it("sums active-branch main-turn input, output, cache read and cache write without summarizing", () => {
    const messages = [
      {
        info: {
          role: "user",
          tokens: { input: 0, output: 0, cache: { read: 0, write: 0 } },
        },
        parts: [],
      },
      {
        info: {
          role: "assistant",
          summary: true,
          tokens: { input: 50_000, output: 9_999, cache: { read: 40_000, write: 1_000 } },
        },
        parts: [],
      },
      {
        info: {
          role: "assistant",
          tokens: { input: 16_000, output: 89, cache: { read: 1_408, write: 120 } },
        },
        parts: [],
      },
      {
        info: {
          role: "assistant",
          tokens: { input: 24_000, output: 111, cache: { read: 6_592, write: 80 } },
        },
        parts: [],
      },
    ] as unknown as MessageWithParts[];
    const cumulative = cumulativeUsageFromPersistedMessages(messages);
    expect(cumulative).toEqual({
      inputTokens: 40_000,
      outputTokens: 200,
      cacheReadTokens: 8_000,
      cacheWriteTokens: 200,
    });
    expect(cumulative!.inputTokens + cumulative!.outputTokens).toBe(40_200);
    expect(cumulativeUsageFromPersistedMessages([])).toBeUndefined();
  });
});
