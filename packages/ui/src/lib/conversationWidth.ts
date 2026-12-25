import { readSafeLocalStorage, writeSafeLocalStorage } from "@/lib/browserEnvironment.js";

export const DEFAULT_CONVERSATION_WIDTH_PCT = 100;
export const MIN_CONVERSATION_WIDTH_PCT = 50;
export const MAX_CONVERSATION_WIDTH_PCT = 100;
export const DEFAULT_CONVERSATION_MIN_WIDTH_PX = 480;
export const DEFAULT_CONVERSATION_MAX_WIDTH_PX = 840;
export const MIN_CONVERSATION_MIN_WIDTH_PX = 320;
export const MAX_CONVERSATION_MIN_WIDTH_PX = 1200;
export const MIN_CONVERSATION_MAX_WIDTH_PX = 520;
export const MAX_CONVERSATION_MAX_WIDTH_PX = 1600;
export const CONVERSATION_WIDTH_STORAGE_KEY = "harnex-conversation-width";

export interface ConversationWidthPreference {
  widthPct: number;
  minWidthPx: number;
  maxWidthPx: number;
}

export const DEFAULT_CONVERSATION_WIDTH_PREFERENCE: ConversationWidthPreference = {
  widthPct: DEFAULT_CONVERSATION_WIDTH_PCT,
  minWidthPx: DEFAULT_CONVERSATION_MIN_WIDTH_PX,
  maxWidthPx: DEFAULT_CONVERSATION_MAX_WIDTH_PX,
};

function clampRounded(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function normalizeConversationWidthPreference(
  input?: Partial<ConversationWidthPreference> | null,
): ConversationWidthPreference {
  const widthPct = clampRounded(
    input?.widthPct,
    MIN_CONVERSATION_WIDTH_PCT,
    MAX_CONVERSATION_WIDTH_PCT,
    DEFAULT_CONVERSATION_WIDTH_PCT,
  );
  const minWidthPx = clampRounded(
    input?.minWidthPx,
    MIN_CONVERSATION_MIN_WIDTH_PX,
    MAX_CONVERSATION_MIN_WIDTH_PX,
    DEFAULT_CONVERSATION_MIN_WIDTH_PX,
  );
  const requestedMaxWidthPx = clampRounded(
    input?.maxWidthPx,
    MIN_CONVERSATION_MAX_WIDTH_PX,
    MAX_CONVERSATION_MAX_WIDTH_PX,
    DEFAULT_CONVERSATION_MAX_WIDTH_PX,
  );
  // 输入冲突时抬高上限，保证 min <= max 且两侧仍落在各自允许区间。
  const maxWidthPx = Math.max(minWidthPx, requestedMaxWidthPx);
  return { widthPct, minWidthPx, maxWidthPx };
}

export function formatConversationContentWidth(preference: ConversationWidthPreference): string {
  const normalized = normalizeConversationWidthPreference(preference);
  return `min(100%, clamp(${normalized.minWidthPx}px, ${normalized.widthPct}%, ${normalized.maxWidthPx}px))`;
}

export function isDefaultConversationWidthPreference(
  preference: Partial<ConversationWidthPreference>,
): boolean {
  const normalized = normalizeConversationWidthPreference(preference);
  return (
    normalized.widthPct === DEFAULT_CONVERSATION_WIDTH_PCT &&
    normalized.minWidthPx === DEFAULT_CONVERSATION_MIN_WIDTH_PX &&
    normalized.maxWidthPx === DEFAULT_CONVERSATION_MAX_WIDTH_PX
  );
}

export function loadConversationWidthPreference(): ConversationWidthPreference {
  const rawValue = readSafeLocalStorage(CONVERSATION_WIDTH_STORAGE_KEY);
  if (!rawValue) {
    return DEFAULT_CONVERSATION_WIDTH_PREFERENCE;
  }
  try {
    const parsed = JSON.parse(rawValue) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return DEFAULT_CONVERSATION_WIDTH_PREFERENCE;
    }
    return normalizeConversationWidthPreference(parsed as Partial<ConversationWidthPreference>);
  } catch {
    return DEFAULT_CONVERSATION_WIDTH_PREFERENCE;
  }
}

export function writeConversationWidthPreference(preference: ConversationWidthPreference): void {
  writeSafeLocalStorage(CONVERSATION_WIDTH_STORAGE_KEY, JSON.stringify(preference));
}

export function applyConversationWidthPreference(preference: ConversationWidthPreference): void {
  const normalized = normalizeConversationWidthPreference(preference);
  const rootStyle = typeof document === "undefined" ? undefined : document.documentElement?.style;
  if (!rootStyle?.setProperty) {
    return;
  }
  rootStyle.setProperty("--harnex-chat-width-pct", `${normalized.widthPct}%`);
  rootStyle.setProperty("--harnex-chat-min-width", `${normalized.minWidthPx}px`);
  rootStyle.setProperty("--harnex-chat-max-width", `${normalized.maxWidthPx}px`);
  rootStyle.setProperty("--harnex-chat-content-width", formatConversationContentWidth(normalized));
}

export function subscribeToConversationWidthStorageChanges(): () => void {
  const handleStorage = (event: StorageEvent) => {
    if (event.key !== CONVERSATION_WIDTH_STORAGE_KEY) {
      return;
    }
    applyConversationWidthPreference(loadConversationWidthPreference());
  };
  window.addEventListener("storage", handleStorage);
  return () => window.removeEventListener("storage", handleStorage);
}
