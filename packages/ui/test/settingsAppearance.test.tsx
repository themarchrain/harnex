// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
vi.mock("@/components/ai-elements/code-block.js", () => ({
  CodeBlock: ({ code }: { code: string }) => <pre>{code}</pre>,
}));

import {
  ACCENT_COLOR_SWATCHES,
  CONTENT_FONT_PRESETS,
  FontFamilyPicker,
  UI_FONT_PRESETS,
} from "@/settings/AppearanceSettingsParts.js";
import { AppearanceSectionContent } from "@/settingsCodePreview.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "@/lib/codePreviewSettings.js";
import {
  DEFAULT_APPEARANCE_PREFERENCES,
  withColorOverride,
  withSeparateModePresets,
} from "@/lib/appearancePreferences.js";
import { DEFAULT_CONVERSATION_WIDTH_PREFERENCE } from "@/lib/conversationWidth.js";
import { resetLocalFontCacheForTests } from "@/lib/localFonts.js";

afterEach(() => {
  document.body.innerHTML = "";
  delete (window as Window & { queryLocalFonts?: unknown }).queryLocalFonts;
  resetLocalFontCacheForTests();
});

function renderAppearance(
  overrides: Partial<{
    appearancePreferences: typeof DEFAULT_APPEARANCE_PREFERENCES;
    conversationWidth: typeof DEFAULT_CONVERSATION_WIDTH_PREFERENCE;
  }> = {},
) {
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="zh-CN">
      <AppearanceSectionContent
        codePreviewSettings={DEFAULT_CODE_PREVIEW_SETTINGS}
        setCodePreviewSettings={() => {}}
        theme="zai-dark"
        setTheme={() => {}}
        uiFontSizePx={14}
        setUiFontSizePx={() => {}}
        isMacDesktop
        fontSmoothingEnabled
        setFontSmoothingEnabled={() => {}}
        appearancePreferences={overrides.appearancePreferences ?? DEFAULT_APPEARANCE_PREFERENCES}
        setAppearancePreferences={() => {}}
        conversationWidth={overrides.conversationWidth ?? DEFAULT_CONVERSATION_WIDTH_PREFERENCE}
        setConversationWidth={() => {}}
      />
    </ZCodeIntlProvider>,
  );
}

describe("appearance settings layout", () => {
  it("renders the three sections, all five presets and all searchable setting rows", () => {
    const markup = renderAppearance();
    expect(markup).toContain("界面外观与主题");
    expect(markup).toContain("字体与对话阅读宽度");
    expect(markup).toContain("代码显示与预览");
    for (const presetId of ["harnex", "chatgpt", "vscode-plus", "notion", "absolutely"]) {
      expect(markup).toContain(`data-theme-preset-option="${presetId}"`);
    }
    for (const searchId of [
      "settings.themeMode",
      "settings.separateModePresets",
      "settings.themePreset",
      "settings.accentColor",
      "settings.backgroundColor",
      "settings.foregroundColor",
      "settings.uiFontFamily",
      "settings.uiFontWeight",
      "settings.uiFontSize",
      "settings.contentFontFamily",
      "settings.contentFontSize",
      "settings.fontSmoothing",
      "settings.conversationWidthPct",
      "settings.conversationWidthBounds",
      "settings.lightTheme",
      "settings.darkTheme",
      "settings.showLineNumbers",
      "settings.wrapLongLines",
      "settings.codeFontFamily",
      "settings.fontSize",
    ]) {
      expect(markup).toContain(`data-settings-search-id="${searchId}"`);
    }
  });

  it("disables reset buttons at defaults and enables them when values diverge", () => {
    const parse = (markup: string) => {
      const container = document.createElement("div");
      container.innerHTML = markup;
      return container;
    };
    const defaultValue = parse(renderAppearance());
    expect(
      defaultValue.querySelector<HTMLButtonElement>('[data-testid="conversation-width-reset"]')
        ?.disabled,
    ).toBe(true);
    expect(
      defaultValue.querySelector<HTMLButtonElement>('[data-testid="reset-preset-colors-button"]')
        ?.disabled,
    ).toBe(true);

    const customized = parse(
      renderAppearance({
        appearancePreferences: withColorOverride(
          withSeparateModePresets(DEFAULT_APPEARANCE_PREFERENCES, true),
          "dark",
          "accent",
          "#10a37f",
        ),
        conversationWidth: { widthPct: 70, minWidthPx: 480, maxWidthPx: 1080 },
      }),
    );
    expect(customized.textContent).toContain("浅色界面主题");
    expect(customized.textContent).toContain("深色界面主题");
    expect(customized.textContent).toContain("70%");
    expect(
      customized.querySelector<HTMLButtonElement>('[data-testid="conversation-width-reset"]')
        ?.disabled,
    ).toBe(false);
    expect(
      customized.querySelector<HTMLButtonElement>('[data-testid="reset-preset-colors-button"]')
        ?.disabled,
    ).toBe(false);
    expect(
      customized.querySelector<HTMLInputElement>(
        'input[type="color"][aria-label="强调色（Accent）"]',
      )?.value,
    ).toBe("#10a37f");
  });

  it("exposes curated font groups and applies a picked local font", async () => {
    expect(UI_FONT_PRESETS.map((option) => option.value)).toContain("system");
    expect(CONTENT_FONT_PRESETS.map((option) => option.value)).toContain("same");
    expect(ACCENT_COLOR_SWATCHES.length).toBe(5);

    const queryLocalFonts = vi
      .fn()
      .mockResolvedValue([{ family: "MiSans" }, { family: "HarmonyOS Sans SC" }]);
    (window as Window & { queryLocalFonts?: unknown }).queryLocalFonts = queryLocalFonts;
    const onChange = vi.fn();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <ZCodeIntlProvider initialLocale="zh-CN">
          <FontFamilyPicker kind="ui" value="system" onChange={onChange} ariaLabel="界面字体" />
        </ZCodeIntlProvider>,
      );
      await Promise.resolve();
    });
    const select = container.querySelector<HTMLSelectElement>('select[data-font-picker="ui"]')!;
    expect(select).not.toBeNull();
    expect(Array.from(select.options).map((option) => option.value)).toContain("MiSans");
    await act(async () => {
      select.value = "MiSans";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onChange).toHaveBeenCalledWith("MiSans");
    act(() => root.unmount());
  });

  it("echoes a saved custom font and keeps it unchanged after focus and blur", async () => {
    const onChange = vi.fn();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <ZCodeIntlProvider initialLocale="zh-CN">
          <FontFamilyPicker
            kind="ui"
            value="LXGW WenKai"
            onChange={onChange}
            ariaLabel="界面字体"
          />
        </ZCodeIntlProvider>,
      );
      await Promise.resolve();
    });
    const input = container.querySelector<HTMLInputElement>('input[data-font-picker-custom="ui"]');
    expect(input).not.toBeNull();
    expect(input?.value).toBe("LXGW WenKai");
    await act(async () => {
      input?.focus();
    });
    await act(async () => {
      input?.blur();
    });
    expect(onChange).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalledWith("system");

    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      valueSetter?.call(input, "");
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(onChange).toHaveBeenCalledWith("system");
    act(() => root.unmount());
  });
});
