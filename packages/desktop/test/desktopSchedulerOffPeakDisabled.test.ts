import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  automationClose: vi.fn(),
  automationClaimDue: vi.fn(async () => []),
  automationClaimManualRuns: vi.fn(async () => []),
  automationEnsureReady: vi.fn(async () => {}),
  offPeakClaimDue: vi.fn(async () => []),
  offPeakClose: vi.fn(),
  offPeakConstructor: vi.fn(),
  offPeakCountActive: vi.fn(async () => 0),
  offPeakRecoverInterrupted: vi.fn(async () => 0),
  offPeakReleaseClaim: vi.fn(async () => {}),
}));

vi.mock("@zcode/services/node", () => ({
  AutomationRepo: class {
    ensureReady = mocks.automationEnsureReady;
    claimDue = mocks.automationClaimDue;
    claimManualRuns = mocks.automationClaimManualRuns;
    close = mocks.automationClose;
  },
  OffPeakTaskRepo: class {
    constructor() {
      mocks.offPeakConstructor();
    }
    recoverInterrupted = mocks.offPeakRecoverInterrupted;
    claimDue = mocks.offPeakClaimDue;
    countActive = mocks.offPeakCountActive;
    releaseClaim = mocks.offPeakReleaseClaim;
    close = mocks.offPeakClose;
  },
  computeAutomationNextRunAt: vi.fn(() => 0),
  isOneShotAutomation: vi.fn(() => false),
}));

const parentPortDescriptor = Object.getOwnPropertyDescriptor(process, "parentPort");

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (parentPortDescriptor) {
    Object.defineProperty(process, "parentPort", parentPortDescriptor);
  } else {
    delete (process as typeof process & { parentPort?: unknown }).parentPort;
  }
});

describe("desktop scheduler off-peak disable", () => {
  it("keeps polling scheduled tasks without recovering or claiming off-peak tasks", async () => {
    const posted: unknown[] = [];
    const fakeParentPort = {
      on: vi.fn(),
      postMessage: vi.fn((message: unknown) => {
        posted.push(message);
      }),
    };
    Object.defineProperty(process, "parentPort", {
      configurable: true,
      writable: true,
      value: fakeParentPort,
    });
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval").mockReturnValue(1 as never);
    const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval").mockImplementation(() => {});

    vi.resetModules();
    await import("../src/scheduler/index.js");
    await vi.waitFor(() => expect(mocks.automationClaimDue).toHaveBeenCalledTimes(1));

    expect(mocks.automationEnsureReady).toHaveBeenCalledTimes(1);
    expect(mocks.automationClaimManualRuns).toHaveBeenCalledTimes(1);
    expect(mocks.offPeakConstructor).not.toHaveBeenCalled();
    expect(mocks.offPeakRecoverInterrupted).not.toHaveBeenCalled();
    expect(mocks.offPeakClaimDue).not.toHaveBeenCalled();
    expect(mocks.offPeakCountActive).not.toHaveBeenCalled();
    expect(mocks.offPeakReleaseClaim).not.toHaveBeenCalled();
    expect(mocks.offPeakClose).not.toHaveBeenCalled();
    expect(
      posted.some(
        (message) =>
          typeof message === "object" &&
          message !== null &&
          "type" in message &&
          (message.type === "offpeak-dispatch-request" || message.type === "offpeak-active-count"),
      ),
    ).toBe(false);
    expect(posted).toContainEqual({
      type: "scheduler-log",
      level: "info",
      message: "cron scheduler started",
    });
    expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 20_000);
    expect(clearIntervalSpy).not.toHaveBeenCalled();
  });
});
