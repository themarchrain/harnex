import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { SessionDebugSnapshot } from "@zcode/shared";
import { useServices } from "@/hooks/useServices.js";

export const SESSION_DEBUG_REFRESH_INTERVAL_MS = 1000;
const EMPTY_DEBUG: Pick<SessionDebugSnapshot, "rounds" | "networkEntries" | "cache"> = {
  rounds: [],
  networkEntries: [],
  cache: null,
};
const EMPTY_VIEW: SessionDebugView = { data: null, error: false };

export interface SessionDebugQueryClient {
  readSessionDebug(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    sessionId: string;
  }): Promise<SessionDebugSnapshot>;
}

export interface SessionDebugView {
  data: SessionDebugSnapshot | null;
  error: boolean;
}

interface SessionDebugEntry {
  client: SessionDebugQueryClient;
  params: {
    workspacePath: string;
    workspaceIdentity?: string;
    sessionId: string;
  };
  listeners: Set<() => void>;
  view: SessionDebugView;
  timer: ReturnType<typeof setTimeout> | undefined;
  inFlight: boolean;
  disposed: boolean;
}

// 同一 (workspace, session) 共用一条轮询；按 client 实例隔离，避免工作区切换后共享旧连接状态。
const entriesByClient = new WeakMap<object, Map<string, SessionDebugEntry>>();

function scopeKeyFor(
  workspacePath: string,
  workspaceIdentity: string | undefined,
  sessionId: string,
): string {
  return JSON.stringify([workspaceIdentity?.trim() || workspacePath, sessionId]);
}

function entriesFor(client: SessionDebugQueryClient): Map<string, SessionDebugEntry> {
  let entries = entriesByClient.get(client);
  if (!entries) {
    entries = new Map();
    entriesByClient.set(client, entries);
  }
  return entries;
}

function notify(entry: SessionDebugEntry): void {
  for (const listener of [...entry.listeners]) {
    listener();
  }
}

function scheduleRefresh(entry: SessionDebugEntry): void {
  if (entry.disposed || entry.listeners.size === 0 || entry.inFlight || entry.timer !== undefined) {
    return;
  }
  entry.timer = setTimeout(() => {
    entry.timer = undefined;
    void refresh(entry);
  }, SESSION_DEBUG_REFRESH_INTERVAL_MS);
}

async function refresh(entry: SessionDebugEntry): Promise<void> {
  if (entry.disposed || entry.listeners.size === 0 || entry.inFlight) {
    return;
  }
  entry.inFlight = true;
  try {
    const data = await entry.client.readSessionDebug(entry.params);
    if (entry.disposed || entry.listeners.size === 0) {
      return;
    }
    entry.view = { data, error: false };
    notify(entry);
  } catch {
    if (entry.disposed || entry.listeners.size === 0) {
      return;
    }
    entry.view = { data: entry.view.data, error: true };
    notify(entry);
  } finally {
    entry.inFlight = false;
    if (!entry.disposed && entry.listeners.size > 0) {
      scheduleRefresh(entry);
    }
  }
}

export function subscribeSessionDebug(
  input: {
    client: SessionDebugQueryClient;
    workspacePath: string;
    workspaceIdentity?: string;
    sessionId: string;
  },
  listener: () => void,
): () => void {
  const entries = entriesFor(input.client);
  const key = scopeKeyFor(input.workspacePath, input.workspaceIdentity, input.sessionId);
  let entry = entries.get(key);
  if (!entry) {
    entry = {
      client: input.client,
      params: {
        workspacePath: input.workspacePath,
        ...(input.workspaceIdentity !== undefined
          ? { workspaceIdentity: input.workspaceIdentity }
          : {}),
        sessionId: input.sessionId,
      },
      listeners: new Set(),
      view: EMPTY_VIEW,
      timer: undefined,
      inFlight: false,
      disposed: false,
    };
    entries.set(key, entry);
  }
  entry.listeners.add(listener);
  if (entry.listeners.size === 1) {
    void refresh(entry);
  }
  return () => {
    const current = entries.get(key);
    if (!current) {
      return;
    }
    current.listeners.delete(listener);
    if (current.listeners.size > 0) {
      return;
    }
    current.disposed = true;
    if (current.timer !== undefined) {
      clearTimeout(current.timer);
      current.timer = undefined;
    }
    entries.delete(key);
  };
}

export function readSessionDebugView(
  client: SessionDebugQueryClient,
  input: {
    workspacePath: string;
    workspaceIdentity?: string;
    sessionId: string;
  },
): SessionDebugView | null {
  const key = scopeKeyFor(input.workspacePath, input.workspaceIdentity, input.sessionId);
  return entriesByClient.get(client)?.get(key)?.view ?? null;
}

export function useSessionDebug({
  workspacePath,
  workspaceIdentity,
  taskId,
  enabled = true,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  taskId: string | null;
  enabled?: boolean;
}) {
  const { zcodeAgentService } = useServices();
  const active = enabled && taskId !== null && taskId.length > 0;
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!active || !taskId) {
        return () => {};
      }
      return subscribeSessionDebug(
        {
          client: zcodeAgentService,
          workspacePath,
          workspaceIdentity,
          sessionId: taskId,
        },
        listener,
      );
    },
    [active, taskId, workspaceIdentity, workspacePath, zcodeAgentService],
  );
  const getSnapshot = useCallback(() => {
    if (!active || !taskId) {
      return EMPTY_VIEW;
    }
    return (
      readSessionDebugView(zcodeAgentService, {
        workspacePath,
        workspaceIdentity,
        sessionId: taskId,
      }) ?? EMPTY_VIEW
    );
  }, [active, taskId, workspaceIdentity, workspacePath, zcodeAgentService]);
  const view = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return useMemo(
    () => ({
      ...(view.data ?? EMPTY_DEBUG),
      error: view.error,
    }),
    [view],
  );
}
