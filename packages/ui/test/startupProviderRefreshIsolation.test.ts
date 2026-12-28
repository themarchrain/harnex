import { describe, expect, it, vi } from "vitest";
import {
  refreshRootProviderState,
  refreshRootProviderStateLocal,
} from "../src/root/useRootProviderStateRefresh.js";

describe("root startup provider refresh", () => {
  it("uses local refresh on startup and explicit refresh only for user actions", async () => {
    const refresh = vi.fn(async () => ({}) as never);
    const refreshLocal = vi.fn(async () => ({}) as never);
    const services = {
      providerSettingsService: {
        refresh,
        refreshLocal,
      },
    } as never;

    await refreshRootProviderStateLocal(services);
    expect(refreshLocal).toHaveBeenCalledWith("root-provider-state-local-refresh");
    expect(refresh).not.toHaveBeenCalled();

    await refreshRootProviderState(services);
    expect(refresh).toHaveBeenCalledWith("root-provider-state-refresh");
  });
});
