import {
  SESSION_ENTRY_LATEST_TURN_METRICS,
  SessionEventType,
  latestTurnMetricsEntryId,
} from "@zcode/contracts";
import { calculateOutputTps } from "@zcode/shared";
import type { SessionEvent, TraceContext } from "../deps.js";
import { traceContextToLogContext } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { shouldClearContextUsageSnapshot } from "./context-usage-snapshot.js";

interface PersistedLatestTurnMetricsSnapshot {
  eventKey: string;
  requestId: string;
  recordedAt: number;
  tokensPerSecond: number | null;
  timeToFirstContentMs: number | null;
  generationDurationMs: number | null;
  hitRate: number | null;
}

interface CompletedRequestPayload {
  type?: string;
  querySource?: string;
  requestId?: string;
  timestamp?: string;
  durationMs?: number;
  timeToFirstContentMs?: number;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
  };
}

export async function syncLatestTurnMetricsSnapshot(
  this: AgentRuntimeInternal,
  event: SessionEvent,
  traceContext: TraceContext,
): Promise<void> {
  if (!this.sessionStore) return;
  if (event.type === SessionEventType.ModelNetworkStatus) {
    await persistLatestTurnMetricsSnapshot.call(this, event, traceContext);
    return;
  }
  if (shouldClearContextUsageSnapshot(event)) {
    await clearLatestTurnMetricsSnapshot.call(this, event, traceContext);
  }
}

async function persistLatestTurnMetricsSnapshot(
  this: AgentRuntimeInternal,
  event: SessionEvent,
  traceContext: TraceContext,
): Promise<void> {
  const payload = event.payload as CompletedRequestPayload;
  if (payload.type !== "model_request_completed" || payload.querySource !== "main_turn") return;
  if (typeof payload.requestId !== "string" || payload.requestId.length === 0) return;
  const usage = payload.usage;
  const inputTokens = nonNegativeToken(usage?.inputTokens);
  const outputTokens = nonNegativeToken(usage?.outputTokens);
  const cacheReadTokens = nonNegativeToken(usage?.cacheReadTokens);
  const duration = nonNegativeToken(payload.durationMs);
  const first = nonNegativeToken(payload.timeToFirstContentMs);
  const generationDurationMs =
    duration !== undefined && first !== undefined && duration > first ? duration - first : null;
  const parsedAt =
    typeof payload.timestamp === "string" ? Date.parse(payload.timestamp) : Number.NaN;
  const recordedAt = Number.isFinite(parsedAt) ? parsedAt : event.timestamp.getTime();
  if (!Number.isFinite(recordedAt) || recordedAt < 0) return;
  const tokensPerSecond = calculateOutputTps(outputTokens, generationDurationMs);
  const timeToFirstContentMs = first ?? null;
  const hitRate =
    inputTokens !== undefined && inputTokens > 0 && cacheReadTokens !== undefined
      ? cacheReadTokens / inputTokens
      : null;
  if (tokensPerSecond === null && timeToFirstContentMs === null && hitRate === null) return;
  try {
    await this.sessionStore?.saveSessionEntry?.({
      id: latestTurnMetricsEntryId(event.sessionId),
      sessionID: event.sessionId,
      type: SESSION_ENTRY_LATEST_TURN_METRICS,
      touchSession: false,
      time: {
        created: event.timestamp.getTime(),
        updated: event.timestamp.getTime(),
      },
      data: {
        eventKey: String(event.id),
        requestId: payload.requestId,
        recordedAt,
        tokensPerSecond,
        timeToFirstContentMs,
        generationDurationMs,
        hitRate,
      } satisfies PersistedLatestTurnMetricsSnapshot,
    });
  } catch (error) {
    this.logger?.warn("Failed to persist latest turn metrics snapshot", {
      ...traceContextToLogContext(traceContext),
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "latest_turn_metrics.persist_failed",
      module: "core.runtime",
      sessionEventType: event.type,
      status: "failed",
    });
  }
}

async function clearLatestTurnMetricsSnapshot(
  this: AgentRuntimeInternal,
  event: SessionEvent,
  traceContext: TraceContext,
): Promise<void> {
  const store = this.sessionStore;
  if (!store) return;
  const id = latestTurnMetricsEntryId(event.sessionId);
  try {
    if (store.deleteSessionEntry) {
      await store.deleteSessionEntry({ id, sessionID: event.sessionId });
      return;
    }
    if (store.saveSessionEntry) {
      // 旧宿主没有删除接口时写入空墓碑覆盖，读取端按缺字段或全空指标忽略。
      await store.saveSessionEntry({
        id,
        sessionID: event.sessionId,
        type: SESSION_ENTRY_LATEST_TURN_METRICS,
        touchSession: false,
        time: { created: event.timestamp.getTime(), updated: event.timestamp.getTime() },
        data: {
          tokensPerSecond: null,
          timeToFirstContentMs: null,
          generationDurationMs: null,
          hitRate: null,
        },
      });
    }
  } catch (error) {
    this.logger?.warn("Failed to clear latest turn metrics snapshot", {
      ...traceContextToLogContext(traceContext),
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "latest_turn_metrics.clear_failed",
      module: "core.runtime",
      sessionEventType: event.type,
      status: "failed",
    });
  }
}

function nonNegativeToken(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}
