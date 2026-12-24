import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionDebugSnapshot } from "@zcode/shared";
import {
  readSessionDebugView,
  subscribeSessionDebug,
  SESSION_DEBUG_REFRESH_INTERVAL_MS,
} from "@/hooks/useSessionDebug.js";

function snapshot(sessionId: string): SessionDebugSnapshot {
  return { sessionId, rounds: [], networkEntries: [], cache: null };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("useSessionDebug shared subscription store", () => {
  it("shares one polling loop across consumers and stops after the last unsubscribe", async () => {
    vi.useFakeTimers();
    const data = snapshot("session-1");
    const readSessionDebug = vi.fn().mockResolvedValue(data);
    const client = { readSessionDebug };
    const input = {
      client,
      workspacePath: "/workspace",
      workspaceIdentity: "ws-1",
      sessionId: "session-1",
    };
    const first = vi.fn();
    const second = vi.fn();

    const unsubscribeFirst = subscribeSessionDebug(input, first);
    const unsubscribeSecond = subscribeSessionDebug(input, second);

    expect(readSessionDebug).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(readSessionDebugView(client, input)?.data).toBe(data);

    await vi.advanceTimersByTimeAsync(SESSION_DEBUG_REFRESH_INTERVAL_MS);
    expect(readSessionDebug).toHaveBeenCalledTimes(2);

    unsubscribeFirst();
    await vi.advanceTimersByTimeAsync(SESSION_DEBUG_REFRESH_INTERVAL_MS);
    expect(readSessionDebug).toHaveBeenCalledTimes(3);

    unsubscribeSecond();
    await vi.advanceTimersByTimeAsync(SESSION_DEBUG_REFRESH_INTERVAL_MS * 3);
    expect(readSessionDebug).toHaveBeenCalledTimes(3);
    expect(readSessionDebugView(client, input)).toBeNull();
  });

  it("isolates subscriptions by workspace and session, and preserves data on errors", async () => {
    vi.useFakeTimers();
    const readSessionDebug = vi
      .fn()
      .mockResolvedValueOnce(snapshot("session-1"))
      .mockRejectedValue(new Error("offline"));
    const client = { readSessionDebug };
    const inputA = { client, workspacePath: "/workspace", sessionId: "session-1" };
    const inputB = { client, workspacePath: "/workspace-b", sessionId: "session-1" };
    const listenerA = vi.fn();
    const listenerB = vi.fn();

    const unsubscribeA = subscribeSessionDebug(inputA, listenerA);
    const unsubscribeB = subscribeSessionDebug(inputB, listenerB);
    expect(readSessionDebug).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(0);
    expect(readSessionDebugView(client, inputA)?.data?.sessionId).toBe("session-1");
    expect(readSessionDebugView(client, inputB)?.error).toBe(true);
    expect(readSessionDebugView(client, inputB)?.data).toBeNull();

    await vi.advanceTimersByTimeAsync(SESSION_DEBUG_REFRESH_INTERVAL_MS);
    expect(readSessionDebugView(client, inputA)?.data?.sessionId).toBe("session-1");
    expect(readSessionDebugView(client, inputA)?.error).toBe(true);

    unsubscribeA();
    unsubscribeB();
  });
});
