// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  APPEARANCE_PREFERENCES_STORAGE_KEY,
  DEFAULT_APPEARANCE_PREFERENCES,
  SAME_AS_UI_FONT_VALUE,
  THEME_PRESET_IDS,
  THEME_PRESETS,
  applyAppearanceFonts,
  applyAppearancePreferences,
  buildAppearanceThemeResolution,
  loadAppearancePreferences,
  normalizeAppearancePreferences,
  normalizeHexColor,
  resolveActivePresetId,
  resolveContentFontFamilyStack,
  resolveEffectiveAppearanceColors,
  resolvePresetPreviewColors,
  resolveUiFontFamilyStack,
  withColorOverride,
  withContentFontFamily,
  withContentFontSizePx,
  withModeThemePreset,
  withResetModeColorOverrides,
  withSeparateModePresets,
  withThemePreset,
  withUiFontFamily,
  withUiFontWeight,
  writeAppearancePreferences,
} from "@/lib/appearancePreferences.js";
import {
  DEFAULT_CODE_FONT_FAMILY,
  DEFAULT_CODE_FONT_STACK,
  applyCodePreviewFontSettings,
  normalizeCodePreviewSettings,
  resolveCodeFontFamilyStack,
} from "@/lib/codePreviewSettings.js";
import {
  loadLocalFontCatalog,
  loadLocalFontFamilies,
  normalizeLocalFontFamilies,
  resetLocalFontCacheForTests,
} from "@/lib/localFonts.js";

afterEach(() => {
  window.localStorage.clear();
  document.documentElement.removeAttribute("style");
  document.documentElement.removeAttribute("data-harnex-theme-preset");
  resetLocalFontCacheForTests();
  delete (window as Window & { queryLocalFonts?: unknown }).queryLocalFonts;
});

describe("built-in theme presets", () => {
  it("defines complete light and dark tokens for all five presets", () => {
    expect(THEME_PRESET_IDS).toEqual(["harnex", "chatgpt", "vscode-plus", "notion", "absolutely"]);
    for (const presetId of THEME_PRESET_IDS) {
      const preset = THEME_PRESETS[presetId];
      expect(preset.light.background).toMatch(/^#[0-9a-f]{6}$/);
      expect(preset.dark.background).toMatch(/^#[0-9a-f]{6}$/);
      expect(preset.light.foreground).not.toBe(preset.dark.foreground);
      expect(resolvePresetPreviewColors(presetId, "light").accent).toBe(preset.light.accent);
      expect(resolvePresetPreviewColors(presetId, "dark").primary).toBe(
        presetId === "harnex" ? "#ffffff" : preset.dark.accent,
      );
    }
    expect(THEME_PRESETS.harnex.light.background).toBe("#f8f8f8");
    expect(THEME_PRESETS.harnex.dark.background).toBe("#161616");
    expect(THEME_PRESETS.chatgpt.dark.card).toBe("#282828");
    expect(THEME_PRESETS["vscode-plus"].dark.input).toBe("#252526");
    expect(THEME_PRESETS.notion.dark.background).toBe("#191919");
    expect(THEME_PRESETS.absolutely.light.sidebar).toBe("#f2f1ec");
  });

  it("resolves one unified preset or independent light and dark presets", () => {
    const unified = withThemePreset(DEFAULT_APPEARANCE_PREFERENCES, "notion");
    expect(resolveActivePresetId(unified, "light")).toBe("notion");
    expect(resolveActivePresetId(unified, "dark")).toBe("notion");

    const separated = withSeparateModePresets(unified, true);
    const mixed = withModeThemePreset(
      withModeThemePreset(separated, "light", "notion"),
      "dark",
      "vscode-plus",
    );
    expect(resolveActivePresetId(mixed, "light")).toBe("notion");
    expect(resolveActivePresetId(mixed, "dark")).toBe("vscode-plus");
  });

  it("keeps the unified preset when enabling separate light and dark presets", () => {
    const unified = withThemePreset(DEFAULT_APPEARANCE_PREFERENCES, "chatgpt");
    expect(unified.lightPreset).toBe("chatgpt");
    expect(unified.darkPreset).toBe("chatgpt");
    const separated = withSeparateModePresets(unified, true);
    expect(resolveActivePresetId(separated, "light")).toBe("chatgpt");
    expect(resolveActivePresetId(separated, "dark")).toBe("chatgpt");
  });

  it("keeps light and dark color overrides separate and clears them per scope", () => {
    const base = normalizeAppearancePreferences({
      preset: "harnex",
      colorOverrides: {
        light: { accent: "#CC7D5E", background: "#f4f4f0" },
        dark: { foreground: "#eeeeee" },
      },
    });
    expect(base.colorOverrides).toEqual({
      light: { accent: "#cc7d5e", background: "#f4f4f0" },
      dark: { foreground: "#eeeeee" },
    });
    const updated = withColorOverride(base, "dark", "accent", "#7c3aed");
    expect(updated.colorOverrides).toEqual({
      light: { accent: "#cc7d5e", background: "#f4f4f0" },
      dark: { foreground: "#eeeeee", accent: "#7c3aed" },
    });
    const resetDark = withResetModeColorOverrides(updated, "dark");
    expect(resetDark.colorOverrides).toEqual({
      light: { accent: "#cc7d5e", background: "#f4f4f0" },
      dark: {},
    });
    const switchedDark = withModeThemePreset(updated, "dark", "notion");
    expect(switchedDark.colorOverrides.light).toEqual(updated.colorOverrides.light);
    expect(switchedDark.colorOverrides.dark).toEqual({});
    const switchedUnified = withThemePreset(updated, "chatgpt");
    expect(switchedUnified.colorOverrides).toEqual({ light: {}, dark: {} });
    expect(withColorOverride(base, "light", "accent", "not-a-color").colorOverrides.light).toEqual({
      background: "#f4f4f0",
    });
    expect(normalizeHexColor("#abc")).toBe("#aabbcc");
    expect(normalizeHexColor("red")).toBeUndefined();
  });

  it("resets comma-separated legacy font stacks to their defaults", () => {
    const normalized = normalizeAppearancePreferences({
      uiFontFamily: '"Inter", "PingFang SC", sans-serif',
      contentFontFamily: 'Georgia, "Songti SC", serif',
    });
    expect(normalized.uiFontFamily).toBe("system");
    expect(normalized.contentFontFamily).toBe("same");
    expect(normalized.uiFontFamily).not.toContain(",");
    expect(withUiFontFamily(DEFAULT_APPEARANCE_PREFERENCES, '"Inter", sans-serif').uiFontFamily).toBe(
      "system",
    );
    expect(
      withContentFontFamily(DEFAULT_APPEARANCE_PREFERENCES, "Georgia, serif").contentFontFamily,
    ).toBe("same");
    expect(normalizeCodePreviewSettings({ fontFamily: "JetBrains Mono, monospace" })).toMatchObject(
      {
        fontFamily: "system",
      },
    );
    expect(normalizeAppearancePreferences({ uiFontFamily: "  Georgia  " }).uiFontFamily).toBe(
      "Georgia",
    );
    expect(normalizeCodePreviewSettings({ fontFamily: "  Menlo  " }).fontFamily).toBe("Menlo");
  });

  it("normalizes persisted preferences and clamps content font size", () => {
    expect(
      normalizeAppearancePreferences({
        preset: "missing",
        separateModePresets: true,
        uiFontWeight: 700,
        contentFontSizePx: 99,
        colorOverrides: { light: { accent: "bad" } },
      }),
    ).toEqual({
      ...DEFAULT_APPEARANCE_PREFERENCES,
      separateModePresets: true,
      contentFontSizePx: 20,
      uiFontWeight: 400,
      colorOverrides: { light: {}, dark: {} },
    });
    writeAppearancePreferences({
      ...DEFAULT_APPEARANCE_PREFERENCES,
      preset: "absolutely",
      uiFontFamily: "Georgia",
      uiFontWeight: 500,
      contentFontFamily: "Inter",
      contentFontSizePx: 16,
    });
    const loaded = loadAppearancePreferences();
    expect(loaded.preset).toBe("absolutely");
    expect(loaded.uiFontFamily).toBe("Georgia");
    expect(loaded.uiFontWeight).toBe(500);
    expect(loaded.contentFontSizePx).toBe(16);
    window.localStorage.setItem(APPEARANCE_PREFERENCES_STORAGE_KEY, "[]");
    expect(loadAppearancePreferences().preset).toBe("harnex");
  });
});

describe("theme application and accent strategy", () => {
  it("leaves the default theme classes untouched when harnex has no overrides", () => {
    const resolution = buildAppearanceThemeResolution(DEFAULT_APPEARANCE_PREFERENCES, "light");
    expect(resolution).toEqual({ presetId: "harnex", seeded: false, variables: {} });
    expect(resolveEffectiveAppearanceColors(DEFAULT_APPEARANCE_PREFERENCES, "light")).toMatchObject(
      {
        primary: "#000000",
        primaryForeground: "#ffffff",
        accentLinked: false,
        hasOverrides: false,
      },
    );
    expect(resolveEffectiveAppearanceColors(DEFAULT_APPEARANCE_PREFERENCES, "dark")).toMatchObject({
      primary: "#ffffff",
      primaryForeground: "#000000",
      accentLinked: false,
    });
  });

  it("seeds core tokens and links accent surfaces for non-harnex presets", () => {
    const preferences = withThemePreset(DEFAULT_APPEARANCE_PREFERENCES, "chatgpt");
    const resolution = buildAppearanceThemeResolution(preferences, "light");
    expect(resolution.seeded).toBe(true);
    expect(resolution.variables["--color-background"]).toBe("#ffffff");
    expect(resolution.variables["--color-sidebar"]).toBe("#f9f9f9");
    expect(resolution.variables["--color-foreground"]).toBe("#0d0d0d");
    expect(resolution.variables["--color-accent"]).toContain("color-mix");
    expect(resolution.variables["--color-primary"]).toBe("#0169cc");
    expect(resolution.variables["--color-brand"]).toBe("#0169cc");
    expect(resolution.variables["--color-resize-handle"]).toBe("#0169cc");
    expect(resolution.variables["--color-primary-foreground"]).toBe("#ffffff");
    expect(resolution.variables["--color-foreground-inverse"]).toBe("#ffffff");
    expect(resolution.variables["--color-usage-chart-1"]).toBe("#0169cc");
    expect(resolution.variables["--color-context-breakdown-1"]).toBe("#0169cc");
    expect(resolution.variables["--color-context-breakdown-7"]).toContain("color-mix");
    expect(resolution.variables["--harnex-link-color"]).toBe("#0169cc");
    expect(resolution.variables["--color-diff-added"]).toBe("#00a240");
    expect(resolution.variables["--color-diff-removed"]).toBe("#e02e2a");
    expect(resolution.variables["--color-input-border-focused"]).toBe(
      resolution.variables["--color-border-hover"],
    );
    expect(resolution.variables["--color-input-border-focused"]).not.toBe("#0169cc");
    for (const protectedVariable of [
      "--color-workspace-admission-unread",
      "--color-icon-blue",
      "--color-destructive",
      "--color-warning",
      "--color-success",
      "--harnex-code-viewer-bg",
      "--harnex-code-block-bg",
    ]) {
      expect(resolution.variables[protectedVariable]).toBeUndefined();
    }
  });

  it("keeps harnex primary monochrome when only background changes and links accent when accent is overridden", () => {
    const bgOnly = withColorOverride(
      DEFAULT_APPEARANCE_PREFERENCES,
      "dark",
      "background",
      "#101820",
    );
    const darkResolution = buildAppearanceThemeResolution(bgOnly, "dark");
    expect(darkResolution.seeded).toBe(true);
    expect(darkResolution.variables["--color-primary"]).toBeUndefined();
    expect(darkResolution.variables["--color-brand"]).toBeUndefined();
    expect(darkResolution.variables["--color-workspace-admission-unread"]).toBeUndefined();
    expect(resolveEffectiveAppearanceColors(bgOnly, "dark").primary).toBe("#ffffff");

    const accentOverride = withColorOverride(
      DEFAULT_APPEARANCE_PREFERENCES,
      "light",
      "accent",
      "#10a37f",
    );
    const lightResolution = buildAppearanceThemeResolution(accentOverride, "light");
    expect(lightResolution.variables["--color-primary"]).toBe("#10a37f");
    expect(lightResolution.variables["--color-brand"]).toBe("#10a37f");
    expect(lightResolution.variables["--color-primary-foreground"]).toBe("#ffffff");
  });

  it("derives the selected state from the foreground neutral instead of the accent", () => {
    const chatgpt = withThemePreset(DEFAULT_APPEARANCE_PREFERENCES, "chatgpt");
    const light = buildAppearanceThemeResolution(chatgpt, "light");
    const dark = buildAppearanceThemeResolution(chatgpt, "dark");
    expect(light.variables["--color-selected"]).toBe(
      "color-mix(in oklab, #0d0d0d 6%, transparent)",
    );
    expect(light.variables["--color-selected"]).not.toContain("#0169cc");
    expect(dark.variables["--color-selected"]).toBe(
      "color-mix(in oklab, #dfdfdf 10%, transparent)",
    );
    expect(dark.variables["--color-selected"]).not.toContain("#0285ff");

    const customAccent = withColorOverride(
      DEFAULT_APPEARANCE_PREFERENCES,
      "light",
      "accent",
      "#10a37f",
    );
    const overridden = buildAppearanceThemeResolution(customAccent, "light");
    expect(overridden.variables["--color-selected"]).toBe(
      "color-mix(in oklab, #171717 6%, transparent)",
    );
    expect(overridden.variables["--color-selected"]).not.toContain("#10a37f");
  });

  it("derives contrast foreground for light custom accents", () => {
    const lightAccent = withColorOverride(
      DEFAULT_APPEARANCE_PREFERENCES,
      "light",
      "accent",
      "#fde68a",
    );
    const resolution = buildAppearanceThemeResolution(lightAccent, "light");
    expect(resolution.variables["--color-primary-foreground"]).toBe("#000000");
    expect(resolution.variables["--color-foreground-inverse"]).toBe("#000000");
  });

  it("writes and clears inline variables as the preset changes", () => {
    const documentMode = () =>
      document.documentElement.classList.contains("dark") ? "dark" : "light";
    document.documentElement.classList.remove("dark");
    applyAppearancePreferences(withThemePreset(DEFAULT_APPEARANCE_PREFERENCES, "notion"), {
      mode: "light",
    });
    expect(document.documentElement.getAttribute("data-harnex-theme-preset")).toBe("notion");
    expect(document.documentElement.style.getPropertyValue("--color-background")).toBe("#ffffff");
    expect(document.documentElement.style.getPropertyValue("--color-primary")).toBe("#3183d8");
    expect(documentMode()).toBe("light");
    applyAppearancePreferences(DEFAULT_APPEARANCE_PREFERENCES, { mode: "light" });
    expect(document.documentElement.getAttribute("data-harnex-theme-preset")).toBe("harnex");
    expect(document.documentElement.style.getPropertyValue("--color-background")).toBe("");
    expect(document.documentElement.style.getPropertyValue("--color-primary")).toBe("");
    expect(document.documentElement.style.getPropertyValue("--harnex-link-color")).toBe("");
  });

  it("applies only the active mode overrides", () => {
    const preferences = normalizeAppearancePreferences({
      preset: "harnex",
      separateModePresets: true,
      lightPreset: "notion",
      darkPreset: "vscode-plus",
      colorOverrides: { light: { background: "#fafaf8" }, dark: { accent: "#cc7d5e" } },
    });
    const lightVars = buildAppearanceThemeResolution(preferences, "light");
    const darkVars = buildAppearanceThemeResolution(preferences, "dark");
    expect(lightVars.variables["--color-primary"]).toBe("#3183d8");
    expect(lightVars.variables["--color-background"]).toBe("#fafaf8");
    expect(darkVars.variables["--color-primary"]).toBe("#cc7d5e");
    expect(darkVars.variables["--color-background"]).toBe("#1e1e1e");
  });

  it("applies UI and content font variables independently", () => {
    const preferences = withContentFontSizePx(
      withContentFontFamily(
        withUiFontWeight(withUiFontFamily(DEFAULT_APPEARANCE_PREFERENCES, "Georgia"), 300),
        "Inter",
      ),
      16,
    );
    applyAppearanceFonts(preferences);
    const style = document.documentElement.style;
    expect(style.getPropertyValue("--harnex-ui-font-family")).toContain('"Georgia"');
    expect(style.getPropertyValue("--harnex-ui-font-family")).toContain("serif");
    expect(style.getPropertyValue("--harnex-ui-font-weight")).toBe("300");
    expect(style.getPropertyValue("--harnex-content-font-family")).toContain('"Inter"');
    expect(style.getPropertyValue("--harnex-content-font-size")).toBe("16px");
    applyAppearanceFonts(DEFAULT_APPEARANCE_PREFERENCES);
    expect(style.getPropertyValue("--harnex-ui-font-family")).toBe("");
    expect(style.getPropertyValue("--harnex-content-font-family")).toBe("");
    expect(style.getPropertyValue("--harnex-content-font-size")).toBe("");
    expect(style.getPropertyValue("--harnex-ui-font-weight")).toBe("400");
    expect(resolveUiFontFamilyStack("system")).toBeUndefined();
    expect(resolveUiFontFamilyStack("Inter")).toContain('"Inter"');
    expect(resolveContentFontFamilyStack(SAME_AS_UI_FONT_VALUE)).toBeUndefined();
    expect(resolveContentFontFamilyStack("system")).toContain("-apple-system");
  });
});

describe("code font settings and local font enumeration", () => {
  it("keeps the CJK fallback chain for custom code fonts and restores the default", () => {
    expect(DEFAULT_CODE_FONT_FAMILY).toBe("system");
    expect(DEFAULT_CODE_FONT_STACK).toContain("Microsoft YaHei UI");
    expect(DEFAULT_CODE_FONT_STACK).toContain("PingFang SC");
    expect(resolveCodeFontFamilyStack("system")).toBeUndefined();
    const stack = resolveCodeFontFamilyStack("JetBrains Mono");
    expect(stack).toContain('"JetBrains Mono"');
    expect(stack).toContain("Microsoft YaHei UI");
    expect(stack).toContain("monospace");
    expect(normalizeCodePreviewSettings({ fontSizePx: 30, fontFamily: "  Menlo  " })).toMatchObject(
      {
        fontSizePx: 20,
        fontFamily: "Menlo",
      },
    );

    applyCodePreviewFontSettings({ fontFamily: "JetBrains Mono", fontSizePx: 15 });
    const style = document.documentElement.style;
    expect(style.getPropertyValue("--font-mono")).toContain('"JetBrains Mono"');
    expect(style.getPropertyValue("--harnex-code-font-size")).toBe("15px");
    applyCodePreviewFontSettings({ fontFamily: "system", fontSizePx: 12 });
    expect(style.getPropertyValue("--font-mono")).toBe("");
    expect(style.getPropertyValue("--harnex-code-font-size")).toBe("12px");
  });

  it("reports catalog status and retries after failed or empty reads", async () => {
    const queryLocalFonts = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error("sync failure");
      })
      .mockRejectedValueOnce(new Error("permission denied"))
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ family: "Menlo" }, { family: "PingFang SC" }]);
    (window as Window & { queryLocalFonts?: unknown }).queryLocalFonts = queryLocalFonts;
    await expect(loadLocalFontCatalog()).resolves.toEqual({ status: "failed", families: [] });
    await expect(loadLocalFontCatalog()).resolves.toEqual({ status: "failed", families: [] });
    await expect(loadLocalFontCatalog()).resolves.toEqual({ status: "failed", families: [] });
    await expect(loadLocalFontCatalog()).resolves.toEqual({
      status: "ready",
      families: ["Menlo", "PingFang SC"],
    });
    await expect(loadLocalFontCatalog()).resolves.toEqual({
      status: "ready",
      families: ["Menlo", "PingFang SC"],
    });
    expect(queryLocalFonts).toHaveBeenCalledTimes(4);
    resetLocalFontCacheForTests();
    delete (window as Window & { queryLocalFonts?: unknown }).queryLocalFonts;
    await expect(loadLocalFontCatalog()).resolves.toEqual({ status: "unsupported", families: [] });
  });

  it("silently enumerates local fonts with dedupe, sorting and failure fallback", async () => {
    expect(
      normalizeLocalFontFamilies([
        { family: " PingFang SC " },
        { family: "Menlo" },
        { family: "PingFang SC" },
      ]),
    ).toEqual(["Menlo", "PingFang SC"]);
    const queryLocalFonts = vi
      .fn()
      .mockResolvedValue([{ family: "Menlo" }, { family: "Fira Code" }, { family: "Menlo" }]);
    (window as Window & { queryLocalFonts?: unknown }).queryLocalFonts = queryLocalFonts;
    await expect(loadLocalFontFamilies()).resolves.toEqual(["Fira Code", "Menlo"]);
    expect(queryLocalFonts).toHaveBeenCalledTimes(1);
    resetLocalFontCacheForTests();
    (window as Window & { queryLocalFonts?: unknown }).queryLocalFonts = vi
      .fn()
      .mockRejectedValue(new Error("permission denied"));
    await expect(loadLocalFontFamilies()).resolves.toEqual([]);
    resetLocalFontCacheForTests();
    delete (window as Window & { queryLocalFonts?: unknown }).queryLocalFonts;
    await expect(loadLocalFontFamilies()).resolves.toEqual([]);
  });
});
