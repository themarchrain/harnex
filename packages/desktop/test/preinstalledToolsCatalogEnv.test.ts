import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPreinstalledToolsCatalog } from "../src/preinstalled-tools/catalog.js";

vi.stubGlobal("__ZCODE_PREINSTALL_TEST_BUILD__", false);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("preinstalled tools CDN base URL env", () => {
  it("ignores legacy ZCODE_PREINSTALLED_TOOLS_CDN_BASE_URL", async () => {
    vi.stubEnv("ZCODE_PREINSTALLED_TOOLS_CDN_BASE_URL", "https://legacy.example.test/tools");
    vi.stubEnv("HARNEX_PREINSTALLED_TOOLS_CDN_BASE_URL", "");
    const logger = { error: vi.fn() };

    const tools = await loadPreinstalledToolsCatalog(logger);
    const manifest = tools?.find((tool) => tool.manifest)?.manifest;

    expect(logger.error).not.toHaveBeenCalled();
    expect(manifest?.downloadUrls[0]).toMatch(
      /^https:\/\/cdn-zcode\.z\.ai\/zcode\/preinstalled-tools\//,
    );
    expect(manifest?.downloadUrls.join("\n")).not.toContain("legacy.example.test");
  });

  it("uses HARNEX_PREINSTALLED_TOOLS_CDN_BASE_URL when set", async () => {
    vi.stubEnv("HARNEX_PREINSTALLED_TOOLS_CDN_BASE_URL", "https://mirror.example.test/tools");
    const logger = { error: vi.fn() };

    const tools = await loadPreinstalledToolsCatalog(logger);
    const manifest = tools?.find((tool) => tool.manifest)?.manifest;

    expect(logger.error).not.toHaveBeenCalled();
    expect(manifest?.downloadUrls[0]).toMatch(/^https:\/\/mirror\.example\.test\/tools\//);
  });
});
