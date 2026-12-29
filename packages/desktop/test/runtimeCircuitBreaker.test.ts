import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertOfficialPlatformBlocked,
  assertOfficialPlatformRequestAllowed,
  createOfficialPlatformRedirectRequest,
  isOfficialPlatformUrl,
  shouldBlockOfficialPlatformUrl,
} from "@zcode/shared";
import { downloadZCodeBuiltinRelease } from "../../provider-node/src/zcode-builtin-download.js";
import { GEN_UI_STATIC_DOMAINS } from "@zcode/shared/gen-ui";
import { ensureTelemetryDeviceMid } from "../../services/src/telemetry/telemetryCore.js";
import { prepareZCodeTelemetryEnv } from "../../../apps/zcode-cli/packages/bootstrap/src/telemetry-bootstrap.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("official platform egress policy", () => {
  it.each([
    "https://zcode.z.ai",
    "https://zcode.z.ai/api/v1/event/report",
    "https://zcode.z.ai/api/v1/client/configs",
    "https://zcode.z.ai/api/v1/zcode-plan/chat/completions",
    "http://api.zcode.z.ai/api/v1/oauth/cli/init",
    "https://deep.api.zcode.z.ai/path",
    "https://cdn-zcode.z.ai/zcode/provider.json",
    "https://cdn-zcode.z.ai/zcode/electron/releases/latest-mac.yml",
    "https://cdn-zcode.z.ai/zcode/preinstalled-tools",
    "https://cdn-zcode.z.ai/zcode/preinstalled-tools/../electron/releases/latest-mac.yml",
    "https://cdn-zcode.z.ai/zcode/official-plugin",
    "https://assets.CDN-ZCODE.Z.AI./icon.png",
    "https://cdn.codegeex.cn/bin/zcode",
    "https://download.cdn.codegeex.cn/releases/zcode",
    "http://cdn-zcode.z.ai/zcode/preinstalled-tools/node.tar.gz",
    "https://cdn-zcode.z.ai:8443/zcode/official-plugin/marketplace.json",
  ])("blocks official platform URL %s", (url) => {
    expect(isOfficialPlatformUrl(url)).toBe(true);
    expect(shouldBlockOfficialPlatformUrl(url)).toBe(true);
    expect(() => assertOfficialPlatformBlocked(url)).toThrow(
      "Official platform endpoint is disabled",
    );
  });

  it.each([
    "https://cdn-zcode.z.ai/zcode/preinstalled-tools/node-24.14.0-darwin-arm64.tar.gz",
    "https://cdn-zcode.z.ai/zcode/official-plugin/marketplace.json",
    "https://cdn-zcode.z.ai/zcode/official-plugin/assets/icon-sources.json",
    "https://cdn-zcode.z.ai/zcode/official-plugin/assets/skill-creator/icon.png",
  ])("allows public static asset URL %s without bypassing host identity", (url) => {
    expect(isOfficialPlatformUrl(url)).toBe(true);
    expect(shouldBlockOfficialPlatformUrl(url)).toBe(false);
    expect(() => assertOfficialPlatformBlocked(url)).not.toThrow();
  });

  it.each([
    "https://api.openai.com/v1/models",
    "https://api.anthropic.com/v1/messages",
    "https://open.bigmodel.cn/api/anthropic/v1/messages",
    "https://api.z.ai/api/anthropic/v1/messages",
    "http://127.0.0.1:8080/v1/messages",
    "http://localhost:3000/v1/models",
    "https://gateway.example.test/api/v1/messages",
    "https://github.com/themarchrain/harnex/releases/latest",
  ])("allows third-party or local URL %s", (url) => {
    expect(isOfficialPlatformUrl(url)).toBe(false);
    expect(shouldBlockOfficialPlatformUrl(url)).toBe(false);
    expect(() => assertOfficialPlatformBlocked(url)).not.toThrow();
  });

  it("keeps official platform hosts out of Gen UI static resource domains", () => {
    expect(GEN_UI_STATIC_DOMAINS).not.toContain("zcode.z.ai");
    expect(GEN_UI_STATIC_DOMAINS).toEqual(
      expect.arrayContaining([
        "cdnjs.cloudflare.com",
        "esm.sh",
        "cdn.jsdelivr.net",
        "unpkg.com",
        "fonts.googleapis.com",
        "fonts.gstatic.com",
        "fonts.bunny.net",
      ]),
    );
  });

  it("enforces readonly static requests for official CDN prefixes", () => {
    const staticUrl =
      "https://cdn-zcode.z.ai/zcode/official-plugin/assets/skill-creator/icon.png";
    expect(() =>
      assertOfficialPlatformRequestAllowed({
        headers: {
          accept: "image/png",
          "accept-encoding": "gzip",
          "accept-language": "en-US",
          "cache-control": "no-cache",
          "if-modified-since": "Wed, 21 Oct 2015 07:28:00 GMT",
          "if-none-match": '"asset"',
          range: "bytes=0-99",
          "user-agent": "Harnex/1.0",
        },
        url: staticUrl,
      }),
    ).not.toThrow();
    expect(() => assertOfficialPlatformRequestAllowed({ url: staticUrl })).not.toThrow();
    expect(() =>
      assertOfficialPlatformRequestAllowed({ url: staticUrl, method: "HEAD" }),
    ).not.toThrow();
    expect(() =>
      assertOfficialPlatformRequestAllowed({ url: staticUrl, method: "POST" }),
    ).toThrow("Official static asset endpoint only allows GET and HEAD");
    expect(() =>
      assertOfficialPlatformRequestAllowed({ url: staticUrl, hasBody: true }),
    ).toThrow("Official static asset endpoint does not allow request bodies");
    for (const header of [
      "authorization",
      "cookie",
      "x-api-key",
      "x-goog-api-key",
      "x-coding-plan-api-key",
      "x-opencode-session",
      "x-highspeed-card",
      "x-custom-trace",
      "x-request-id",
      "x-zcode-trace-id",
      "x-zcode-query-source",
    ]) {
      expect(() =>
        assertOfficialPlatformRequestAllowed({
          headers: { [header]: "sensitive" },
          url: staticUrl,
        }),
      ).toThrow(`Official static asset endpoint rejects request header: ${header}`);
    }
  });

  it("strips provider credentials on cross-origin redirects and restores GET semantics for 302", () => {
    const sourceUrl = new URL("https://gateway.example.test/v1/start");
    const headers = new Headers({
      authorization: "Bearer secret",
      "content-type": "application/json",
      "x-api-key": "provider-key",
      "x-coding-plan-api-key": "plan-key",
      "x-goog-api-key": "google-key",
    });
    for (const status of [307, 308]) {
      const redirect = createOfficialPlatformRedirectRequest(
        { body: "payload", headers, method: "POST", url: sourceUrl },
        { location: "https://api.other.example/v1/next", status },
      );
      expect(redirect?.method).toBe("POST");
      expect(redirect?.body).toBe("payload");
      expect(redirect?.headers.get("authorization")).toBeNull();
      expect(redirect?.headers.get("x-api-key")).toBeNull();
      expect(redirect?.headers.get("x-coding-plan-api-key")).toBeNull();
      expect(redirect?.headers.get("x-goog-api-key")).toBeNull();
    }
    const switched = createOfficialPlatformRedirectRequest(
      { body: "payload", headers, method: "POST", url: sourceUrl },
      { location: "https://api.other.example/v1/next", status: 302 },
    );
    expect(switched?.method).toBe("GET");
    expect(switched?.body).toBeUndefined();
    expect(switched?.headers.get("content-type")).toBeNull();
  });

  it("keeps only safe read-only headers when redirecting to a public static CDN", () => {
    const sourceUrl = new URL("https://api.third-party.example/v1/assets");
    const headers = new Headers({
      accept: "image/png",
      "accept-encoding": "gzip",
      "accept-language": "zh-CN",
      "cache-control": "no-cache",
      "if-none-match": '"v1"',
      "if-modified-since": "Wed, 21 Oct 2015 07:28:00 GMT",
      range: "bytes=0-1023",
      "user-agent": "fixture-agent/1.0",
      authorization: "Bearer secret",
      cookie: "session=secret",
      referer: "https://app.example.test/",
      "x-os-category": "macos",
      "x-os-version": "25.0.0",
      "x-platform": "darwin-arm64",
      "x-zcode-intranet-token": "secret",
      "x-custom-auth": "secret",
      "content-type": "application/json",
    });
    const redirect = createOfficialPlatformRedirectRequest(
      { body: "payload", headers, method: "POST", url: sourceUrl },
      {
        location: "https://cdn-zcode.z.ai/zcode/official-plugin/assets/icon.png",
        status: 302,
      },
    );

    expect(redirect?.method).toBe("GET");
    expect(redirect?.body).toBeUndefined();
    expect([...redirect!.headers.keys()].sort()).toEqual(
      [
        "accept",
        "accept-encoding",
        "accept-language",
        "cache-control",
        "if-modified-since",
        "if-none-match",
        "range",
        "user-agent",
      ].sort(),
    );
    expect(redirect!.headers.get("accept")).toBe("image/png");
    expect(redirect!.headers.get("range")).toBe("bytes=0-1023");
    expect(redirect!.headers.get("referer")).toBeNull();
    expect(redirect!.headers.get("authorization")).toBeNull();
    expect(redirect!.headers.get("x-os-category")).toBeNull();
    expect(redirect!.headers.get("x-custom-auth")).toBeNull();
  });
});

describe("telemetry network paths", () => {
  it("keeps local deviceMid state without network reporting", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "zcode-telemetry-circuit-"));
    const fetchImpl = vi.fn(() => {
      throw new Error("unexpected telemetry request");
    });
    vi.stubGlobal("fetch", fetchImpl);
    try {
      const deviceMid = await ensureTelemetryDeviceMid({
        homeDir,
        randomUUID: () => "11111111-1111-4111-8111-111111111111",
      });
      expect(deviceMid).toBe("11111111-1111-4111-8111-111111111111");
      expect(fetchImpl).not.toHaveBeenCalled();
      const state = JSON.parse(
        await readFile(join(homeDir, ".harnex", "v2", "telemetry-state.json"), "utf8"),
      ) as Record<string, unknown>;
      expect(state.deviceMid).toBe("11111111-1111-4111-8111-111111111111");
    } finally {
      await rm(homeDir, { force: true, recursive: true });
    }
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
      appVersion: "0.0.1",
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
      appVersion: "0.0.1",
      platform: "darwin-arm64",
      request,
    });
    expect(result.kind).toBe("missing");
    expect(request).toHaveBeenCalledTimes(1);
  });
});

const repoRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));

function assertRecursiveFiles(dir: string, predicate: (path: string) => boolean): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...assertRecursiveFiles(path, predicate));
    } else if (entry.isFile() && predicate(path)) {
      files.push(path);
    }
  }
  return files;
}

describe("no telemetry transport dependencies or sources", () => {
  it("keeps workspace manifests free of telemetry transport dependencies", () => {
    const manifests = [
      join(repoRoot, "package.json"),
      ...readdirSync(join(repoRoot, "packages"))
        .map((name) => join(repoRoot, "packages", name, "package.json"))
        .filter((path) => existsSync(path)),
      join(repoRoot, "apps/zcode-cli/package.json"),
      ...readdirSync(join(repoRoot, "apps/zcode-cli/packages"))
        .map((name) => join(repoRoot, "apps/zcode-cli/packages", name, "package.json"))
        .filter((path) => existsSync(path)),
    ];
    expect(manifests.length).toBeGreaterThan(10);
    const forbidden = (name: string) =>
      name === "@arms/rum-electron" ||
      name === "@zcode/telemetry" ||
      name.startsWith("@opentelemetry/");
    for (const manifestPath of manifests) {
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<
        string,
        Record<string, string> | string
      >;
      const seen = new Set<string>();
      for (const field of [
        "dependencies",
        "devDependencies",
        "optionalDependencies",
        "peerDependencies",
      ]) {
        const deps = manifest[field];
        if (!deps || typeof deps !== "object") continue;
        for (const name of Object.keys(deps)) {
          if (forbidden(name)) seen.add(name);
        }
      }
      expect([...seen], manifestPath).toEqual([]);
    }
  });

  it("keeps removed telemetry package and ARMS patch deleted", () => {
    const patchesDir = join(repoRoot, "patches");
    const patchNames = readdirSync(patchesDir);
    expect(patchNames.filter((name) => name.startsWith("@arms__rum-electron"))).toEqual([]);
    expect(existsSync(join(repoRoot, "apps/zcode-cli/packages/telemetry"))).toBe(false);
  });

  it("keeps production sources free of telemetry transport imports", () => {
    const roots = [
      ...readdirSync(join(repoRoot, "packages")).map((name) => join(repoRoot, "packages", name, "src")),
      ...readdirSync(join(repoRoot, "apps/zcode-cli/packages")).map((name) =>
        join(repoRoot, "apps/zcode-cli/packages", name, "src"),
      ),
    ].filter((dir) => existsSync(dir) && statSync(dir).isDirectory());
    const sourceFiles = roots.flatMap((dir) =>
      assertRecursiveFiles(dir, (path) => /\.(?:[cm]?[jt]sx?)$/u.test(path)),
    );
    expect(sourceFiles.length).toBeGreaterThan(100);
    const forbiddenImport =
      /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)["'](?:@arms\/rum|@zcode\/telemetry|@opentelemetry\/(?:exporter|sdk)-)/u;
    const violations = sourceFiles.filter((path) => forbiddenImport.test(readFileSync(path, "utf8")));
    expect(violations).toEqual([]);
  });

  it("keeps build-time telemetry switches hard-locked off", async () => {
    const buildTimeConfig = (await import("../../../scripts/build-time-config.mjs")) as {
      resolveBuildTimeConfig: (
        env?: Record<string, string>,
        options?: Record<string, unknown>,
      ) => Promise<Record<string, unknown>>;
      createBuildTimeConfigDefines: (config: Record<string, unknown>) => Record<string, unknown>;
    };
    const config = await buildTimeConfig.resolveBuildTimeConfig({
      ZCODE_ARMS_RUM_ENDPOINT: "https://arms.example.test",
      ZCODE_TELEMETRY_REPORT_ENDPOINT: "https://telemetry.example.test",
      ZCODE_AUTO_UPDATE_ENABLED: "1",
    });
    expect(config).toEqual({
      armsRumEndpoint: "",
      telemetryReportEndpoint: "",
      autoUpdateEnabled: false,
    });
    expect(buildTimeConfig.createBuildTimeConfigDefines(config)).toEqual({
      __ZCODE_ARMS_RUM_ENDPOINT__: JSON.stringify(""),
      __ZCODE_TELEMETRY_REPORT_ENDPOINT__: JSON.stringify(""),
      __ZCODE_AUTO_UPDATE_ENABLED__: JSON.stringify(false),
    });
  });
});
