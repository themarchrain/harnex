import { useEffect, useMemo, useRef, useState } from "react";
import { Input } from "@/components/ui/input.js";
import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  SAME_AS_UI_FONT_VALUE,
  SYSTEM_FONT_VALUE,
  THEME_PRESET_IDS,
  resolvePresetPreviewColors,
  type ThemeMode,
  type ThemePresetId,
} from "@/lib/appearancePreferences.js";
import { DEFAULT_CODE_FONT_FAMILY } from "@/lib/codePreviewSettings.js";
import { loadLocalFontFamilies } from "@/lib/localFonts.js";

export type FontFamilyPickerKind = "ui" | "content" | "code";

interface FontPresetOption {
  value: string;
  labelKey?: string;
  label?: string;
}

export const UI_FONT_PRESETS: readonly FontPresetOption[] = [
  { value: SYSTEM_FONT_VALUE, labelKey: "settings.font.family.system" },
  {
    value: '"Inter", "PingFang SC", "Microsoft YaHei UI", sans-serif',
    labelKey: "settings.font.family.inter",
  },
  {
    value: '"Microsoft YaHei UI", "PingFang SC", sans-serif',
    labelKey: "settings.font.family.msYahei",
  },
  {
    value: 'Georgia, "Songti SC", "Noto Serif SC", serif',
    labelKey: "settings.font.family.serif",
  },
];

export const CONTENT_FONT_PRESETS: readonly FontPresetOption[] = [
  { value: SAME_AS_UI_FONT_VALUE, labelKey: "settings.font.family.same" },
  ...UI_FONT_PRESETS.filter((option) => option.value !== SYSTEM_FONT_VALUE),
];

export const CODE_FONT_PRESETS: readonly FontPresetOption[] = [
  { value: DEFAULT_CODE_FONT_FAMILY, labelKey: "settings.font.family.systemMono" },
  { value: "Cascadia Code", label: "Cascadia Code" },
  { value: "JetBrains Mono", label: "JetBrains Mono" },
  { value: "Consolas", label: "Consolas" },
  { value: "Fira Code", label: "Fira Code" },
  { value: "SF Mono", label: "SF Mono" },
  { value: "Menlo", label: "Menlo" },
];

export const ACCENT_COLOR_SWATCHES = [
  "#0b7fff",
  "#007acc",
  "#10a37f",
  "#cc7d5e",
  "#7c3aed",
] as const;

const CUSTOM_FONT_VALUE = "__custom__";

function isKnownFontValue(
  value: string,
  presets: readonly FontPresetOption[],
  defaultValue: string,
  localFonts: readonly string[],
): boolean {
  return (
    value === defaultValue ||
    presets.some((option) => option.value === value) ||
    localFonts.includes(value)
  );
}

function getFontKindDefaults(kind: FontFamilyPickerKind): {
  presets: readonly FontPresetOption[];
  defaultValue: string;
  curatedGroupKey: string;
  customPlaceholderKey: string;
} {
  if (kind === "code") {
    return {
      presets: CODE_FONT_PRESETS,
      defaultValue: DEFAULT_CODE_FONT_FAMILY,
      curatedGroupKey: "settings.font.family.curatedMono",
      customPlaceholderKey: "settings.font.family.customMonoPlaceholder",
    };
  }
  if (kind === "content") {
    return {
      presets: CONTENT_FONT_PRESETS,
      defaultValue: SAME_AS_UI_FONT_VALUE,
      curatedGroupKey: "settings.font.family.curated",
      customPlaceholderKey: "settings.font.family.customPlaceholder",
    };
  }
  return {
    presets: UI_FONT_PRESETS,
    defaultValue: SYSTEM_FONT_VALUE,
    curatedGroupKey: "settings.font.family.curated",
    customPlaceholderKey: "settings.font.family.customPlaceholder",
  };
}

export function FontFamilyPicker({
  kind,
  value,
  onChange,
  ariaLabel,
}: {
  kind: FontFamilyPickerKind;
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
}) {
  const { intl } = useZCodeIntl();
  const { presets, defaultValue, curatedGroupKey, customPlaceholderKey } =
    getFontKindDefaults(kind);
  const [localFonts, setLocalFonts] = useState<readonly string[]>([]);
  const [customMode, setCustomMode] = useState(false);
  const [customDraft, setCustomDraft] = useState(() =>
    isKnownFontValue(value, presets, defaultValue, []) ? "" : value,
  );
  const previousValueRef = useRef(value);

  useEffect(() => {
    let cancelled = false;
    void loadLocalFontFamilies().then((fonts) => {
      if (!cancelled) {
        setLocalFonts(fonts);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (previousValueRef.current === value) {
      return;
    }
    previousValueRef.current = value;
    if (!isKnownFontValue(value, presets, defaultValue, localFonts)) {
      if (customDraft.trim() !== value) {
        setCustomMode(false);
        setCustomDraft(value);
      }
      return;
    }
    if (customMode) {
      if (customDraft.trim() === value) {
        return;
      }
      setCustomMode(false);
      setCustomDraft("");
      return;
    }
    if (customDraft !== "") {
      setCustomDraft("");
    }
  }, [value, customMode, customDraft, presets, defaultValue, localFonts]);

  const presetValues = useMemo(() => new Set(presets.map((option) => option.value)), [presets]);
  const localOptions = useMemo(
    () => localFonts.filter((family) => !presetValues.has(family)),
    [localFonts, presetValues],
  );
  const isKnownValue = isKnownFontValue(value, presets, defaultValue, localFonts);
  const showCustom = customMode || !isKnownValue;
  const selectValue = showCustom ? CUSTOM_FONT_VALUE : value;

  const handleSelectChange = (nextValue: string) => {
    if (nextValue === CUSTOM_FONT_VALUE) {
      setCustomMode(true);
      setCustomDraft(isKnownValue ? "" : value);
      return;
    }
    setCustomMode(false);
    setCustomDraft("");
    onChange(nextValue);
  };

  const handleCustomChange = (rawValue: string) => {
    setCustomDraft(rawValue);
    const trimmed = rawValue.trim();
    if (trimmed && trimmed !== value) {
      onChange(trimmed);
    }
  };

  return (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
      <select
        aria-label={ariaLabel}
        data-font-picker={kind}
        value={selectValue}
        onChange={(event) => handleSelectChange(event.currentTarget.value)}
        className="h-8 w-[230px] min-w-0 rounded-lg border border-input-border bg-input pl-3 pr-2 text-ui-base text-foreground outline-none transition-colors hover:border-input-border-hover focus-visible:border-input-border-focused focus-visible:bg-input-focused"
      >
        <optgroup label={intl.formatMessage({ id: curatedGroupKey })}>
          {presets.map((option) => (
            <option key={option.value} value={option.value}>
              {option.labelKey
                ? intl.formatMessage({ id: option.labelKey })
                : (option.label ?? option.value)}
            </option>
          ))}
        </optgroup>
        {localOptions.length > 0 ? (
          <optgroup label={intl.formatMessage({ id: "settings.font.family.local" })}>
            {localOptions.map((family) => (
              <option key={family} value={family}>
                {family}
              </option>
            ))}
          </optgroup>
        ) : null}
        <option value={CUSTOM_FONT_VALUE}>
          {intl.formatMessage({ id: "settings.font.family.custom" })}
        </option>
      </select>
      {showCustom ? (
        <Input
          type="text"
          aria-label={`${ariaLabel} ${intl.formatMessage({ id: "settings.font.family.custom" })}`}
          data-font-picker-custom={kind}
          value={customDraft}
          placeholder={intl.formatMessage({ id: customPlaceholderKey })}
          onChange={(event) => handleCustomChange(event.currentTarget.value)}
          onBlur={() => {
            const trimmed = customDraft.trim();
            if (trimmed) {
              if (trimmed !== value) {
                onChange(trimmed);
              }
              return;
            }
            setCustomDraft("");
            setCustomMode(false);
            if (!isKnownValue && value !== defaultValue) {
              onChange(defaultValue);
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.currentTarget.blur();
            } else if (event.key === "Escape") {
              event.preventDefault();
              setCustomDraft("");
              setCustomMode(false);
            }
          }}
          className="h-8 w-[165px] min-w-0"
        />
      ) : null}
    </div>
  );
}

export function ThemePresetGrid({
  mode,
  value,
  onSelect,
  ariaLabel,
}: {
  mode: ThemeMode;
  value: ThemePresetId;
  onSelect: (preset: ThemePresetId) => void;
  ariaLabel: string;
}) {
  const { intl } = useZCodeIntl();
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5"
    >
      {THEME_PRESET_IDS.map((presetId) => {
        const palette = resolvePresetPreviewColors(presetId, mode);
        const active = presetId === value;
        return (
          <button
            key={presetId}
            type="button"
            role="radio"
            aria-checked={active}
            data-theme-preset-option={presetId}
            onClick={() => onSelect(presetId)}
            className={cn(
              "flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-2 text-left transition-colors",
              active
                ? "border-primary bg-hover"
                : "border-border hover:border-border-hover hover:bg-hover",
            )}
          >
            <span
              aria-hidden="true"
              className="flex h-[54px] w-full overflow-hidden rounded-md border border-black/10"
              style={{ background: palette.background }}
            >
              <span className="block h-full w-[30%]" style={{ background: palette.sidebar }} />
              <span className="flex h-full min-w-0 flex-1 flex-col justify-center gap-1.5 p-1.5">
                <span
                  className="block h-1 w-4/5 rounded-full opacity-75"
                  style={{ background: palette.foreground }}
                />
                <span
                  className="block h-1 w-3/5 rounded-full opacity-50"
                  style={{ background: palette.foreground }}
                />
                <span
                  className="ml-auto block h-1.5 w-5 rounded-full"
                  style={{ background: palette.primary }}
                />
              </span>
            </span>
            <span
              className={cn(
                "truncate text-ui-base",
                active ? "font-medium text-foreground" : "text-foreground-subtle",
              )}
            >
              {intl.formatMessage({ id: `settings.themePreset.${presetId}` })}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function ColorInputChip({
  value,
  onChange,
  ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
}) {
  return (
    <label className="inline-flex h-8 items-center gap-2 rounded-lg border border-input-border bg-input px-2 text-foreground-subtle transition-colors hover:border-input-border-hover focus-within:border-input-border-focused">
      <input
        type="color"
        value={value}
        aria-label={ariaLabel}
        onChange={(event) => onChange(event.currentTarget.value)}
        className="size-5 cursor-pointer rounded border-0 bg-transparent p-0"
      />
      <span className="min-w-[68px] text-ui-base uppercase tabular-nums">{value}</span>
    </label>
  );
}

export function AccentSwatch({
  color,
  active,
  onSelect,
  ariaLabel,
}: {
  color: string;
  active: boolean;
  onSelect: (color: string) => void;
  ariaLabel: string;
}) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      aria-pressed={active}
      data-accent-swatch={color}
      onClick={() => onSelect(color)}
      className={cn(
        "size-5 shrink-0 cursor-pointer rounded-full border-2 transition-transform",
        active ? "border-foreground scale-110" : "border-transparent hover:scale-110",
      )}
      style={{ background: color }}
    />
  );
}
