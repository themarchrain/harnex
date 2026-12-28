import { describe, expect, it } from "vitest";
import { isTrustedImageUrl } from "../src/lib/trustedImageUrl.js";
import { isTrustedPluginIconSource, resolvePluginIconSource } from "../src/lib/pluginIconSource.js";

describe("trusted marketplace image URLs", () => {
  it("allows https static marketplace assets on the public CDN", () => {
    expect(
      isTrustedImageUrl("https://cdn-zcode.z.ai/zcode/official-plugin/assets/demo/icon.png"),
    ).toBe(true);
    expect(
      isTrustedImageUrl("https://cdn-zcode.z.ai/zcode/official-plugin/assets/demo/hero.png"),
    ).toBe(true);
  });

  it.each([
    "https://zcode.z.ai/icon.png",
    "https://cdn-zcode.z.ai/zcode/electron/releases/latest-mac.yml",
    "https://cdn.codegeex.cn/icon.png",
    "http://cdn-zcode.z.ai/zcode/official-plugin/assets/demo/icon.png",
    undefined,
  ])("rejects blocked or non-https image URL %s", (url) => {
    expect(isTrustedImageUrl(url)).toBe(false);
  });

  it("keeps plugin icon and hero resolution aligned with the static whitelist", () => {
    const icon = "https://cdn-zcode.z.ai/zcode/official-plugin/assets/demo/icon.png";
    expect(resolvePluginIconSource("demo@market", icon)).toBe(icon);
    expect(isTrustedPluginIconSource(icon)).toBe(true);
    expect(
      resolvePluginIconSource(
        "demo@market",
        "https://cdn-zcode.z.ai/zcode/electron/releases/latest-mac.yml",
      ),
    ).toBeUndefined();
  });
});
