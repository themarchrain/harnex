import { describe, expect, it, vi } from "vitest";
import type {
  CommandAck,
  ConversationRow,
  ConversationSnapshot,
  ConversationTopicFrame,
  V4ConversationRowsRangeParams,
  V4ConversationRowsRangeResult,
} from "@zcode/shared/zcode-protocol-v4";
import {
  buildConversationTurnNavigatorItems,
} from "@/v4/conversationTurnNavigatorHelpers.js";
import { buildConversationTurnRenderUnits } from "@/v4/conversationTurnRenderUnits.js";
import {
  CONVERSATION_HISTORY_TURN_PAGE_SIZE,
  ConversationProjectionStore,
  countConversationTurns,
  hasOlderRows,
  mergeOlderRows,
  selectOlderTurnPageRows,
  shouldAutoLoadIncompleteLeadingTurn,
  sliceConversationRowsTailTurns,
} from "@/v4/conversationProjectionStore.js";
import { shouldTriggerLoadOlder } from "@/v4/timelineScrollAnchor.js";
import type { ConversationTransport } from "@/v4/transport.js";

const ROWS_PER_TURN = 3;

function makeRows(turnCount: number, options: { rowsPerTurn?: number } = {}): ConversationRow[] {
  const rowsPerTurn = options.rowsPerTurn ?? ROWS_PER_TURN;
  const rows: ConversationRow[] = [];
  let rowId = 1;
  for (let turn = 1; turn <= turnCount; turn += 1) {
    const turnId = `turn-${turn}`;
    const createdAt = 1_700_000_000_000 + turn * 1_000;
    const base = { turnId, createdAt, createdAtSeq: turn };
    rows.push(
      {
        ...base,
        rowId: rowId++,
        kind: "turnHeader",
        origin: "userInput",
        state: "completedSuccess",
        startedAt: createdAt,
        endedAt: createdAt + 500,
      } as ConversationRow,
      {
        ...base,
        rowId: rowId++,
        kind: "userInput",
        origin: "realUser",
        entityId: `user-${turn}`,
        text: `第 ${turn} 轮用户问题`,
        actions: {},
      } as ConversationRow,
      {
        ...base,
        rowId: rowId++,
        kind: "assistantText",
        entityId: `assistant-${turn}`,
        state: "complete",
        text: `第 ${turn} 轮助手回答`,
      } as ConversationRow,
    );
    for (let extra = 0; extra < Math.max(0, rowsPerTurn - ROWS_PER_TURN); extra += 1) {
      rows.push({
        ...base,
        rowId: rowId++,
        kind: "assistantText",
        entityId: `assistant-${turn}-extra-${extra}`,
        state: "complete",
        text: `第 ${turn} 轮补充回答 ${extra + 1}`,
      } as ConversationRow);
    }
  }
  return rows;
}

function makeMixedTurnRows(turnSizes: readonly number[]): ConversationRow[] {
  const rows: ConversationRow[] = [];
  let rowId = 1;
  for (let turn = 1; turn <= turnSizes.length; turn += 1) {
    const rowCount = Math.max(2, turnSizes[turn - 1]!);
    const turnId = `turn-${turn}`;
    const createdAt = 1_700_000_000_000 + turn * 1_000;
    const base = { turnId, createdAt, createdAtSeq: turn };
    for (let index = 0; index < rowCount; index += 1) {
      if (index === 0) {
        rows.push({
          ...base,
          rowId: rowId++,
          kind: "turnHeader",
          origin: "userInput",
          state: "completedSuccess",
          startedAt: createdAt,
          endedAt: createdAt + 500,
        } as ConversationRow);
      } else if (index === 1) {
        rows.push({
          ...base,
          rowId: rowId++,
          kind: "userInput",
          origin: "realUser",
          entityId: `user-${turn}`,
          text: `第 ${turn} 轮用户问题`,
          actions: {},
        } as ConversationRow);
      } else {
        rows.push({
          ...base,
          rowId: rowId++,
          kind: "assistantText",
          entityId: `assistant-${turn}-${index}`,
          state: "complete",
          text: `第 ${turn} 轮输出 ${index - 1}`,
        } as ConversationRow);
      }
    }
  }
  return rows;
}

function makeSnapshot(
  rows: ConversationRow[],
  options: { logEpoch?: string; totalCount?: number; firstRowId?: number | null } = {},
) {
  const logEpoch = options.logEpoch ?? "epoch-a";
  return {
    protocolVersion: 1,
    sessionId: "long-session",
    logEpoch,
    seq: 0,
    revision: 0,
    control: {
      phase: "completedSuccess",
      sessionEnded: true,
      canStop: false,
      stopState: "idle",
      stopTargetKind: "unknown",
      activeWorks: [],
      lastError: null,
      apiRetry: null,
    },
    availability: {},
    inputRouting: {},
    meta: { title: "Long session fixture", titleSource: "default" },
    config: {
      provider: "",
      model: "",
      thought: "",
      thoughtLevels: [],
      followupMode: "queue",
      mode: "build",
    },
    modelTransition: null,
    usage: {
      contextWindow: null,
      cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    },
    queue: { items: [], autoDrain: true },
    pendingInteractions: [],
    pendingCommands: [],
    backgroundWorks: [],
    subagents: { revision: 0, childSessionIds: [], running: [], endedTotal: 0 },
    goal: null,
    plan: null,
    workspaceHookAdmission: null,
    rows: {
      window: rows,
      totalCount: options.totalCount ?? rows.length,
      firstRowId: options.firstRowId ?? rows[0]?.rowId ?? null,
    },
  } as ConversationSnapshot;
}

function createStoreHarness(
  allRows: ConversationRow[],
  options: {
    wireRows?: ConversationRow[];
    logEpoch?: string;
    rowsRangeOverride?: (
      params: V4ConversationRowsRangeParams,
      defaultResult: V4ConversationRowsRangeResult,
    ) => V4ConversationRowsRangeResult;
  } = {},
) {
  const logEpoch = options.logEpoch ?? "epoch-a";
  const topic = "conversation/long-session";
  const subscriptionId = "sub-long-session";
  const wireRows = options.wireRows ?? allRows.slice(-60);
  const snapshot = makeSnapshot(wireRows, {
    logEpoch,
    totalCount: allRows.length,
    firstRowId: allRows[0]?.rowId ?? null,
  });
  const rowsRange = vi.fn(
    async (params: V4ConversationRowsRangeParams): Promise<V4ConversationRowsRangeResult> => {
      const eligible = allRows.filter(
        (row) => params.beforeRowId === undefined || row.rowId < params.beforeRowId,
      );
      const rows = eligible.slice(-params.limit);
      const result: V4ConversationRowsRangeResult = {
        rows,
        atSeq: 0,
        atRevision: 0,
        atLogEpoch: logEpoch,
        hasMore: eligible.length > rows.length,
      };
      return options.rowsRangeOverride ? options.rowsRangeOverride(params, result) : result;
    },
  );
  let store: ConversationProjectionStore;
  const transport = {
    onAssemblyFault: () => () => {},
    onRuntimeRestart: () => () => {},
    subscribe: async () => ({
      ack: { subscriptionId, mode: "snapshot" as const, logEpoch },
    }),
    activate: () => {},
    unsubscribe: async () => {},
    rowsRange,
    sendCommand: async () => ({}) as CommandAck,
  } as unknown as ConversationTransport;
  store = new ConversationProjectionStore(topic, transport);
  return {
    store,
    rowsRange,
    snapshot,
    async connect() {
      await store.connect();
      store.handleFrame(
        {
          topic,
          subscriptionId,
          logEpoch,
          fromSeq: 0,
          toSeq: 0,
          payload: { kind: "snapshot", snapshot },
        } as ConversationTopicFrame,
        { deliveryKind: "initial" },
      );
    },
  };
}

function windowTurnNumbers(store: ConversationProjectionStore): number[] {
  const rows = store.getState().snapshot?.rows.window ?? [];
  return [...new Set(rows.map((row) => Number(row.turnId.replace("turn-", ""))))].sort(
    (left, right) => left - right,
  );
}

function directoryRowIds(rows: readonly ConversationRow[]): number[] {
  const units = buildConversationTurnRenderUnits(rows);
  return buildConversationTurnNavigatorItems(units, {
    assistantEmptyPreview: "空",
    assistantRunningPreview: "运行中",
    userFallbackPreview: "用户",
  }).map((item) => item.rowId);
}

describe("conversation history 5-turn lazy pagination", () => {
  it("trims the initial snapshot to the trailing 5 complete turns without fetching older history", async () => {
    const allRows = makeRows(24);
    const harness = createStoreHarness(allRows);
    await harness.connect();

    const snapshot = harness.store.getState().snapshot!;
    const window = snapshot.rows.window;
    expect(CONVERSATION_HISTORY_TURN_PAGE_SIZE).toBe(5);
    expect(countConversationTurns(window)).toBe(5);
    expect(windowTurnNumbers(harness.store)).toEqual([20, 21, 22, 23, 24]);
    expect(window[0]?.kind).toBe("turnHeader");
    expect(window[0]?.rowId).toBe(allRows.find((row) => row.turnId === "turn-20")!.rowId);
    expect(snapshot.rows.totalCount).toBe(allRows.length);
    expect(snapshot.rows.firstRowId).toBe(allRows[0]!.rowId);
    expect(hasOlderRows(snapshot)).toBe(true);
    expect(shouldAutoLoadIncompleteLeadingTurn(snapshot, false)).toBe(false);
    expect(harness.rowsRange).not.toHaveBeenCalled();
  });

  it("loads exactly 5 older turns per trigger and expands the query directory incrementally", async () => {
    const allRows = makeRows(24);
    const harness = createStoreHarness(allRows);
    await harness.connect();

    const initialWindow = harness.store.getState().snapshot!.rows.window;
    expect(directoryRowIds(initialWindow)).toEqual(
      [20, 21, 22, 23, 24].map((turn) => allRows.find((row) => row.turnId === `turn-${turn}`)!.rowId + 1),
    );
    const initialKeys = buildConversationTurnNavigatorItems(
      buildConversationTurnRenderUnits(initialWindow),
      { assistantEmptyPreview: "空", assistantRunningPreview: "运行中", userFallbackPreview: "用户" },
    ).map((item) => item.key);

    await harness.store.loadOlderTurns();
    expect(harness.rowsRange).toHaveBeenCalledTimes(1);
    expect(windowTurnNumbers(harness.store)).toEqual([15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
    expect(countConversationTurns(harness.store.getState().snapshot!.rows.window)).toBe(10);
    expect(harness.store.getState().snapshot!.rows.window[0]?.kind).toBe("turnHeader");

    const expandedWindow = harness.store.getState().snapshot!.rows.window;
    const expandedItems = buildConversationTurnNavigatorItems(
      buildConversationTurnRenderUnits(expandedWindow),
      { assistantEmptyPreview: "空", assistantRunningPreview: "运行中", userFallbackPreview: "用户" },
    );
    expect(expandedItems.map((item) => item.rowId)).toEqual(
      Array.from({ length: 10 }, (_, index) => {
        const turn = 15 + index;
        return allRows.find((row) => row.turnId === `turn-${turn}`)!.rowId + 1;
      }),
    );
    expect(expandedItems.slice(5).map((item) => item.key)).toEqual(initialKeys);

    await harness.store.loadOlderTurns();
    expect(windowTurnNumbers(harness.store)).toEqual([
      10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
    ]);

    await harness.store.loadOlderTurns();
    expect(windowTurnNumbers(harness.store)[0]).toBe(5);
    expect(countConversationTurns(harness.store.getState().snapshot!.rows.window)).toBe(20);

    await harness.store.loadOlderTurns();
    expect(windowTurnNumbers(harness.store)).toEqual(
      Array.from({ length: 24 }, (_, index) => index + 1),
    );
    expect(hasOlderRows(harness.store.getState().snapshot)).toBe(false);
    await harness.store.loadOlderTurns();
    expect(harness.rowsRange).toHaveBeenCalledTimes(4);
  });

  it("loads all five older turns when short trailing turns precede long tool-heavy turns", async () => {
    const allRows = makeMixedTurnRows([15, 15, 15, 15, 15, 2, 2, 2, 2, 2]);
    const tailStartIndex = allRows.findIndex((row) => row.turnId === "turn-6");
    const wireRows = allRows.slice(tailStartIndex);
    const harness = createStoreHarness(allRows, { wireRows });
    await harness.connect();

    expect(windowTurnNumbers(harness.store)).toEqual([6, 7, 8, 9, 10]);
    expect(countConversationTurns(harness.store.getState().snapshot!.rows.window)).toBe(5);

    await harness.store.loadOlderTurns(5);

    expect(windowTurnNumbers(harness.store)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(countConversationTurns(harness.store.getState().snapshot!.rows.window)).toBe(10);
    expect(harness.store.getState().snapshot!.rows.window).toHaveLength(85);
    expect(harness.store.getState().snapshot!.rows.window[0]).toMatchObject({
      rowId: allRows[0]!.rowId,
      kind: "turnHeader",
    });
    expect(harness.store.getState().loadingOlder).toBe(false);
    expect(harness.rowsRange.mock.calls.length).toBeLessThanOrEqual(8);
    expect(hasOlderRows(harness.store.getState().snapshot)).toBe(false);
  });

  it("dedupes rowIds while merging fetched history and drops pages from a stale logEpoch", async () => {
    const allRows = makeRows(12);
    const harness = createStoreHarness(allRows);
    await harness.connect();
    const before = harness.store.getState().snapshot!.rows.window;
    const firstRowId = before[0]!.rowId;

    const duplicateFetch = allRows.filter(
      (row) => row.rowId >= firstRowId - 1 && row.rowId <= firstRowId + 2,
    );
    const merged = mergeOlderRows(before, duplicateFetch);
    expect(merged?.filter((row) => row.rowId < firstRowId).length).toBe(1);
    expect(new Set(merged?.map((row) => row.rowId)).size).toBe(merged?.length);

    harness.rowsRange.mockImplementationOnce(async (params) => {
      const eligible = allRows.filter((row) => row.rowId < (params.beforeRowId ?? Infinity));
      const rows = eligible.slice(-params.limit);
      return {
        rows,
        atSeq: 1,
        atRevision: 1,
        atLogEpoch: "epoch-b",
        hasMore: eligible.length > rows.length,
      };
    });
    await harness.store.loadOlderTurns();
    expect(harness.store.getState().snapshot!.rows.window).toBe(before);
    expect(harness.store.getState().loadingOlder).toBe(false);
  });

  it("completes only the missing header prefix of an incomplete leading turn", async () => {
    const allRows = makeRows(24);
    // 24 轮共 72 行；让快照尾窗从第 20 轮中间开始，触发首轮缺 turnHeader。
    const turn20HeaderIndex = allRows.findIndex((row) => row.turnId === "turn-20");
    const wireRows = allRows.slice(turn20HeaderIndex + 1, turn20HeaderIndex + 61);
    const harness = createStoreHarness(allRows, { wireRows });
    await harness.connect();

    const initialWindow = harness.store.getState().snapshot!.rows.window;
    expect(countConversationTurns(initialWindow)).toBe(5);
    expect(windowTurnNumbers(harness.store)).toEqual([20, 21, 22, 23, 24]);
    expect(initialWindow[0]?.turnId).toBe("turn-20");
    expect(initialWindow[0]?.kind).not.toBe("turnHeader");
    expect(shouldAutoLoadIncompleteLeadingTurn(harness.store.getState().snapshot, false)).toBe(true);

    await harness.store.completeLeadingTurnHeader();
    const device = harness.rowsRange.mock.calls[0]?.[0];
    expect(device?.limit).toBeGreaterThan(60);
    const completedWindow = harness.store.getState().snapshot!.rows.window;
    expect(completedWindow[0]?.turnId).toBe("turn-20");
    expect(completedWindow[0]?.kind).toBe("turnHeader");
    expect(countConversationTurns(completedWindow)).toBe(5);
    expect(windowTurnNumbers(harness.store)).toEqual([20, 21, 22, 23, 24]);
    expect(completedWindow.some((row) => row.turnId === "turn-19")).toBe(false);
    expect(shouldAutoLoadIncompleteLeadingTurn(harness.store.getState().snapshot, false)).toBe(false);
  });

  it("keeps the source array when trimming is unnecessary and selects only complete trailing turns", () => {
    const shortRows = makeRows(5);
    expect(sliceConversationRowsTailTurns(shortRows, 5)).toBe(shortRows);
    const longRows = makeRows(9);
    const trimmed = sliceConversationRowsTailTurns(longRows, 5);
    expect(countConversationTurns(trimmed)).toBe(5);
    expect(trimmed[0]?.turnId).toBe("turn-5");
    expect(trimmed[0]?.kind).toBe("turnHeader");

    const page = makeRows(5).slice(1);
    expect(selectOlderTurnPageRows(page, 5, 1, false)).toBeNull();
    expect(selectOlderTurnPageRows(page, 5, 1, true)).not.toBeNull();
  });

  it("only auto-prefetches older history on real user scroll", () => {
    const base = { scrollTop: 0, canLoadOlder: true, loadingOlder: false, triggerPx: 640 };
    expect(shouldTriggerLoadOlder({ ...base, source: "layout" })).toBe(false);
    expect(shouldTriggerLoadOlder({ ...base, source: "programmatic" })).toBe(false);
    expect(shouldTriggerLoadOlder({ ...base, source: "user" })).toBe(true);
    expect(shouldTriggerLoadOlder({ ...base, source: "user", loadingOlder: true })).toBe(false);
    expect(shouldTriggerLoadOlder({ ...base, source: "user", scrollTop: 641 })).toBe(false);
  });
});
