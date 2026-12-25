/**
 * 代码预览设置的类型与默认值。
 *
 * 独立的中立模块：若定义在 zustand store（@/store/index.ts）里，
 * 纯展示组件（ai-elements / ToolCallBlocks）为了拿类型和默认值就要依赖 store。
 * store 只做 re-export，展示组件改为 props 传入 + 本模块默认值兜底。
 */
import type { BundledTheme } from "shiki";
import { readSafeLocalStorage } from "@/lib/browserEnvironment.js";

export const CODE_PREVIEW_SETTINGS_STORAGE_KEY = "zcode-code-preview-settings";
export const DEFAULT_CODE_FONT_SIZE_PX = 12;
export const MIN_CODE_FONT_SIZE_PX = 12;
export const MAX_CODE_FONT_SIZE_PX = 20;
export const DEFAULT_CODE_FONT_FAMILY = "system";

/** 与 styles.css 中 --font-mono 一致的 CJK 无衬线回退链，避免 Windows 中文落到宋体。 */
export const CODE_FONT_CJK_FALLBACK =
  '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", monospace';
export const DEFAULT_CODE_FONT_STACK = `ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", ${CODE_FONT_CJK_FALLBACK}`;

export interface CodePreviewSettings {
  lightTheme: BundledTheme;
  darkTheme: BundledTheme;
  showLineNumbers: boolean;
  wrapLongLines: boolean;
  fontSizePx: number;
  fontFamily: string;
}

export const DEFAULT_CODE_PREVIEW_SETTINGS: CodePreviewSettings = {
  lightTheme: "github-light",
  darkTheme: "github-dark",
  showLineNumbers: true,
  wrapLongLines: false,
  fontSizePx: DEFAULT_CODE_FONT_SIZE_PX,
  fontFamily: DEFAULT_CODE_FONT_FAMILY,
};

export function normalizeCodePreviewFontFamily(value: unknown): string {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : DEFAULT_CODE_FONT_FAMILY;
}

export function normalizeCodePreviewSettings(
  input?: Partial<CodePreviewSettings> | null,
): CodePreviewSettings {
  const fontSizePx =
    typeof input?.fontSizePx === "number" && Number.isFinite(input.fontSizePx)
      ? Math.min(
          MAX_CODE_FONT_SIZE_PX,
          Math.max(MIN_CODE_FONT_SIZE_PX, Math.round(input.fontSizePx)),
        )
      : DEFAULT_CODE_PREVIEW_SETTINGS.fontSizePx;
  return {
    ...DEFAULT_CODE_PREVIEW_SETTINGS,
    ...input,
    fontSizePx,
    fontFamily: normalizeCodePreviewFontFamily(input?.fontFamily),
  };
}

export function loadCodePreviewSettings(): CodePreviewSettings {
  try {
    const raw = readSafeLocalStorage(CODE_PREVIEW_SETTINGS_STORAGE_KEY);
    if (!raw) {
      return DEFAULT_CODE_PREVIEW_SETTINGS;
    }
    const parsed = JSON.parse(raw) as Partial<CodePreviewSettings> | null;
    return normalizeCodePreviewSettings(parsed);
  } catch {
    return DEFAULT_CODE_PREVIEW_SETTINGS;
  }
}

function quoteFontName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    return trimmed;
  }
  return `"${trimmed.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** 返回写入 --font-mono 的完整栈；system 返回 undefined 以沿用 styles.css 的默认与语言规则。 */
export function resolveCodeFontFamilyStack(fontFamily: string): string | undefined {
  const normalized = normalizeCodePreviewFontFamily(fontFamily);
  if (normalized === DEFAULT_CODE_FONT_FAMILY) {
    return undefined;
  }
  if (normalized.includes(",")) {
    return normalized.includes("monospace")
      ? normalized
      : `${normalized}, ${CODE_FONT_CJK_FALLBACK}`;
  }
  return `${quoteFontName(normalized)}, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", ${CODE_FONT_CJK_FALLBACK}`;
}

export function applyCodePreviewFontSettings(
  settings: Pick<CodePreviewSettings, "fontFamily" | "fontSizePx">,
): void {
  const rootStyle = typeof document === "undefined" ? undefined : document.documentElement?.style;
  if (!rootStyle?.setProperty) {
    return;
  }
  const normalized = normalizeCodePreviewSettings(settings);
  rootStyle.setProperty("--harnex-code-font-size", `${normalized.fontSizePx}px`);
  const fontStack = resolveCodeFontFamilyStack(normalized.fontFamily);
  if (fontStack) {
    rootStyle.setProperty("--font-mono", fontStack);
  } else {
    rootStyle.removeProperty("--font-mono");
  }
}
