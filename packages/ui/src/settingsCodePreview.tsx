import type { Theme } from "@/useTheme.js";
import { useState } from "react";
import { useResolvedTheme } from "@/useTheme.js";
import { Button } from "@/components/ui/button.js";
import { Card, CardContent } from "@/components/ui/card.js";
import { Input } from "@/components/ui/input.js";
import { Switch } from "@/components/ui/switch.js";
import { cn } from "@/components/lib/utils.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import {
  getThemeOptionLabel,
  SettingsRow,
  ThemePreviewCard,
  ThemeSelect,
} from "@/settings/SettingsPageParts.js";
import {
  ACCENT_COLOR_SWATCHES,
  AccentSwatch,
  ColorInputChip,
  FontFamilyPicker,
  ThemePresetGrid,
} from "@/settings/AppearanceSettingsParts.js";
import { getCodePreviewTheme } from "@/lib/codePreviewPreferences.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { CodePreviewSettings } from "@/store/index.js";
import { THEME_MODES } from "@/settings/settingsPageConfig.js";
import { MAX_UI_FONT_SIZE_PX, MIN_UI_FONT_SIZE_PX } from "@/lib/uiFontSize.js";
import {
  DEFAULT_APPEARANCE_PREFERENCES,
  UI_FONT_WEIGHTS,
  resolveEffectiveAppearanceColors,
  withColorOverride,
  withContentFontFamily,
  withContentFontSizePx,
  withModeThemePreset,
  withResetModeColorOverrides,
  withSeparateModePresets,
  withThemePreset,
  withUiFontFamily,
  withUiFontWeight,
  type AppearancePreferences,
  type ThemePresetId,
  type UiFontWeight,
} from "@/lib/appearancePreferences.js";
import {
  DEFAULT_CONVERSATION_WIDTH_PREFERENCE,
  MAX_CONVERSATION_MAX_WIDTH_PX,
  MAX_CONVERSATION_MIN_WIDTH_PX,
  MAX_CONVERSATION_WIDTH_PCT,
  MIN_CONVERSATION_MAX_WIDTH_PX,
  MIN_CONVERSATION_MIN_WIDTH_PX,
  MIN_CONVERSATION_WIDTH_PCT,
  isDefaultConversationWidthPreference,
  type ConversationWidthPreference,
} from "@/lib/conversationWidth.js";

function NumberInput({
  value,
  min,
  max,
  ariaLabel,
  onChange,
  className,
}: {
  value: number;
  min: number;
  max: number;
  ariaLabel: string;
  onChange: (value: number) => void;
  className?: string;
}) {
  const [draft, setDraft] = useState(String(value));

  const commit = () => {
    const parsed = draft.trim() === "" ? Number.NaN : Number(draft);
    const nextValue = Number.isFinite(parsed)
      ? Math.min(max, Math.max(min, Math.round(parsed)))
      : value;
    setDraft(String(nextValue));
    if (nextValue !== value) {
      onChange(nextValue);
    }
  };

  return (
    <div className={cn("relative w-24 shrink-0", className)}>
      <Input
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={1}
        value={draft}
        aria-label={ariaLabel}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            event.preventDefault();
            setDraft(String(value));
          }
        }}
        className="pr-8 text-right tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center text-ui-lg text-foreground-subtle">
        px
      </span>
    </div>
  );
}

function ModePill({ children }: { children: string }) {
  return (
    <span className="inline-flex shrink-0 items-center rounded-md bg-surface px-1.5 py-0.5 text-ui-xs font-medium text-foreground-subtle">
      {children}
    </span>
  );
}

export function AppearanceSectionContent({
  codePreviewSettings,
  setCodePreviewSettings,
  theme,
  setTheme,
  uiFontSizePx,
  setUiFontSizePx,
  isMacDesktop,
  fontSmoothingEnabled,
  setFontSmoothingEnabled,
  appearancePreferences,
  setAppearancePreferences,
  conversationWidth,
  setConversationWidth,
}: {
  codePreviewSettings: CodePreviewSettings;
  setCodePreviewSettings: (settings: Partial<CodePreviewSettings>) => void;
  theme: Theme;
  setTheme: (theme: Theme) => void;
  isMacDesktop: boolean;
  fontSmoothingEnabled: boolean;
  setFontSmoothingEnabled: (enabled: boolean) => void;
  uiFontSizePx: number;
  setUiFontSizePx: (fontSizePx: number) => void;
  appearancePreferences?: AppearancePreferences;
  setAppearancePreferences?: (
    next: AppearancePreferences | ((current: AppearancePreferences) => AppearancePreferences),
  ) => void;
  conversationWidth?: ConversationWidthPreference;
  setConversationWidth?: (preference: ConversationWidthPreference) => void;
}) {
  const { intl } = useZCodeIntl();
  const activePreviewMode = useResolvedTheme(theme);
  const preferences = appearancePreferences ?? DEFAULT_APPEARANCE_PREFERENCES;
  const widthPreference = conversationWidth ?? DEFAULT_CONVERSATION_WIDTH_PREFERENCE;
  const effectiveColors = resolveEffectiveAppearanceColors(preferences, activePreviewMode);
  const widthIsDefault = isDefaultConversationWidthPreference(widthPreference);
  const currentModePillLabel = intl.formatMessage({
    id:
      activePreviewMode === "dark"
        ? "settings.modePill.currentDark"
        : "settings.modePill.currentLight",
  });
  const contentFontSizeValue = preferences.contentFontSizePx ?? uiFontSizePx;

  const updateAppearance = (updater: (current: AppearancePreferences) => AppearancePreferences) => {
    setAppearancePreferences?.(updater(preferences));
  };
  const updateWidth = (patch: Partial<ConversationWidthPreference>) => {
    setConversationWidth?.({ ...widthPreference, ...patch });
  };

  return (
    <>
      <div className="min-w-0 space-y-3">
        <div>
          <h3 className="text-ui-lg font-semibold text-foreground">
            {intl.formatMessage({ id: "settings.appearance.themeTitle" })}
          </h3>
          <p className="mt-1 text-ui-base leading-6 text-foreground-subtle">
            {intl.formatMessage({ id: "settings.appearance.themeDescription" })}
          </p>
        </div>
        <Card className="border border-border bg-card py-0 shadow-none">
          <CardContent className="space-y-0 px-0">
            <SettingsRow
              searchId="settings.themeMode"
              label={intl.formatMessage({ id: "settings.appearance.colorMode" })}
              description={intl.formatMessage({
                id: "settings.appearance.colorModeDescription",
              })}
              control={
                <Select value={theme} onValueChange={(value) => setTheme(value as Theme)}>
                  <SelectTrigger size="lg" className="w-[260px] min-w-0 justify-between">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {THEME_MODES.map(({ mode, icon: Icon }) => (
                      <SelectItem key={mode} value={mode}>
                        <div className="flex items-center gap-2">
                          <Icon className="size-4" />
                          {intl.formatMessage({
                            id: `settings.themeMode.${mode}`,
                          })}
                        </div>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              }
            />
            <SettingsRow
              searchId="settings.separateModePresets"
              label={intl.formatMessage({ id: "settings.separateModePresets" })}
              description={intl.formatMessage({
                id: "settings.separateModePresetsDescription",
              })}
              control={
                <Switch
                  data-testid="separate-mode-presets-switch"
                  aria-label={intl.formatMessage({ id: "settings.separateModePresets" })}
                  checked={preferences.separateModePresets}
                  onCheckedChange={(checked) =>
                    updateAppearance((current) => withSeparateModePresets(current, checked))
                  }
                />
              }
            />
            <SettingsRow
              searchId="settings.themePreset"
              label={intl.formatMessage({ id: "settings.themePreset" })}
              description={intl.formatMessage({ id: "settings.themePresetDescription" })}
              stacked
              control={
                preferences.separateModePresets ? (
                  <div className="space-y-4">
                    <div>
                      <div className="flex flex-wrap items-center gap-2 text-ui-base text-foreground-subtle">
                        <span className="font-medium text-foreground">
                          {intl.formatMessage({ id: "settings.lightThemePreset" })}
                        </span>
                        <ModePill>{intl.formatMessage({ id: "settings.modePill.light" })}</ModePill>
                      </div>
                      <div className="mt-2">
                        <ThemePresetGrid
                          mode="light"
                          value={preferences.lightPreset}
                          onSelect={(preset: ThemePresetId) =>
                            updateAppearance((current) =>
                              withModeThemePreset(current, "light", preset),
                            )
                          }
                          ariaLabel={intl.formatMessage({ id: "settings.lightThemePreset" })}
                        />
                      </div>
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2 text-ui-base text-foreground-subtle">
                        <span className="font-medium text-foreground">
                          {intl.formatMessage({ id: "settings.darkThemePreset" })}
                        </span>
                        <ModePill>{intl.formatMessage({ id: "settings.modePill.dark" })}</ModePill>
                      </div>
                      <div className="mt-2">
                        <ThemePresetGrid
                          mode="dark"
                          value={preferences.darkPreset}
                          onSelect={(preset: ThemePresetId) =>
                            updateAppearance((current) =>
                              withModeThemePreset(current, "dark", preset),
                            )
                          }
                          ariaLabel={intl.formatMessage({ id: "settings.darkThemePreset" })}
                        />
                      </div>
                    </div>
                  </div>
                ) : (
                  <ThemePresetGrid
                    mode={activePreviewMode}
                    value={preferences.preset}
                    onSelect={(preset: ThemePresetId) =>
                      updateAppearance((current) => withThemePreset(current, preset))
                    }
                    ariaLabel={intl.formatMessage({ id: "settings.themePreset" })}
                  />
                )
              }
            />
            <SettingsRow
              searchId="settings.accentColor"
              controlLayout="wide"
              label={
                <span className="flex flex-wrap items-center gap-2">
                  <span>{intl.formatMessage({ id: "settings.accentColor" })}</span>
                  <ModePill>{currentModePillLabel}</ModePill>
                </span>
              }
              description={intl.formatMessage({ id: "settings.accentColorDescription" })}
              control={
                <div className="flex w-full min-w-0 flex-wrap items-center justify-end gap-2">
                  <div className="flex items-center gap-1.5">
                    {ACCENT_COLOR_SWATCHES.map((swatch) => (
                      <AccentSwatch
                        key={swatch}
                        color={swatch}
                        active={effectiveColors.accent.toLowerCase() === swatch}
                        ariaLabel={`${intl.formatMessage({ id: "settings.accentColor" })} ${swatch}`}
                        onSelect={(color) =>
                          updateAppearance((current) =>
                            withColorOverride(current, activePreviewMode, "accent", color),
                          )
                        }
                      />
                    ))}
                  </div>
                  <ColorInputChip
                    value={effectiveColors.accent}
                    ariaLabel={intl.formatMessage({ id: "settings.accentColor" })}
                    onChange={(color) =>
                      updateAppearance((current) =>
                        withColorOverride(current, activePreviewMode, "accent", color),
                      )
                    }
                  />
                </div>
              }
            />
            <SettingsRow
              searchId="settings.backgroundColor"
              label={
                <span className="flex flex-wrap items-center gap-2">
                  <span>{intl.formatMessage({ id: "settings.backgroundColor" })}</span>
                  <ModePill>{currentModePillLabel}</ModePill>
                </span>
              }
              description={intl.formatMessage({ id: "settings.backgroundColorDescription" })}
              control={
                <ColorInputChip
                  value={effectiveColors.background}
                  ariaLabel={intl.formatMessage({ id: "settings.backgroundColor" })}
                  onChange={(color) =>
                    updateAppearance((current) =>
                      withColorOverride(current, activePreviewMode, "background", color),
                    )
                  }
                />
              }
            />
            <SettingsRow
              searchId="settings.foregroundColor"
              controlLayout="wide"
              label={
                <span className="flex flex-wrap items-center gap-2">
                  <span>{intl.formatMessage({ id: "settings.foregroundColor" })}</span>
                  <ModePill>{currentModePillLabel}</ModePill>
                </span>
              }
              description={intl.formatMessage({ id: "settings.foregroundColorDescription" })}
              control={
                <div className="flex w-full min-w-0 flex-wrap items-center justify-end gap-2">
                  <ColorInputChip
                    value={effectiveColors.foreground}
                    ariaLabel={intl.formatMessage({ id: "settings.foregroundColor" })}
                    onChange={(color) =>
                      updateAppearance((current) =>
                        withColorOverride(current, activePreviewMode, "foreground", color),
                      )
                    }
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="lg"
                    disabled={!effectiveColors.hasOverrides}
                    data-testid="reset-preset-colors-button"
                    onClick={() =>
                      updateAppearance((current) =>
                        withResetModeColorOverrides(current, activePreviewMode),
                      )
                    }
                  >
                    {intl.formatMessage({ id: "settings.resetPresetColors" })}
                  </Button>
                </div>
              }
            />
          </CardContent>
        </Card>
      </div>

      <div className="min-w-0 space-y-3">
        <div>
          <h3 className="text-ui-lg font-semibold text-foreground">
            {intl.formatMessage({ id: "settings.appearance.fontsTitle" })}
          </h3>
          <p className="mt-1 text-ui-base leading-6 text-foreground-subtle">
            {intl.formatMessage({ id: "settings.appearance.fontsDescription" })}
          </p>
        </div>
        <Card className="border border-border bg-card py-0 shadow-none">
          <CardContent className="space-y-0 px-0">
            <SettingsRow
              searchId="settings.uiFontFamily"
              controlLayout="wide"
              label={intl.formatMessage({ id: "settings.uiFontFamily" })}
              description={intl.formatMessage({ id: "settings.uiFontFamilyDescription" })}
              control={
                <FontFamilyPicker
                  kind="ui"
                  value={preferences.uiFontFamily}
                  onChange={(fontFamily) =>
                    updateAppearance((current) => withUiFontFamily(current, fontFamily))
                  }
                  ariaLabel={intl.formatMessage({ id: "settings.uiFontFamily" })}
                />
              }
            />
            <SettingsRow
              searchId="settings.uiFontWeight"
              label={intl.formatMessage({ id: "settings.uiFontWeight" })}
              description={intl.formatMessage({ id: "settings.uiFontWeightDescription" })}
              control={
                <Select
                  value={String(preferences.uiFontWeight)}
                  onValueChange={(value) =>
                    updateAppearance((current) =>
                      withUiFontWeight(current, Number(value) as UiFontWeight),
                    )
                  }
                >
                  <SelectTrigger size="lg" className="w-[200px] min-w-0 justify-between">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {UI_FONT_WEIGHTS.map((weight) => (
                      <SelectItem key={weight} value={String(weight)}>
                        {intl.formatMessage({ id: `settings.uiFontWeight.${weight}` })}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              }
            />
            <SettingsRow
              searchId="settings.uiFontSize"
              label={intl.formatMessage({ id: "settings.uiFontSize" })}
              description={intl.formatMessage({
                id: "settings.uiFontSizeDescription",
              })}
              control={
                <NumberInput
                  key={uiFontSizePx}
                  min={MIN_UI_FONT_SIZE_PX}
                  max={MAX_UI_FONT_SIZE_PX}
                  value={uiFontSizePx}
                  onChange={setUiFontSizePx}
                  ariaLabel={intl.formatMessage({ id: "settings.uiFontSize" })}
                />
              }
            />
            <SettingsRow
              searchId="settings.contentFontFamily"
              controlLayout="wide"
              label={intl.formatMessage({ id: "settings.contentFontFamily" })}
              description={intl.formatMessage({ id: "settings.contentFontFamilyDescription" })}
              control={
                <FontFamilyPicker
                  kind="content"
                  value={preferences.contentFontFamily}
                  onChange={(fontFamily) =>
                    updateAppearance((current) => withContentFontFamily(current, fontFamily))
                  }
                  ariaLabel={intl.formatMessage({ id: "settings.contentFontFamily" })}
                />
              }
            />
            <SettingsRow
              searchId="settings.contentFontSize"
              label={intl.formatMessage({ id: "settings.contentFontSize" })}
              description={intl.formatMessage({ id: "settings.contentFontSizeDescription" })}
              control={
                <NumberInput
                  key={`${preferences.contentFontSizePx ?? "same"}-${uiFontSizePx}`}
                  min={12}
                  max={20}
                  value={contentFontSizeValue}
                  onChange={(fontSizePx) =>
                    updateAppearance((current) => withContentFontSizePx(current, fontSizePx))
                  }
                  ariaLabel={intl.formatMessage({ id: "settings.contentFontSize" })}
                />
              }
            />
            {isMacDesktop ? (
              <SettingsRow
                searchId="settings.fontSmoothing"
                label={intl.formatMessage({ id: "settings.fontSmoothing" })}
                description={intl.formatMessage({ id: "settings.fontSmoothingDescription" })}
                control={
                  <Switch
                    data-testid="font-smoothing-switch"
                    aria-label={intl.formatMessage({ id: "settings.fontSmoothing" })}
                    checked={fontSmoothingEnabled}
                    onCheckedChange={setFontSmoothingEnabled}
                  />
                }
              />
            ) : null}
            <SettingsRow
              searchId="settings.conversationWidthPct"
              controlLayout="wide"
              label={intl.formatMessage({ id: "settings.conversationWidthPct" })}
              description={intl.formatMessage({ id: "settings.conversationWidthPctDescription" })}
              control={
                <div className="flex w-full min-w-0 items-center justify-end gap-2">
                  <input
                    type="range"
                    min={MIN_CONVERSATION_WIDTH_PCT}
                    max={MAX_CONVERSATION_WIDTH_PCT}
                    step={1}
                    value={widthPreference.widthPct}
                    aria-label={intl.formatMessage({ id: "settings.conversationWidthPct" })}
                    data-testid="conversation-width-pct-range"
                    onChange={(event) =>
                      updateWidth({ widthPct: Number(event.currentTarget.value) })
                    }
                    className="harnex-accent-range h-1.5 min-w-0 flex-1 cursor-pointer appearance-none rounded-full bg-secondary"
                  />
                  <span className="w-10 shrink-0 text-right text-ui-base font-medium tabular-nums text-foreground">
                    {widthPreference.widthPct}%
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="lg"
                    disabled={widthIsDefault}
                    data-testid="conversation-width-reset"
                    onClick={() =>
                      setConversationWidth?.({ ...DEFAULT_CONVERSATION_WIDTH_PREFERENCE })
                    }
                  >
                    {intl.formatMessage({ id: "settings.conversationWidthReset" })}
                  </Button>
                </div>
              }
            />
            <SettingsRow
              searchId="settings.conversationWidthBounds"
              controlLayout="wide"
              label={intl.formatMessage({ id: "settings.conversationWidthBounds" })}
              description={intl.formatMessage({
                id: "settings.conversationWidthBoundsDescription",
              })}
              control={
                <div className="flex w-full min-w-0 flex-wrap items-center justify-end gap-2">
                  <span className="text-ui-sm text-foreground-subtle">
                    {intl.formatMessage({ id: "settings.conversationWidthMin" })}
                  </span>
                  <NumberInput
                    key={`width-min-${widthPreference.minWidthPx}-${widthPreference.maxWidthPx}`}
                    min={MIN_CONVERSATION_MIN_WIDTH_PX}
                    max={MAX_CONVERSATION_MIN_WIDTH_PX}
                    value={widthPreference.minWidthPx}
                    onChange={(minWidthPx) => updateWidth({ minWidthPx })}
                    ariaLabel={intl.formatMessage({ id: "settings.conversationWidthMinAria" })}
                    className="w-20"
                  />
                  <span className="text-ui-sm text-foreground-subtle">
                    {intl.formatMessage({ id: "settings.conversationWidthMax" })}
                  </span>
                  <NumberInput
                    key={`width-max-${widthPreference.minWidthPx}-${widthPreference.maxWidthPx}`}
                    min={MIN_CONVERSATION_MAX_WIDTH_PX}
                    max={MAX_CONVERSATION_MAX_WIDTH_PX}
                    value={widthPreference.maxWidthPx}
                    onChange={(maxWidthPx) => updateWidth({ maxWidthPx })}
                    ariaLabel={intl.formatMessage({ id: "settings.conversationWidthMaxAria" })}
                    className="w-20"
                  />
                </div>
              }
            />
          </CardContent>
        </Card>
      </div>

      <div className="min-w-0 space-y-6">
        <div className="min-w-0 space-y-3">
          <div>
            <h3 className="text-ui-lg font-semibold text-foreground">
              {intl.formatMessage({ id: "settings.appearance.codeTitle" })}
            </h3>
            <p className="mt-1 text-ui-base leading-6 text-foreground-subtle">
              {intl.formatMessage({
                id: "settings.appearance.codeDescription",
              })}
            </p>
          </div>
          <Card className="border border-border bg-card py-0 shadow-none [&_[data-slot=select-trigger]]:w-full">
            <CardContent className="space-y-0 px-0">
              <SettingsRow
                searchId="settings.lightTheme"
                label={intl.formatMessage({ id: "settings.lightTheme" })}
                description={intl.formatMessage({
                  id: "settings.lightThemeDescription",
                })}
                control={
                  <ThemeSelect
                    value={codePreviewSettings.lightTheme}
                    onValueChange={(value) => setCodePreviewSettings({ lightTheme: value })}
                  />
                }
              />
              <SettingsRow
                searchId="settings.darkTheme"
                label={intl.formatMessage({ id: "settings.darkTheme" })}
                description={intl.formatMessage({
                  id: "settings.darkThemeDescription",
                })}
                control={
                  <ThemeSelect
                    value={codePreviewSettings.darkTheme}
                    onValueChange={(value) => setCodePreviewSettings({ darkTheme: value })}
                  />
                }
              />
              <SettingsRow
                searchId="settings.showLineNumbers"
                label={intl.formatMessage({ id: "settings.showLineNumbers" })}
                description={intl.formatMessage({
                  id: "settings.showLineNumbersDescription",
                })}
                control={
                  <Switch
                    checked={codePreviewSettings.showLineNumbers}
                    onCheckedChange={(checked) =>
                      setCodePreviewSettings({ showLineNumbers: checked })
                    }
                  />
                }
              />
              <SettingsRow
                searchId="settings.wrapLongLines"
                label={intl.formatMessage({ id: "settings.wrapLongLines" })}
                description={intl.formatMessage({
                  id: "settings.wrapLongLinesDescription",
                })}
                control={
                  <Switch
                    checked={codePreviewSettings.wrapLongLines}
                    onCheckedChange={(checked) =>
                      setCodePreviewSettings({ wrapLongLines: checked })
                    }
                  />
                }
              />
              <SettingsRow
                searchId="settings.codeFontFamily"
                controlLayout="wide"
                label={intl.formatMessage({ id: "settings.codeFontFamily" })}
                description={intl.formatMessage({ id: "settings.codeFontFamilyDescription" })}
                control={
                  <FontFamilyPicker
                    kind="code"
                    value={codePreviewSettings.fontFamily ?? "system"}
                    onChange={(fontFamily) => setCodePreviewSettings({ fontFamily })}
                    ariaLabel={intl.formatMessage({ id: "settings.codeFontFamily" })}
                  />
                }
              />
              <SettingsRow
                searchId="settings.fontSize"
                label={intl.formatMessage({ id: "settings.fontSize" })}
                description={intl.formatMessage({
                  id: "settings.fontSizeDescription",
                })}
                control={
                  <NumberInput
                    key={codePreviewSettings.fontSizePx}
                    min={12}
                    max={20}
                    value={codePreviewSettings.fontSizePx}
                    onChange={(fontSizePx) => setCodePreviewSettings({ fontSizePx })}
                    ariaLabel={intl.formatMessage({ id: "settings.fontSize" })}
                  />
                }
              />
            </CardContent>
          </Card>
        </div>

        <div className="min-w-0 space-y-4">
          <div>
            <h3 className="text-ui-base font-semibold text-foreground">
              {intl.formatMessage({ id: "settings.previewSectionTitle" })}
            </h3>
            <p className="mt-1 text-ui-base leading-6 text-foreground-subtle">
              {intl.formatMessage({ id: "settings.previewDescription" })}
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <ThemePreviewCard
              mode="light"
              title={intl.formatMessage({ id: "settings.previewLight" })}
              themeName={getThemeOptionLabel(codePreviewSettings.lightTheme)}
              theme={getCodePreviewTheme("light", codePreviewSettings)}
              isActive={activePreviewMode === "light"}
              showLineNumbers={codePreviewSettings.showLineNumbers}
              wrapLongLines={codePreviewSettings.wrapLongLines}
              fontSizePx={codePreviewSettings.fontSizePx}
            />
            <ThemePreviewCard
              mode="dark"
              title={intl.formatMessage({ id: "settings.previewDark" })}
              themeName={getThemeOptionLabel(codePreviewSettings.darkTheme)}
              theme={getCodePreviewTheme("dark", codePreviewSettings)}
              isActive={activePreviewMode === "dark"}
              showLineNumbers={codePreviewSettings.showLineNumbers}
              wrapLongLines={codePreviewSettings.wrapLongLines}
              fontSizePx={codePreviewSettings.fontSizePx}
            />
          </div>
        </div>
      </div>
    </>
  );
}
