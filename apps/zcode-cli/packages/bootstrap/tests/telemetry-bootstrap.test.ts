import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareZCodeTelemetryEnv } from "../src/telemetry-bootstrap.js";

describe("prepareZCodeTelemetryEnv", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("strips OTLP telemetry variables without initializing exporters or touching network", async () => {
    const root = await mkdtemp(join(tmpdir(), "zcode-bootstrap-telemetry-"));
    const fetchSpy = vi.fn(() => {
      throw new Error("unexpected network request");
    });
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const env: NodeJS.ProcessEnv = {
        OTEL_EXPORTER_OTLP_HEADERS: "x-arms-license-key=secret",
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "https://arms.example/v1/traces",
        OTEL_SERVICE_NAME: "zcode-cli-agent",
        ZCODE_PACKAGED_AGENT_OTEL_ENDPOINT: "https://arms.example/v1/traces",
        ZCODE_PACKAGED_AGENT_OTEL_HEADERS: "x-arms-license-key=secret",
        ZCODE_TELEMETRY_DEVICE_MID: "existing-device-mid",
        ZCODE_HOME: root,
        KEEP_ME: "kept",
      };

      const prepared = await prepareZCodeTelemetryEnv(env, {
        cliVersion: "0.0.0-test",
        runtimeSurface: "standalone_cli",
      });

      expect(prepared.OTEL_EXPORTER_OTLP_HEADERS).toBeUndefined();
      expect(prepared.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT).toBeUndefined();
      expect(prepared.OTEL_SERVICE_NAME).toBeUndefined();
      expect(prepared.ZCODE_PACKAGED_AGENT_OTEL_ENDPOINT).toBeUndefined();
      expect(prepared.ZCODE_PACKAGED_AGENT_OTEL_HEADERS).toBeUndefined();
      expect(prepared.ZCODE_TELEMETRY_DEVICE_MID).toBe("existing-device-mid");
      expect(prepared.KEEP_ME).toBe("kept");
      await expect(readdir(root)).resolves.toEqual([]);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});
