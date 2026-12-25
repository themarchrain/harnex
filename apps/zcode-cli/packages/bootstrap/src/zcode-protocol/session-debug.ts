import {
  RewindScope,
  SESSION_ENTRY_LATEST_TURN_METRICS,
  SessionEventType,
  latestTurnMetricsEntryId,
  parseRewindTriggeredPayload,
  type ModelNetworkStatusPayload,
  type SessionEvent,
  type SessionId,
} from "@zcode/contracts";
import {
  SESSION_DEBUG_LIMITS,
  calculateOutputTps,
  sessionDebugParamsSchema,
  sessionDebugRoundSchema,
  zcodeTaskNetworkDebugStatusFromPayload,
  type SessionDebugSnapshot,
} from "@zcode/shared";
import { requireSession, type ZCodeProtocolAgentServerContext } from "./server-types.js";

type SessionRecord = { app: { sessionId: string } };
type SessionDebugRound = SessionDebugSnapshot["rounds"][number];
interface Observation {
  snapshot: SessionDebugSnapshot;
  seenEvents: Set<string>;
  completedRequests: Set<string>;
  hasUnknownCacheUsage: boolean;
  coldRead: boolean;
  metricsVersion: number;
}
// 旁路记录跟随 CLI record 回收，不挂到聊天投影、轮次事实或已提交输入队列上。
const observations = new WeakMap<SessionRecord, Observation>();
const MAX_HEADER_COUNT = 32;
const MAX_HEADER_VALUE_LENGTH = 512;
const MAX_MESSAGE_LENGTH = 2048;

function emptySnapshot(sessionId: string): SessionDebugSnapshot {
  return { sessionId, rounds: [], networkEntries: [], cache: null };
}
function ensureObservation(record: SessionRecord): Observation {
  let observation = observations.get(record);
  if (!observation) {
    observation = {
      snapshot: emptySnapshot(record.app.sessionId),
      seenEvents: new Set(),
      completedRequests: new Set(),
      hasUnknownCacheUsage: false,
      coldRead: false,
      metricsVersion: 0,
    };
    observations.set(record, observation);
  }
  return observation;
}
function remember(keys: Set<string>, key: string): boolean {
  if (keys.has(key)) return false;
  keys.add(key);
  if (keys.size > SESSION_DEBUG_LIMITS.dedupe) keys.delete(keys.values().next().value!);
  return true;
}
function boundedHeaders(headers: Record<string, string>): Record<string, string> {
  // adapter 已脱敏；此处只限制调试响应体积，不保存正文，也不复制无限大小的 headers。
  return Object.fromEntries(
    Object.entries(headers)
      .slice(0, MAX_HEADER_COUNT)
      .map(([key, value]) => [
        key.slice(0, MAX_HEADER_VALUE_LENGTH),
        value.slice(0, MAX_HEADER_VALUE_LENGTH),
      ]),
  );
}
function token(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : undefined;
}
function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
function clearsSessionMetricsRounds(event: SessionEvent): boolean {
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
function parseLatestTurnMetricsRound(data: unknown): SessionDebugRound | undefined {
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
  const record = data as Record<string, unknown>;
  if (typeof record.eventKey !== "string" || typeof record.requestId !== "string") return undefined;
  const nullableMetric = (value: unknown): value is number | null =>
    value === null || isNonNegativeFinite(value);
  const { tokensPerSecond, timeToFirstContentMs, generationDurationMs, hitRate } = record;
  if (
    !isNonNegativeFinite(record.recordedAt) ||
    !nullableMetric(tokensPerSecond) ||
    !nullableMetric(timeToFirstContentMs) ||
    !nullableMetric(generationDurationMs) ||
    !nullableMetric(hitRate)
  ) {
    return undefined;
  }
  if (tokensPerSecond === null && timeToFirstContentMs === null && hitRate === null) {
    return undefined;
  }
  const parsed = sessionDebugRoundSchema.safeParse({
    eventKey: record.eventKey,
    requestId: record.requestId,
    requestIndex: 1,
    recordedAt: record.recordedAt,
    usage: {},
    hitRate,
    timeToFirstContentMs,
    generationDurationMs,
    tokensPerSecond,
  });
  return parsed.success ? parsed.data : undefined;
}

export function observeSessionDebug(record: SessionRecord, event: SessionEvent): void {
  if (String(event.sessionId) !== record.app.sessionId) return;
  if (clearsSessionMetricsRounds(event)) {
    const observation = ensureObservation(record);
    observation.snapshot.rounds = [];
    observation.coldRead = true;
    observation.metricsVersion += 1;
    return;
  }
  if (event.type !== SessionEventType.ModelNetworkStatus) return;
  const payload = event.payload as ModelNetworkStatusPayload;
  const mapped = zcodeTaskNetworkDebugStatusFromPayload({
    taskId: record.app.sessionId,
    traceId: event.traceId,
    eventId: String(event.id),
    payload: { ...payload, model: { providerId: payload.providerId, modelId: payload.modelId } },
  });
  if (!mapped) return;
  const observation = ensureObservation(record);
  if (!remember(observation.seenEvents, String(event.id))) return;
  const { type: _type, taskId: _taskId, eventId: _eventId, inputId: _inputId, ...entry } = mapped;
  const parsedAt = Date.parse(payload.timestamp);
  const recordedAt = Number.isFinite(parsedAt) ? parsedAt : event.timestamp.getTime();
  const state = observation.snapshot;
  state.networkEntries = [
    ...state.networkEntries,
    {
      ...entry,
      recordedAt,
      // maxAttempts=0 表示无限重试，旧映射器会丢掉它，调试面必须保留。
      maxAttempts: payload.maxAttempts,
      requestHeaders: boundedHeaders(entry.requestHeaders),
      responseHeaders: boundedHeaders(entry.responseHeaders),
      ...(entry.message ? { message: entry.message.slice(0, MAX_MESSAGE_LENGTH) } : {}),
    },
  ].slice(-SESSION_DEBUG_LIMITS.network);
  if (
    payload.type !== "model_request_completed" ||
    payload.querySource !== "main_turn" ||
    !remember(observation.completedRequests, payload.requestId)
  )
    return;
  const usage = payload.usage;
  const inputTokens = token(usage?.inputTokens);
  const outputTokens = token(usage?.outputTokens);
  const cacheReadTokens = token(usage?.cacheReadTokens);
  const duration = token(payload.durationMs);
  const first = token(payload.timeToFirstContentMs);
  const generationDurationMs =
    duration !== undefined && first !== undefined && duration > first ? duration - first : null;
  observation.hasUnknownCacheUsage ||= inputTokens === undefined || cacheReadTokens === undefined;
  const previous = state.cache;
  const totalInputTokens = (previous?.totalInputTokens ?? 0) + (inputTokens ?? 0);
  const totalCacheReadTokens = (previous?.totalCacheReadTokens ?? 0) + (cacheReadTokens ?? 0);
  const requestIndex = (previous?.hitRateRequestCount ?? 0) + 1;
  state.cache = {
    hitRateRequestCount: requestIndex,
    totalInputTokens,
    totalCacheReadTokens,
    hitRate:
      !observation.hasUnknownCacheUsage && totalInputTokens > 0
        ? totalCacheReadTokens / totalInputTokens
        : null,
  };
  state.rounds = [
    ...state.rounds,
    {
      eventKey: String(event.id),
      requestId: payload.requestId,
      requestIndex,
      recordedAt,
      usage: {
        inputTokens,
        outputTokens,
        totalTokens:
          token(usage?.totalTokens) ??
          (inputTokens !== undefined && outputTokens !== undefined
            ? inputTokens + outputTokens
            : undefined),
        reasoningTokens: token(usage?.reasoningTokens),
        cachedInputTokens: cacheReadTokens,
        cachedWriteInputTokens: token(usage?.cacheWriteTokens),
      },
      hitRate:
        inputTokens !== undefined && inputTokens > 0 && cacheReadTokens !== undefined
          ? cacheReadTokens / inputTokens
          : null,
      timeToFirstContentMs: first ?? null,
      generationDurationMs,
      tokensPerSecond: calculateOutputTps(outputTokens, generationDurationMs),
    },
  ].slice(-SESSION_DEBUG_LIMITS.rounds);
}

export function readSessionDebug(record: SessionRecord): SessionDebugSnapshot {
  return observations.get(record)?.snapshot ?? emptySnapshot(record.app.sessionId);
}

async function readPersistedLatestTurnMetrics(
  context: ZCodeProtocolAgentServerContext,
  sessionId: string,
): Promise<SessionDebugRound | undefined> {
  const store = context.deps?.sessionStore;
  if (!store?.sessionEntries) return undefined;
  try {
    const entries = await store.sessionEntries({
      sessionID: sessionId as SessionId,
      type: SESSION_ENTRY_LATEST_TURN_METRICS,
    });
    const entry = entries.find((candidate) => candidate.id === latestTurnMetricsEntryId(sessionId));
    return parseLatestTurnMetricsRound(entry?.data);
  } catch (error) {
    context.logger?.warn("Failed to read latest turn metrics snapshot", {
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "zcode_protocol.session_debug.latest_turn_metrics_read_failed",
      sessionId,
    });
    return undefined;
  }
}

export async function querySessionDebug(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SessionDebugSnapshot> {
  const params = sessionDebugParamsSchema.parse(rawParams);
  const record = requireSession(context, params.sessionId);
  let observation = observations.get(record);
  if (observation && (observation.coldRead || observation.snapshot.rounds.length > 0)) {
    return observation.snapshot;
  }
  if (!observation) {
    observation = ensureObservation(record);
  }
  observation.coldRead = true;
  const metricsVersion = observation.metricsVersion;
  const restored = await readPersistedLatestTurnMetrics(context, record.app.sessionId);
  // 只接受冷读期间未被实时事件改写过的结果。
  if (
    restored &&
    observation.metricsVersion === metricsVersion &&
    observation.snapshot.rounds.length === 0
  ) {
    observation.snapshot = { ...observation.snapshot, rounds: [restored] };
  }
  return observation.snapshot;
}
