import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertOfficialPlatformBlocked,
  isOfficialPlatformUrl,
  shouldBlockOfficialPlatformUrl,
} from "@zcode/shared";
import { downloadZCodeBuiltinRelease } from "../../provider-node/src/zcode-builtin-download.js";
import { createTelemetryCore } from "../../services/src/telemetry/telemetryCore.js";
import {
  initArmsBrowserRumOnce,
  scheduleArmsBrowserRumInit,
} from "../src/shared/armsBrowserInit.js";
import {
  prepareZCodeTelemetryEnv,
  shutdownZCodeTelemetry,
} from "../../../apps/zcode-cli/packages/bootstrap/src/telemetry-bootstrap.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("official platform egress policy", () => {
  it.each([
    "https://zcode.z.ai",
    "https://zcode.z.ai/api/v1/event/report",
    "http://api.zcode.z.ai/api/v1/oauth/cli/init",
    "https://deep.api.zcode.z.ai/path",
    "https://cdn-zcode.z.ai/zcode/provider.json",
    "https://assets.CDN-ZCODE.Z.AI./icon.png",
  ])("blocks official platform URL %s", (url) => {
    expect(isOfficialPlatformUrl(url)).toBe(true);
    expect(shouldBlockOfficialPlatformUrl(url)).toBe(true);
    expect(() => assertOfficialPlatformBlocked(url)).toThrow(
      "Official platform endpoint is disabled",
    );
  });

  it.each([
    "https://api.openai.com/v1/models",
    "https://api.anthropic.com/v1/messages",
    "https://open.bigmodel.cn/api/anthropic/v1/messages",
    "https://api.z.ai/api/anthropic/v1/messages",
    "http://127.0.0.1:8080/v1/messages",
    "http://localhost:3000/v1/models",
    "https://gateway.example.test/api/v1/messages",
  ])("allows third-party or local URL %s", (url) => {
    expect(isOfficialPlatformUrl(url)).toBe(false);
    expect(shouldBlockOfficialPlatformUrl(url)).toBe(false);
    expect(() => assertOfficialPlatformBlocked(url)).not.toThrow();
  });
});

describe("telemetry network paths", () => {
  it("keeps local deviceMid state without sending telemetryCore events", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "zcode-telemetry-circuit-"));
    const fetchImpl = vi.fn(() => {
      throw new Error("unexpected telemetry request");
    });
    try {
      const core = createTelemetryCore({
        fetchImpl: fetchImpl as unknown as typeof fetch,
        homeDir,
        now: () => Date.parse("2026-12-24T12:00:00Z"),
        randomUUID: () => "11111111-1111-4111-8111-111111111111",
      });
      const context = {
        clientLanguage: "zh-CN",
        clientTimezone: "Asia/Shanghai",
        screenResolution: "1920x1080",
        uiMode: "desktop",
      } as const;

      await core.reportEvent({
        context,
        elementName: "send_btn",
        eventRegion: "app",
        eventType: "ck",
        eventExtraDetail: { source: "test" },
        userId: "user-test",
      });
      await core.reportAppLaunch(context);
      await core.reportAppDailyActive(context);
      await core.flushPendingReports({ timeoutMs: 100 });

      expect(fetchImpl).not.toHaveBeenCalled();
      const state = JSON.parse(
        await readFile(join(homeDir, ".harnex", "v2", "telemetry-state.json"), "utf8"),
      ) as Record<string, unknown>;
      expect(state.deviceMid).toBe("11111111-1111-4111-8111-111111111111");
    } finally {
      await rm(homeDir, { force: true, recursive: true });
    }
  });

  it("keeps browser RUM initialization a no-op", async () => {
    const fetchImpl = vi.fn(() => {
      throw new Error("unexpected RUM request");
    });
    vi.stubGlobal("fetch", fetchImpl);
    expect(initArmsBrowserRumOnce("production")).toBe(false);
    expect(() => scheduleArmsBrowserRumInit("production", 2)).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("strips OTLP telemetry env without starting exporters", async () => {
    const fetchImpl = vi.fn(() => {
      throw new Error("unexpected telemetry exporter request");
    });
    vi.stubGlobal("fetch", fetchImpl);
    const env = await prepareZCodeTelemetryEnv({
      KEEP_ME: "1",
      ZCODE_TELEMETRY_DEVICE_MID: "device-test",
      OTEL_EXPORTER_OTLP_ENDPOINT: "https://otel.example.com",
      OTEL_EXPORTER_OTLP_HEADERS: "authorization=Bearer test",
      ZCODE_PACKAGED_AGENT_OTEL_ENDPOINT: "https://arms.example.com/otlp",
    });
    expect(env).toEqual({
      KEEP_ME: "1",
      ZCODE_TELEMETRY_DEVICE_MID: "device-test",
    });
    await expect(shutdownZCodeTelemetry()).resolves.toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("official builtin provider download", () => {
  it("returns missing for official endpoint without issuing requests", async () => {
    const request = vi.fn(async () => {
      throw new Error("unexpected builtin request");
    });
    const result = await downloadZCodeBuiltinRelease({
      endpointOrigin: "https://zcode.z.ai",
      appVersion: "4.2.0",
      platform: "darwin-arm64",
      request,
    });
    expect(result.kind).toBe("missing");
    expect(request).not.toHaveBeenCalled();
  });

  it("stops before downloading an official CDN URL returned by config", async () => {
    const request = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            code: 0,
            data: {
              configs: {
                builtin_provider_config_json: "https://cdn-zcode.z.ai/zcode/provider.json",
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    const result = await downloadZCodeBuiltinRelease({
      endpointOrigin: "https://provider.example.test",
      appVersion: "4.2.0",
      platform: "darwin-arm64",
      request,
    });
    expect(result.kind).toBe("missing");
    expect(request).toHaveBeenCalledTimes(1);
  });
});
