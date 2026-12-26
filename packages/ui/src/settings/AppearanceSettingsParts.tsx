import { useEffect, useMemo, useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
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

function getFontKindDefaults(kind: FontFamilyPickerKind): {
  presets: readonly FontPresetOption[];
  curatedGroupKey: string;
} {
  if (kind === "code") {
    return {
      presets: CODE_FONT_PRESETS,
      curatedGroupKey: "settings.font.family.curatedMono",
    };
  }
  if (kind === "content") {
    return {
      presets: CONTENT_FONT_PRESETS,
      curatedGroupKey: "settings.font.family.curated",
    };
  }
  return {
    presets: UI_FONT_PRESETS,
    curatedGroupKey: "settings.font.family.curated",
  };
}

function matchFontScore(text: string, normalizedQuery: string): number {
  if (!normalizedQuery) {
    return 1;
  }
  const lower = text.toLowerCase();
  if (lower.startsWith(normalizedQuery)) {
    return 2;
  }
  return lower.includes(normalizedQuery) ? 1 : 0;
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
  const { presets, curatedGroupKey } = getFontKindDefaults(kind);
  const [localFonts, setLocalFonts] = useState<readonly string[]>([]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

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

  const presetValues = useMemo(() => new Set(presets.map((option) => option.value)), [presets]);
  const localOptions = useMemo(
    () => localFonts.filter((family) => !presetValues.has(family)),
    [localFonts, presetValues],
  );
  const resolvePresetLabel = (option: FontPresetOption) =>
    option.labelKey ? intl.formatMessage({ id: option.labelKey }) : (option.label ?? option.value);

  const currentPreset = presets.find((option) => option.value === value);
  const currentLabel = currentPreset ? resolvePresetLabel(currentPreset) : value;
  const trimmedQuery = query.trim();
  const normalizedQuery = trimmedQuery.toLowerCase();

  const filteredPresets = presets
    .map((option, index) => {
      const label = resolvePresetLabel(option);
      const score = Math.max(
        matchFontScore(label, normalizedQuery),
        matchFontScore(option.value, normalizedQuery),
      );
      return { option, label, score, index };
    })
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score || left.index - right.index);

  const filteredLocalOptions = localOptions
    .map((family) => ({ family, score: matchFontScore(family, normalizedQuery) }))
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score || left.family.localeCompare(right.family))
    .map((entry) => entry.family);

  const exactMatch =
    trimmedQuery.length > 0 &&
    (presets.some((option) => {
      const label = resolvePresetLabel(option);
      return (
        option.value.toLowerCase() === normalizedQuery || label.toLowerCase() === normalizedQuery
      );
    }) ||
      localOptions.some((family) => family.toLowerCase() === normalizedQuery));
  const showCustomOption = trimmedQuery.length > 0 && !exactMatch;

  const handleSelect = (nextValue: string) => {
    setOpen(false);
    setQuery("");
    if (nextValue !== value) {
      onChange(nextValue);
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    setQuery("");
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={ariaLabel}
          data-font-picker={kind}
          className="flex h-8 w-[260px] min-w-0 items-center justify-between gap-2 rounded-lg border border-input-border bg-input pl-3 pr-2 text-left text-ui-base text-foreground outline-none transition-colors hover:border-input-border-hover focus-visible:border-input-border-focused focus-visible:bg-input-focused aria-expanded:border-input-border-hover"
        >
          <span className="min-w-0 flex-1 truncate whitespace-nowrap">{currentLabel}</span>
          <ChevronDownIcon className="pointer-events-none size-4 shrink-0 text-foreground-subtle" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        avoidCollisions
        className="w-[280px] gap-0 rounded-lg border border-popover-border bg-menu p-0 text-foreground shadow-md"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const target = event.currentTarget;
          if (target instanceof HTMLElement) {
            target.querySelector<HTMLElement>('[data-slot="command-input"]')?.focus();
          }
        }}
      >
        <Command shouldFilter={false} className="rounded-none bg-transparent p-0 text-foreground">
          <CommandInput
            aria-label={ariaLabel}
            onValueChange={setQuery}
            placeholder={intl.formatMessage({ id: "settings.font.family.searchPlaceholder" })}
          />
          <CommandList className="harnex-thin-scrollbar max-h-[268px] p-1">
            <CommandEmpty className="px-3 py-4 text-foreground-subtlest">
              {intl.formatMessage({ id: "settings.font.family.empty" })}
            </CommandEmpty>
            {showCustomOption ? (
              <CommandItem
                value={`custom:${trimmedQuery}`}
                data-font-option-custom="true"
                data-checked={value === trimmedQuery ? "true" : undefined}
                className="min-w-0 whitespace-nowrap border border-dashed border-border-hover"
                onSelect={() => handleSelect(trimmedQuery)}
              >
                <span className="min-w-0 flex-1 truncate">
                  {intl.formatMessage(
                    { id: "settings.font.family.useCustom" },
                    { font: trimmedQuery },
                  )}
                </span>
              </CommandItem>
            ) : null}
            {filteredPresets.length > 0 ? (
              <CommandGroup heading={intl.formatMessage({ id: curatedGroupKey })}>
                {filteredPresets.map(({ option, label }) => (
                  <CommandItem
                    key={option.value}
                    value={`preset:${option.value}`}
                    data-font-option={option.value}
                    data-checked={value === option.value ? "true" : undefined}
                    className="min-w-0"
                    onSelect={() => handleSelect(option.value)}
                  >
                    <span className="min-w-0 flex-1 truncate">{label}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
            {filteredPresets.length > 0 && filteredLocalOptions.length > 0 ? (
              <CommandSeparator alwaysRender />
            ) : null}
            {filteredLocalOptions.length > 0 ? (
              <CommandGroup heading={intl.formatMessage({ id: "settings.font.family.local" })}>
                {filteredLocalOptions.map((family) => (
                  <CommandItem
                    key={family}
                    value={`local:${family}`}
                    data-font-option={family}
                    data-checked={value === family ? "true" : undefined}
                    className="min-w-0"
                    onSelect={() => handleSelect(family)}
                  >
                    <span className="min-w-0 flex-1 truncate">{family}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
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
