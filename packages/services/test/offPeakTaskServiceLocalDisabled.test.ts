import { describe, expect, it, vi } from "vitest";
import { OffPeakTaskService } from "../src/session/offPeakTaskService.js";

describe("OffPeakTaskService local disabled mode", () => {
  it("returns disabled or empty results without outbound requests or background timers", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    try {
      const service = new OffPeakTaskService();

      await expect(service.getCodingPlanSupport()).resolves.toEqual({
        supported: false,
        reason: "connection_unavailable",
      });
      await expect(service.getTakeNumberAvailability()).resolves.toEqual({ canTakeNumber: false });
      await expect(
        service.createTask({
          title: "disabled",
          prompt: "disabled",
        } as never),
      ).resolves.toMatchObject({
        ok: false,
        errorCode: "offpeak_disabled",
      });
      await expect(service.list()).resolves.toEqual([]);
      await expect(service.get("task-1")).resolves.toBeNull();
      await expect(service.cancelTask("task-1")).resolves.toBeNull();
      await expect(service.pauseTask("task-1")).resolves.toBeNull();
      await expect(service.continueTask("task-1")).resolves.toBeNull();
      await expect(service.updateTask("task-1", { title: "changed" })).resolves.toBeNull();
      await expect(service.deleteHistory("task-1")).resolves.toBeNull();
      await expect(service.deleteTask("task-1")).resolves.toBeUndefined();

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(setIntervalSpy).not.toHaveBeenCalled();
      service.disposeAll();
    } finally {
      vi.unstubAllGlobals();
      setIntervalSpy.mockRestore();
    }
  });
});
