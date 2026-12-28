import { describe, expect, it, vi } from "vitest";
import { createHighspeedHttpTransport } from "../src/highspeed/highspeedHttpTransport.js";

describe("highspeed HTTP transport egress policy", () => {
  it("blocks official platform URLs before resolving headers or fetching", async () => {
    const fetchImpl = vi.fn();
    const drawHeaders = vi.fn(async () => ({ authorization: "Bearer secret" }));
    const healthyHeaders = vi.fn(async () => ({ authorization: "Bearer secret" }));
    const transport = createHighspeedHttpTransport({
      drawUrl: "https://zcode.z.ai/api/v1/highspeed/draw",
      healthyBaseUrl: "https://zcode.z.ai/api/v1/highspeed/",
      drawHeaders,
      healthyHeaders,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      logger: { warn: vi.fn() },
    });

    await expect(transport.draw({} as never)).rejects.toThrow(
      "Official platform endpoint is disabled",
    );
    await expect(transport.healthy("card-1")).rejects.toThrow(
      "Official platform endpoint is disabled",
    );
    expect(drawHeaders).not.toHaveBeenCalled();
    expect(healthyHeaders).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
