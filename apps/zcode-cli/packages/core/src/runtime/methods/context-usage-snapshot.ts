import { zcodeContextUsageBreakdownSchema } from "@zcode/shared";
import type { ModelCompletePayload } from "@zcode/contracts";
import type { SessionEvent, TraceContext } from "../deps.js";
import {
  RewindScope,
  SESSION_ENTRY_CONTEXT_USAGE_BREAKDOWN,
  SessionEventType,
  contextUsageBreakdownEntryId,
  getModelUsageContextTokens,
  parseRewindTriggeredPayload,
  traceContextToLogContext,
} from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";

interface PersistedContextUsageBreakdownSnapshot {
  breakdown: unknown;
  used: number;
  contextWindow?: number;
}

export async function syncContextUsageBreakdownSnapshot(
  this: AgentRuntimeInternal,
  event: SessionEvent,
  traceContext: TraceContext,
): Promise<void> {
  if (!this.sessionStore) return;
  if (event.type === SessionEventType.ModelComplete) {
    await persistContextUsageBreakdownSnapshot.call(this, event, traceContext);
    return;
  }
  if (shouldClearContextUsageSnapshot(event)) {
    await clearContextUsageBreakdownSnapshot.call(this, event, traceContext);
  }
}

async function persistContextUsageBreakdownSnapshot(
  this: AgentRuntimeInternal,
  event: SessionEvent,
  traceContext: TraceContext,
): Promise<void> {
  const payload = event.payload as Partial<ModelCompletePayload>;
  if (payload.querySource !== undefined && payload.querySource !== "main_turn") return;
  const parsed = zcodeContextUsageBreakdownSchema.safeParse(payload.contextUsageBreakdown);
  if (!parsed.success || parsed.data.length === 0) return;
  const used = getModelUsageContextTokens(payload.usage);
  if (used === undefined) return;
  const contextWindow = positiveInteger(payload.contextWindow);
  try {
    await this.sessionStore?.saveSessionEntry?.({
      id: contextUsageBreakdownEntryId(event.sessionId),
      sessionID: event.sessionId,
      type: SESSION_ENTRY_CONTEXT_USAGE_BREAKDOWN,
      touchSession: false,
      time: {
        created: event.timestamp.getTime(),
        updated: event.timestamp.getTime(),
      },
      data: {
        breakdown: parsed.data,
        used,
        ...(contextWindow !== undefined ? { contextWindow } : {}),
      } satisfies PersistedContextUsageBreakdownSnapshot,
    });
  } catch (error) {
    this.logger?.warn("Failed to persist context usage breakdown snapshot", {
      ...traceContextToLogContext(traceContext),
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "context_usage_breakdown.persist_failed",
      module: "core.runtime",
      sessionEventType: event.type,
      status: "failed",
    });
  }
}

export function shouldClearContextUsageSnapshot(event: SessionEvent): boolean {
  if (
    event.type === SessionEventType.CompactBoundary ||
    event.type === SessionEventType.SessionCompacted
  ) {
    return true;
  }
  if (event.type === SessionEventType.CompactCompleted) {
    return (event.payload as { status?: string } | undefined)?.status === "completed";
  }
  if (event.type !== SessionEventType.RewindTriggered) return false;
  try {
    const payload = parseRewindTriggeredPayload(event.payload);
    const committedConversation =
      (payload.branchGeneration !== undefined && payload.branchCutAfterMessageId !== undefined) ||
      payload.createdMessageId !== undefined;
    return (
      (payload.scope === RewindScope.Conversation || payload.scope === RewindScope.Both) &&
      committedConversation
    );
  } catch {
    return false;
  }
}

async function clearContextUsageBreakdownSnapshot(
  this: AgentRuntimeInternal,
  event: SessionEvent,
  traceContext: TraceContext,
): Promise<void> {
  const store = this.sessionStore;
  if (!store) return;
  const id = contextUsageBreakdownEntryId(event.sessionId);
  try {
    if (store.deleteSessionEntry) {
      await store.deleteSessionEntry({ id, sessionID: event.sessionId });
      return;
    }
    if (store.saveSessionEntry) {
      // 旧宿主没有删除接口时写入空快照覆盖，读取端按非法/空 breakdown 忽略。
      await store.saveSessionEntry({
        id,
        sessionID: event.sessionId,
        type: SESSION_ENTRY_CONTEXT_USAGE_BREAKDOWN,
        touchSession: false,
        time: { created: event.timestamp.getTime(), updated: event.timestamp.getTime() },
        data: { breakdown: [], used: 0 } satisfies PersistedContextUsageBreakdownSnapshot,
      });
    }
  } catch (error) {
    this.logger?.warn("Failed to clear context usage breakdown snapshot", {
      ...traceContextToLogContext(traceContext),
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "context_usage_breakdown.clear_failed",
      module: "core.runtime",
      sessionEventType: event.type,
      status: "failed",
    });
  }
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}
