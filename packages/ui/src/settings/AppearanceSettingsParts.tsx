import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDownIcon, RefreshCw } from "lucide-react";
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
import { loadLocalFontCatalog, type LocalFontCatalog } from "@/lib/localFonts.js";

export type FontFamilyPickerKind = "ui" | "content" | "code";

export const ACCENT_COLOR_SWATCHES = [
  "#0b7fff",
  "#007acc",
  "#10a37f",
  "#cc7d5e",
  "#7c3aed",
] as const;

function getFontKindConfig(kind: FontFamilyPickerKind): {
  defaultValue: string;
  labelKey: string;
  placeholderKey: string;
} {
  if (kind === "code") {
    return {
      defaultValue: DEFAULT_CODE_FONT_FAMILY,
      labelKey: "settings.font.family.systemMono",
      placeholderKey: "settings.font.family.searchMonoPlaceholder",
    };
  }
  if (kind === "content") {
    return {
      defaultValue: SAME_AS_UI_FONT_VALUE,
      labelKey: "settings.font.family.same",
      placeholderKey: "settings.font.family.searchPlaceholder",
    };
  }
  return {
    defaultValue: SYSTEM_FONT_VALUE,
    labelKey: "settings.font.family.system",
    placeholderKey: "settings.font.family.searchPlaceholder",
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
  const { defaultValue, labelKey, placeholderKey } = getFontKindConfig(kind);
  const defaultLabel = intl.formatMessage({ id: labelKey });
  const [catalog, setCatalog] = useState<LocalFontCatalog | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const mountedRef = useRef(true);
  const lastFallbackValueRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshCatalog = useCallback(async () => {
    const nextCatalog = await loadLocalFontCatalog();
    if (mountedRef.current) {
      setCatalog(nextCatalog);
    }
  }, []);

  useEffect(() => {
    void refreshCatalog();
  }, [refreshCatalog]);

  const status = catalog?.status ?? null;
  const families = catalog?.status === "ready" ? catalog.families : [];
  const shouldFallback =
    status === "ready" &&
    families.length > 0 &&
    value !== defaultValue &&
    !families.includes(value);

  useEffect(() => {
    if (!shouldFallback) {
      lastFallbackValueRef.current = null;
      return;
    }
    if (lastFallbackValueRef.current === value) {
      return;
    }
    lastFallbackValueRef.current = value;
    onChange(defaultValue);
  }, [defaultValue, onChange, shouldFallback, value]);

  const displayValue = shouldFallback ? defaultValue : value;
  const currentLabel = displayValue === defaultValue ? defaultLabel : displayValue;
  const trimmedQuery = query.trim();
  const normalizedQuery = trimmedQuery.toLowerCase();

  const defaultMatches =
    matchFontScore(defaultLabel, normalizedQuery) > 0 ||
    matchFontScore(defaultValue, normalizedQuery) > 0;

  const filteredLocalOptions = families
    .filter((family) => family !== defaultValue)
    .map((family) => ({ family, score: matchFontScore(family, normalizedQuery) }))
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score || left.family.localeCompare(right.family))
    .map((entry) => entry.family);

  const showCodeHint = kind === "code" && trimmedQuery.length === 0 && status === "ready";

  const handleSelect = (nextValue: string) => {
    setOpen(false);
    setQuery("");
    if (nextValue !== displayValue) {
      onChange(nextValue);
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    setQuery("");
    if (nextOpen && catalog?.status !== "ready") {
      void refreshCatalog();
    }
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
            placeholder={intl.formatMessage({ id: placeholderKey })}
          />
          {showCodeHint ? (
            <div
              data-font-code-hint="true"
              className="border-b border-border bg-surface px-2.5 py-1.5 text-[11.5px] leading-normal text-foreground-subtlest"
            >
              {intl.formatMessage({ id: "settings.font.family.codeHint" })}
            </div>
          ) : null}
          <CommandList className="harnex-thin-scrollbar max-h-[268px] p-1">
            <CommandEmpty className="px-3 py-4 text-foreground-subtlest">
              {intl.formatMessage({ id: "settings.font.family.empty" })}
            </CommandEmpty>
            {defaultMatches ? (
              <CommandItem
                value={`default:${defaultValue}`}
                data-font-option={defaultValue}
                data-font-default="true"
                data-checked={displayValue === defaultValue ? "true" : undefined}
                className="min-w-0"
                onSelect={() => handleSelect(defaultValue)}
              >
                <span className="min-w-0 flex-1 truncate">{defaultLabel}</span>
              </CommandItem>
            ) : null}
            {status === "ready" && filteredLocalOptions.length > 0 ? (
              <>
                {defaultMatches ? <CommandSeparator alwaysRender /> : null}
                <CommandGroup
                  heading={intl.formatMessage(
                    { id: "settings.font.family.local" },
                    { count: filteredLocalOptions.length },
                  )}
                >
                  {filteredLocalOptions.map((family) => (
                    <CommandItem
                      key={family}
                      value={`local:${family}`}
                      data-font-option={family}
                      data-checked={displayValue === family ? "true" : undefined}
                      className="min-w-0"
                      onSelect={() => handleSelect(family)}
                    >
                      <span className="min-w-0 flex-1 truncate">{family}</span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </>
            ) : null}
            {trimmedQuery.length === 0 && status === "failed" ? (
              <>
                {defaultMatches ? <CommandSeparator alwaysRender /> : null}
                <CommandItem
                  value="retry-local-fonts"
                  data-font-retry="true"
                  className="min-h-[30px] gap-[7px] rounded-md px-2 py-[5px] text-[12.5px] text-foreground-subtle transition-colors hover:text-foreground"
                  onSelect={() => {
                    void refreshCatalog();
                  }}
                >
                  <RefreshCw className="size-[13px] shrink-0 opacity-[0.78]" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate">
                    {intl.formatMessage({ id: "settings.font.family.loadFailed" })}
                  </span>
                </CommandItem>
              </>
            ) : null}
            {trimmedQuery.length === 0 && status === "unsupported" ? (
              <>
                {defaultMatches ? <CommandSeparator alwaysRender /> : null}
                <div
                  data-font-unsupported="true"
                  className="px-2 py-[7px] text-[12px] leading-[1.4] text-foreground-subtlest"
                >
                  {intl.formatMessage({ id: "settings.font.family.unsupported" })}
                </div>
              </>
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
