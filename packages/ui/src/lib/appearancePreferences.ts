import { readSafeLocalStorage, writeSafeLocalStorage } from "@/lib/browserEnvironment.js";
import {
  THEME_PRESET_IDS,
  THEME_PRESETS,
  type ThemeMode,
  type ThemePresetId,
} from "@/lib/appearancePresets.js";

export { THEME_PRESET_IDS, THEME_PRESETS } from "@/lib/appearancePresets.js";
export type {
  ThemeMode,
  ThemePresetDefinition,
  ThemePresetId,
  ThemePresetModeTokens,
} from "@/lib/appearancePresets.js";

export const APPEARANCE_PREFERENCES_STORAGE_KEY = "harnex-appearance-preferences";
export interface ColorOverride {
  accent?: string;
  background?: string;
  foreground?: string;
}

export type ColorOverrideKey = keyof ColorOverride;

export interface AppearanceColorOverrides {
  light: ColorOverride;
  dark: ColorOverride;
}

export const UI_FONT_WEIGHTS = [300, 400, 500] as const;
export type UiFontWeight = (typeof UI_FONT_WEIGHTS)[number];
export const MIN_CONTENT_FONT_SIZE_PX = 12;
export const MAX_CONTENT_FONT_SIZE_PX = 20;
export const DEFAULT_UI_FONT_WEIGHT: UiFontWeight = 400;

export interface AppearancePreferences {
  preset: ThemePresetId;
  separateModePresets: boolean;
  lightPreset: ThemePresetId;
  darkPreset: ThemePresetId;
  colorOverrides: AppearanceColorOverrides;
  uiFontFamily: string;
  uiFontWeight: UiFontWeight;
  contentFontFamily: string;
  contentFontSizePx: number | null;
}

export const DEFAULT_APPEARANCE_PREFERENCES: AppearancePreferences = {
  preset: "harnex",
  separateModePresets: false,
  lightPreset: "harnex",
  darkPreset: "harnex",
  colorOverrides: { light: {}, dark: {} },
  uiFontFamily: "system",
  uiFontWeight: DEFAULT_UI_FONT_WEIGHT,
  contentFontFamily: "same",
  contentFontSizePx: null,
};

export const SYSTEM_FONT_VALUE = "system";
export const SAME_AS_UI_FONT_VALUE = "same";

export const UI_SANS_FALLBACK_STACK =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif';
export const UI_SERIF_FALLBACK_STACK = 'Georgia, "Songti SC", "Noto Serif SC", serif';

function isThemePresetId(value: unknown): value is ThemePresetId {
  return typeof value === "string" && (THEME_PRESET_IDS as readonly string[]).includes(value);
}

export function normalizeHexColor(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  const match = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(trimmed);
  if (!match) {
    return undefined;
  }
  const hex = (match[1] ?? "").toLowerCase();
  if (hex.length === 3) {
    return `#${hex
      .split("")
      .map((char) => char + char)
      .join("")}`;
  }
  return `#${hex}`;
}

function normalizeColorOverride(input: unknown): ColorOverride {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return {};
  }
  const record = input as Record<string, unknown>;
  const accent = normalizeHexColor(record.accent);
  const background = normalizeHexColor(record.background);
  const foreground = normalizeHexColor(record.foreground);
  return {
    ...(accent ? { accent } : {}),
    ...(background ? { background } : {}),
    ...(foreground ? { foreground } : {}),
  };
}

function normalizeColorOverrides(input: unknown): AppearanceColorOverrides {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { light: {}, dark: {} };
  }
  const record = input as Record<string, unknown>;
  return {
    light: normalizeColorOverride(record.light),
    dark: normalizeColorOverride(record.dark),
  };
}

function normalizeUiFontWeight(value: unknown): UiFontWeight {
  return typeof value === "number" && (UI_FONT_WEIGHTS as readonly number[]).includes(value)
    ? (value as UiFontWeight)
    : DEFAULT_UI_FONT_WEIGHT;
}

function normalizeContentFontSizePx(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }
  return Math.min(MAX_CONTENT_FONT_SIZE_PX, Math.max(MIN_CONTENT_FONT_SIZE_PX, Math.round(value)));
}

function normalizeFontFamily(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : fallback;
}

export function normalizeAppearancePreferences(input: unknown): AppearancePreferences {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return {
      ...DEFAULT_APPEARANCE_PREFERENCES,
      colorOverrides: { light: {}, dark: {} },
    };
  }
  const record = input as Record<string, unknown>;
  const preset = isThemePresetId(record.preset)
    ? record.preset
    : DEFAULT_APPEARANCE_PREFERENCES.preset;
  const lightPreset = isThemePresetId(record.lightPreset) ? record.lightPreset : preset;
  const darkPreset = isThemePresetId(record.darkPreset) ? record.darkPreset : preset;
  return {
    preset,
    separateModePresets: record.separateModePresets === true,
    lightPreset,
    darkPreset,
    colorOverrides: normalizeColorOverrides(record.colorOverrides),
    uiFontFamily: normalizeFontFamily(record.uiFontFamily, SYSTEM_FONT_VALUE),
    uiFontWeight: normalizeUiFontWeight(record.uiFontWeight),
    contentFontFamily: normalizeFontFamily(record.contentFontFamily, SAME_AS_UI_FONT_VALUE),
    contentFontSizePx: normalizeContentFontSizePx(record.contentFontSizePx),
  };
}

export function loadAppearancePreferences(): AppearancePreferences {
  const rawValue = readSafeLocalStorage(APPEARANCE_PREFERENCES_STORAGE_KEY);
  if (!rawValue) {
    return {
      ...DEFAULT_APPEARANCE_PREFERENCES,
      colorOverrides: { light: {}, dark: {} },
    };
  }
  try {
    return normalizeAppearancePreferences(JSON.parse(rawValue));
  } catch {
    return {
      ...DEFAULT_APPEARANCE_PREFERENCES,
      colorOverrides: { light: {}, dark: {} },
    };
  }
}

export function writeAppearancePreferences(preferences: AppearancePreferences): void {
  writeSafeLocalStorage(
    APPEARANCE_PREFERENCES_STORAGE_KEY,
    JSON.stringify(normalizeAppearancePreferences(preferences)),
  );
}

export function resolveActivePresetId(
  preferences: Pick<
    AppearancePreferences,
    "preset" | "separateModePresets" | "lightPreset" | "darkPreset"
  >,
  mode: ThemeMode,
): ThemePresetId {
  if (!preferences.separateModePresets) {
    return preferences.preset;
  }
  return mode === "dark" ? preferences.darkPreset : preferences.lightPreset;
}

export function withThemePreset(
  preferences: AppearancePreferences,
  preset: ThemePresetId,
): AppearancePreferences {
  return {
    ...preferences,
    preset,
    colorOverrides: { ...preferences.colorOverrides, light: {}, dark: {} },
  };
}

export function withSeparateModePresets(
  preferences: AppearancePreferences,
  enabled: boolean,
): AppearancePreferences {
  return { ...preferences, separateModePresets: enabled };
}

export function withModeThemePreset(
  preferences: AppearancePreferences,
  mode: ThemeMode,
  preset: ThemePresetId,
): AppearancePreferences {
  return {
    ...preferences,
    ...(mode === "dark" ? { darkPreset: preset } : { lightPreset: preset }),
    colorOverrides: { ...preferences.colorOverrides, [mode]: {} },
  };
}

export function withColorOverride(
  preferences: AppearancePreferences,
  mode: ThemeMode,
  key: ColorOverrideKey,
  color: string | undefined,
): AppearancePreferences {
  const normalized = color === undefined ? undefined : normalizeHexColor(color);
  const nextOverride: ColorOverride = { ...preferences.colorOverrides[mode] };
  if (normalized) {
    nextOverride[key] = normalized;
  } else {
    delete nextOverride[key];
  }
  return {
    ...preferences,
    colorOverrides: { ...preferences.colorOverrides, [mode]: nextOverride },
  };
}

export function withResetModeColorOverrides(
  preferences: AppearancePreferences,
  mode: ThemeMode,
): AppearancePreferences {
  return {
    ...preferences,
    colorOverrides: { ...preferences.colorOverrides, [mode]: {} },
  };
}

export function withUiFontFamily(
  preferences: AppearancePreferences,
  fontFamily: string,
): AppearancePreferences {
  return {
    ...preferences,
    uiFontFamily: normalizeFontFamily(fontFamily, SYSTEM_FONT_VALUE),
  };
}

export function withUiFontWeight(
  preferences: AppearancePreferences,
  weight: UiFontWeight,
): AppearancePreferences {
  return { ...preferences, uiFontWeight: normalizeUiFontWeight(weight) };
}

export function withContentFontFamily(
  preferences: AppearancePreferences,
  fontFamily: string,
): AppearancePreferences {
  return {
    ...preferences,
    contentFontFamily: normalizeFontFamily(fontFamily, SAME_AS_UI_FONT_VALUE),
  };
}

export function withContentFontSizePx(
  preferences: AppearancePreferences,
  sizePx: number | null,
): AppearancePreferences {
  return {
    ...preferences,
    contentFontSizePx: normalizeContentFontSizePx(sizePx),
  };
}

function parseHexColor(color: string): [number, number, number] | undefined {
  const normalized = normalizeHexColor(color);
  if (!normalized) {
    return undefined;
  }
  return [
    Number.parseInt(normalized.slice(1, 3), 16),
    Number.parseInt(normalized.slice(3, 5), 16),
    Number.parseInt(normalized.slice(5, 7), 16),
  ];
}

function toLinearChannel(channel: number): number {
  const normalized = channel / 255;
  return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(color: string): number {
  const rgb = parseHexColor(color);
  if (!rgb) {
    return 0;
  }
  const r = toLinearChannel(rgb[0]);
  const g = toLinearChannel(rgb[1]);
  const b = toLinearChannel(rgb[2]);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function pickContrastingForeground(color: string): "#ffffff" | "#000000" {
  return relativeLuminance(color) > 0.5 ? "#000000" : "#ffffff";
}

function quoteFontFamily(name: string): string {
  return `"${name.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function resolveUiFontFamilyStack(fontFamily: string): string | undefined {
  const trimmed = fontFamily.trim();
  if (!trimmed || trimmed === SYSTEM_FONT_VALUE) {
    return undefined;
  }
  if (trimmed.includes(",")) {
    return trimmed;
  }
  const isSerif = /serif|georgia|times|songti|宋|楷|kaiti/i.test(trimmed) && !/sans/i.test(trimmed);
  return `${quoteFontFamily(trimmed)}, ${isSerif ? UI_SERIF_FALLBACK_STACK : UI_SANS_FALLBACK_STACK}`;
}

export function resolveContentFontFamilyStack(fontFamily: string): string | undefined {
  const trimmed = fontFamily.trim();
  if (!trimmed || trimmed === SAME_AS_UI_FONT_VALUE) {
    return undefined;
  }
  if (trimmed === SYSTEM_FONT_VALUE) {
    return UI_SANS_FALLBACK_STACK;
  }
  return resolveUiFontFamilyStack(trimmed);
}

export interface EffectiveAppearanceColors {
  mode: ThemeMode;
  presetId: ThemePresetId;
  background: string;
  sidebar: string;
  header: string;
  panel: string;
  card: string;
  input: string;
  foreground: string;
  accent: string;
  primary: string;
  primaryForeground: string;
  diffAdded: string;
  diffRemoved: string;
  seeded: boolean;
  accentLinked: boolean;
  hasOverrides: boolean;
}

export function resolveEffectiveAppearanceColors(
  preferences: AppearancePreferences,
  mode: ThemeMode,
): EffectiveAppearanceColors {
  const presetId = resolveActivePresetId(preferences, mode);
  const preset = THEME_PRESETS[presetId][mode];
  const override = normalizeColorOverride(preferences.colorOverrides[mode]);
  const hasOverrides = Boolean(override.accent || override.background || override.foreground);
  const background = override.background ?? preset.background;
  const foreground = override.foreground ?? preset.foreground;
  const accent = override.accent ?? preset.accent;
  const backgroundOverridden = Boolean(override.background);
  const sidebar = backgroundOverridden
    ? mode === "light"
      ? `color-mix(in oklab, ${background} 95.5%, ${foreground})`
      : `color-mix(in oklab, ${background} 84%, #000000)`
    : preset.sidebar;
  const card = backgroundOverridden
    ? mode === "light"
      ? `color-mix(in oklab, ${background} 98%, #ffffff)`
      : `color-mix(in oklab, ${background} 93%, #ffffff)`
    : preset.card;
  const input = backgroundOverridden
    ? mode === "light"
      ? `color-mix(in oklab, ${background} 98%, #ffffff)`
      : `color-mix(in oklab, ${background} 92%, #ffffff)`
    : preset.input;
  const header = backgroundOverridden ? background : preset.header;
  const panel = backgroundOverridden ? background : preset.panel;
  const seeded = presetId !== "harnex" || hasOverrides;
  const accentLinked = presetId !== "harnex" || Boolean(override.accent);
  const primary = accentLinked ? accent : mode === "light" ? "#000000" : "#ffffff";
  const primaryForeground = accentLinked
    ? pickContrastingForeground(accent)
    : mode === "light"
      ? "#ffffff"
      : "#000000";
  return {
    mode,
    presetId,
    background,
    sidebar,
    header,
    panel,
    card,
    input,
    foreground,
    accent,
    primary,
    primaryForeground,
    diffAdded: preset.diffAdded,
    diffRemoved: preset.diffRemoved,
    seeded,
    accentLinked,
    hasOverrides,
  };
}

export interface PresetPreviewColors {
  background: string;
  sidebar: string;
  card: string;
  foreground: string;
  accent: string;
  primary: string;
  primaryForeground: string;
}

export function resolvePresetPreviewColors(
  presetId: ThemePresetId,
  mode: ThemeMode,
): PresetPreviewColors {
  const preset = THEME_PRESETS[presetId][mode];
  const accentLinked = presetId !== "harnex";
  const primary = accentLinked ? preset.accent : mode === "light" ? "#000000" : "#ffffff";
  const primaryForeground = accentLinked
    ? pickContrastingForeground(preset.accent)
    : mode === "light"
      ? "#ffffff"
      : "#000000";
  return {
    background: preset.background,
    sidebar: preset.sidebar,
    card: preset.card,
    foreground: preset.foreground,
    accent: preset.accent,
    primary,
    primaryForeground,
  };
}

export const APPEARANCE_THEME_VARIABLE_NAMES = [
  "--color-background",
  "--color-sidebar",
  "--color-header",
  "--color-panel",
  "--color-card",
  "--color-input",
  "--color-popover",
  "--color-popover-foreground",
  "--color-popover-header",
  "--color-popover-border",
  "--color-menu",
  "--color-menu-hover",
  "--color-tab",
  "--color-tab-active",
  "--color-tab-border",
  "--color-foreground",
  "--color-foreground-subtle",
  "--color-foreground-subtlest",
  "--color-border",
  "--color-border-hover",
  "--color-card-border",
  "--color-hover",
  "--color-selected",
  "--color-surface",
  "--color-surface-hover",
  "--color-user-message-bubble",
  "--color-secondary",
  "--color-card-selected",
  "--color-input-focused",
  "--color-input-border",
  "--color-input-border-hover",
  "--color-input-border-focused",
  "--color-background-alt",
  "--color-background-win-alt",
  "--color-tag",
  "--color-markdown-inline-code",
  "--color-toast",
  "--color-tooltip",
  "--color-tooltip-foreground",
  "--color-tooltip-tag",
  "--color-tooltip-tag-foreground",
  "--color-diff-added",
  "--color-diff-removed",
  "--color-primary",
  "--color-primary-foreground",
  "--color-foreground-inverse",
  "--color-brand",
  "--color-resize-handle",
  "--color-accent",
  "--color-usage-chart-1",
  "--color-context-breakdown-1",
  "--color-context-breakdown-2",
  "--color-context-breakdown-3",
  "--color-context-breakdown-4",
  "--color-context-breakdown-5",
  "--color-context-breakdown-6",
  "--color-context-breakdown-7",
  "--harnex-link-color",
] as const;

export interface AppearanceThemeResolution {
  presetId: ThemePresetId;
  seeded: boolean;
  variables: Record<string, string>;
}

export function buildAppearanceThemeResolution(
  preferences: AppearancePreferences,
  mode: ThemeMode,
): AppearanceThemeResolution {
  const effective = resolveEffectiveAppearanceColors(preferences, mode);
  if (!effective.seeded) {
    return { presetId: effective.presetId, seeded: false, variables: {} };
  }
  const { background, foreground, accent, mode: resolvedMode } = effective;
  const subtlePercent = 68;
  const subtlestPercent = resolvedMode === "dark" ? 40 : 42;
  const borderPercent = resolvedMode === "dark" ? 12 : 10;
  const borderHoverPercent = resolvedMode === "dark" ? 20 : 17;
  const hoverPercent = resolvedMode === "dark" ? 7 : 5.5;
  const selectedPercent = resolvedMode === "dark" ? 18 : 13;
  const bubblePercent = resolvedMode === "dark" ? 8 : 5;
  const surfacePercent = resolvedMode === "dark" ? 5 : 3;
  const surfaceHoverPercent = resolvedMode === "dark" ? 9 : 5.5;
  const secondaryMix = resolvedMode === "dark" ? 86 : 88;
  const subtle = `color-mix(in oklab, ${foreground} ${subtlePercent}%, transparent)`;
  const subtlest = `color-mix(in oklab, ${foreground} ${subtlestPercent}%, transparent)`;
  const border = `color-mix(in oklab, ${foreground} ${borderPercent}%, transparent)`;
  const borderHover = `color-mix(in oklab, ${foreground} ${borderHoverPercent}%, transparent)`;
  const hover = `color-mix(in oklab, ${foreground} ${hoverPercent}%, transparent)`;
  const surface = `color-mix(in oklab, ${foreground} ${surfacePercent}%, transparent)`;
  const variables: Record<string, string> = {
    "--color-background": background,
    "--color-sidebar": effective.sidebar,
    "--color-header": effective.header,
    "--color-panel": effective.panel,
    "--color-card": effective.card,
    "--color-input": effective.input,
    "--color-popover": effective.card,
    "--color-popover-foreground": foreground,
    "--color-popover-header": effective.header,
    "--color-popover-border": border,
    "--color-menu": effective.card,
    "--color-menu-hover": hover,
    "--color-tab": effective.sidebar,
    "--color-tab-active":
      resolvedMode === "light" && !effective.hasOverrides ? effective.sidebar : background,
    "--color-tab-border": border,
    "--color-foreground": foreground,
    "--color-foreground-subtle": subtle,
    "--color-foreground-subtlest": subtlest,
    "--color-border": border,
    "--color-border-hover": borderHover,
    "--color-card-border": border,
    "--color-hover": hover,
    "--color-selected": `color-mix(in oklab, ${accent} ${selectedPercent}%, transparent)`,
    "--color-surface": surface,
    "--color-surface-hover": `color-mix(in oklab, ${foreground} ${surfaceHoverPercent}%, transparent)`,
    "--color-user-message-bubble": `color-mix(in oklab, ${foreground} ${bubblePercent}%, transparent)`,
    "--color-secondary": `color-mix(in oklab, ${background} ${secondaryMix}%, ${foreground})`,
    "--color-card-selected": effective.input,
    "--color-input-focused": effective.input,
    "--color-input-border": border,
    "--color-input-border-hover": borderHover,
    "--color-input-border-focused": borderHover,
    "--color-background-alt": `color-mix(in oklab, ${background} 70%, transparent)`,
    "--color-background-win-alt": effective.card,
    "--color-tag": `color-mix(in oklab, ${foreground} 10%, transparent)`,
    "--color-markdown-inline-code": `color-mix(in oklab, ${foreground} 10%, transparent)`,
    "--color-toast": effective.card,
    "--color-tooltip": effective.card,
    "--color-tooltip-foreground": foreground,
    "--color-tooltip-tag": surface,
    "--color-tooltip-tag-foreground": `color-mix(in oklab, ${foreground} 60%, transparent)`,
    "--color-diff-added": effective.diffAdded,
    "--color-diff-removed": effective.diffRemoved,
  };
  if (effective.accentLinked) {
    const accentSoftPercent = resolvedMode === "dark" ? 18 : 12;
    const mixWhite = (percent: number) => `color-mix(in oklab, ${accent} ${percent}%, #ffffff)`;
    Object.assign(variables, {
      "--color-primary": accent,
      "--color-primary-foreground": effective.primaryForeground,
      "--color-foreground-inverse": effective.primaryForeground,
      "--color-brand": accent,
      "--color-resize-handle": accent,
      "--color-accent": `color-mix(in oklab, ${accent} ${accentSoftPercent}%, transparent)`,
      "--color-usage-chart-1": accent,
      "--color-context-breakdown-1": accent,
      "--color-context-breakdown-2": mixWhite(85),
      "--color-context-breakdown-3": mixWhite(70),
      "--color-context-breakdown-4": mixWhite(55),
      "--color-context-breakdown-5": mixWhite(42),
      "--color-context-breakdown-6": mixWhite(30),
      "--color-context-breakdown-7": mixWhite(18),
      "--harnex-link-color": accent,
    });
  }
  return { presetId: effective.presetId, seeded: true, variables };
}

function readDocumentMode(doc: Document): ThemeMode {
  return doc.documentElement.classList.contains("dark") ? "dark" : "light";
}

export function applyAppearanceTheme(
  preferences: AppearancePreferences,
  options?: { mode?: ThemeMode; doc?: Document },
): AppearanceThemeResolution {
  const doc = options?.doc ?? (typeof document === "undefined" ? undefined : document);
  const mode = options?.mode ?? (doc ? readDocumentMode(doc) : "light");
  const resolution = buildAppearanceThemeResolution(preferences, mode);
  if (!doc) {
    return resolution;
  }
  const root = doc.documentElement;
  root.setAttribute("data-harnex-theme-preset", resolution.presetId);
  const rootStyle = root.style;
  for (const variableName of APPEARANCE_THEME_VARIABLE_NAMES) {
    rootStyle.removeProperty(variableName);
  }
  if (resolution.seeded) {
    for (const [name, value] of Object.entries(resolution.variables)) {
      rootStyle.setProperty(name, value);
    }
  }
  return resolution;
}

export function applyAppearanceFonts(
  preferences: AppearancePreferences,
  options?: { mode?: ThemeMode; doc?: Document },
): void {
  const doc = options?.doc ?? (typeof document === "undefined" ? undefined : document);
  const rootStyle = doc?.documentElement?.style;
  if (!rootStyle?.setProperty) {
    return;
  }
  const uiFontStack = resolveUiFontFamilyStack(preferences.uiFontFamily);
  if (uiFontStack) {
    rootStyle.setProperty("--harnex-ui-font-family", uiFontStack);
  } else {
    rootStyle.removeProperty("--harnex-ui-font-family");
  }
  rootStyle.setProperty("--harnex-ui-font-weight", String(preferences.uiFontWeight));
  const contentFontStack = resolveContentFontFamilyStack(preferences.contentFontFamily);
  if (contentFontStack) {
    rootStyle.setProperty("--harnex-content-font-family", contentFontStack);
  } else {
    rootStyle.removeProperty("--harnex-content-font-family");
  }
  if (preferences.contentFontSizePx !== null) {
    rootStyle.setProperty("--harnex-content-font-size", `${preferences.contentFontSizePx}px`);
  } else {
    rootStyle.removeProperty("--harnex-content-font-size");
  }
}

export function applyAppearancePreferences(
  preferences: AppearancePreferences,
  options?: { mode?: ThemeMode; doc?: Document },
): AppearanceThemeResolution {
  const resolution = applyAppearanceTheme(preferences, options);
  applyAppearanceFonts(preferences, options);
  return resolution;
}

export function subscribeToAppearancePreferencesStorageChanges(): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  const handleStorage = (event: StorageEvent) => {
    if (event.key !== APPEARANCE_PREFERENCES_STORAGE_KEY) {
      return;
    }
    applyAppearancePreferences(loadAppearancePreferences());
  };
  window.addEventListener("storage", handleStorage);
  return () => window.removeEventListener("storage", handleStorage);
}
