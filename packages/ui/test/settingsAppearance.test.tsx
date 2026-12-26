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

if (!("ResizeObserver" in globalThis)) {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (globalThis as unknown as { ResizeObserver: typeof ResizeObserverStub }).ResizeObserver =
    ResizeObserverStub;
}
if (!HTMLElement.prototype.scrollIntoView) {
  HTMLElement.prototype.scrollIntoView = () => {};
}

afterEach(() => {
  document.body.innerHTML = "";
  delete (window as Window & { queryLocalFonts?: unknown }).queryLocalFonts;
  resetLocalFontCacheForTests();
});

function setInputValue(input: HTMLInputElement, value: string) {
  const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  valueSetter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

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
    expect(markup).not.toMatch(/<select[^>]*data-font-picker/);
    expect(markup).not.toContain("data-font-picker-custom");
    expect(markup.match(/<button[^>]*data-font-picker="/g)).toHaveLength(3);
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
    const trigger = container.querySelector<HTMLButtonElement>('button[data-font-picker="ui"]');
    expect(trigger).not.toBeNull();
    expect(container.querySelector("select")).toBeNull();
    expect(container.querySelector("input")).toBeNull();
    await act(async () => {
      trigger!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    const popover = document.querySelector<HTMLElement>('[data-slot="popover-content"]');
    expect(popover).not.toBeNull();
    expect(popover!.querySelector('[data-slot="command"]')).not.toBeNull();
    const commandInput = popover!.querySelector<HTMLInputElement>('[data-slot="command-input"]');
    expect(commandInput).not.toBeNull();
    expect(document.activeElement).toBe(commandInput);
    expect(popover!.textContent).toContain("精选推荐");
    expect(popover!.textContent).toContain("本机已安装字体");
    await act(async () => {
      setInputValue(commandInput!, "Mi");
      await Promise.resolve();
    });
    expect(popover!.textContent).toContain("MiSans");
    expect(popover!.textContent).not.toContain("HarmonyOS Sans SC");
    const localItem = popover!.querySelector<HTMLElement>('[data-font-option="MiSans"]');
    expect(localItem).not.toBeNull();
    await act(async () => {
      localItem!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    expect(onChange).toHaveBeenCalledWith("MiSans");
    expect(document.querySelector('[data-slot="popover-content"]')).toBeNull();
    act(() => root.unmount());
  });

  it("orders prefix matches before contains matches while filtering", async () => {
    const queryLocalFonts = vi
      .fn()
      .mockResolvedValue([{ family: "Adobe Menlo" }, { family: "Menlo" }, { family: "Fira Code" }]);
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
    const trigger = container.querySelector<HTMLButtonElement>('button[data-font-picker="ui"]');
    await act(async () => {
      trigger!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    const popover = document.querySelector<HTMLElement>('[data-slot="popover-content"]')!;
    const commandInput = popover.querySelector<HTMLInputElement>('[data-slot="command-input"]')!;
    await act(async () => {
      setInputValue(commandInput, "men");
      await Promise.resolve();
    });
    const options = Array.from(popover.querySelectorAll<HTMLElement>("[data-font-option]")).map(
      (item) => item.getAttribute("data-font-option"),
    );
    expect(options).toEqual(["Menlo", "Adobe Menlo"]);
    expect(popover.textContent).not.toContain("Fira Code");
    act(() => root.unmount());
  });

  it("applies an unenumerated custom font inline without an extra external input", async () => {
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
    const trigger = container.querySelector<HTMLButtonElement>('button[data-font-picker="ui"]');
    await act(async () => {
      trigger!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    const popover = document.querySelector<HTMLElement>('[data-slot="popover-content"]')!;
    const commandInput = popover.querySelector<HTMLInputElement>('[data-slot="command-input"]')!;
    await act(async () => {
      setInputValue(commandInput, "LXGW WenKai");
      await Promise.resolve();
    });
    const customItem = popover.querySelector<HTMLElement>('[data-font-option-custom="true"]');
    expect(customItem).not.toBeNull();
    expect(customItem!.textContent).toContain("使用自定义字体 “LXGW WenKai”");
    expect(container.querySelector("input")).toBeNull();
    expect(document.querySelector("[data-font-picker-custom]")).toBeNull();
    expect(popover.querySelectorAll("input")).toHaveLength(1);
    await act(async () => {
      customItem!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    expect(onChange).toHaveBeenCalledWith("LXGW WenKai");
    expect(document.querySelector('[data-slot="popover-content"]')).toBeNull();
    act(() => root.unmount());
  });

  it("applies an unenumerated custom font with Enter inside the command input", async () => {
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
    const trigger = container.querySelector<HTMLButtonElement>('button[data-font-picker="ui"]');
    await act(async () => {
      trigger!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    const popover = document.querySelector<HTMLElement>('[data-slot="popover-content"]')!;
    const commandInput = popover.querySelector<HTMLInputElement>('[data-slot="command-input"]')!;
    await act(async () => {
      setInputValue(commandInput, "LXGW WenKai");
      await Promise.resolve();
    });
    expect(
      popover.querySelector<HTMLElement>('[data-font-option-custom="true"]')?.getAttribute(
        "aria-selected",
      ),
    ).toBe("true");
    await act(async () => {
      commandInput.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
      await Promise.resolve();
    });
    expect(onChange).toHaveBeenCalledWith("LXGW WenKai");
    expect(document.querySelector('[data-slot="popover-content"]')).toBeNull();
    act(() => root.unmount());
  });

  it("keeps a saved custom font unchanged when Escape closes the popover", async () => {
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
    const trigger = container.querySelector<HTMLButtonElement>('button[data-font-picker="ui"]')!;
    expect(trigger.textContent).toContain("LXGW WenKai");
    expect(container.querySelector("input")).toBeNull();
    await act(async () => {
      trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    const popover = document.querySelector<HTMLElement>('[data-slot="popover-content"]')!;
    const commandInput = popover.querySelector<HTMLInputElement>('[data-slot="command-input"]')!;
    await act(async () => {
      setInputValue(commandInput, "Menlo");
      await Promise.resolve();
    });
    await act(async () => {
      commandInput.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
      await Promise.resolve();
    });
    expect(document.querySelector('[data-slot="popover-content"]')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(trigger.textContent).toContain("LXGW WenKai");
    act(() => root.unmount());
  });
});
