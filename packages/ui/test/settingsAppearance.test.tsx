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
  FontFamilyPicker,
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

async function flushMicrotasks() {
  for (let index = 0; index < 5; index += 1) {
    await Promise.resolve();
  }
}

async function mountFontPicker({
  kind = "ui",
  value = "system",
  ariaLabel = "界面字体",
}: {
  kind?: "ui" | "content" | "code";
  value?: string;
  ariaLabel?: string;
} = {}) {
  const onChange = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <FontFamilyPicker kind={kind} value={value} onChange={onChange} ariaLabel={ariaLabel} />
      </ZCodeIntlProvider>,
    );
    await flushMicrotasks();
  });
  const trigger = container.querySelector<HTMLButtonElement>(
    `button[data-font-picker="${kind}"]`,
  )!;
  return { onChange, container, root, trigger };
}

async function openFontPicker(trigger: HTMLButtonElement) {
  await act(async () => {
    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flushMicrotasks();
  });
  return document.querySelector<HTMLElement>('[data-slot="popover-content"]')!;
}

async function typeInCommandInput(input: HTMLInputElement, value: string) {
  await act(async () => {
    setInputValue(input, value);
    await flushMicrotasks();
  });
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
    expect(markup).toContain("系统默认");
    expect(markup).toContain("跟随界面字体");
    expect(markup).toContain("系统等宽默认");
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

  it("lists only the default item and installed local fonts without curated groups", async () => {
    expect(ACCENT_COLOR_SWATCHES).toHaveLength(5);
    const queryLocalFonts = vi
      .fn()
      .mockResolvedValue([{ family: "MiSans" }, { family: "HarmonyOS Sans SC" }]);
    (window as Window & { queryLocalFonts?: unknown }).queryLocalFonts = queryLocalFonts;
    const { container, root, trigger, onChange } = await mountFontPicker();
    expect(container.querySelector("select")).toBeNull();
    expect(container.querySelector("input")).toBeNull();
    const popover = await openFontPicker(trigger);
    expect(popover.querySelector('[data-slot="command"]')).not.toBeNull();
    const commandInput = popover.querySelector<HTMLInputElement>('[data-slot="command-input"]')!;
    expect(document.activeElement).toBe(commandInput);
    expect(popover.textContent).toContain("系统默认");
    expect(popover.textContent).toContain("本机已安装字体（2）");
    expect(popover.textContent).not.toContain("精选推荐");
    expect(popover.textContent).not.toContain("使用自定义字体");
    await typeInCommandInput(commandInput, "mi");
    expect(popover.textContent).toContain("MiSans");
    expect(popover.textContent).toContain("本机已安装字体（1）");
    expect(popover.textContent).not.toContain("HarmonyOS Sans SC");
    const localItem = popover.querySelector<HTMLElement>('[data-font-option="MiSans"]');
    expect(localItem).not.toBeNull();
    await act(async () => {
      localItem!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await flushMicrotasks();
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
    const { root, trigger } = await mountFontPicker();
    const popover = await openFontPicker(trigger);
    const commandInput = popover.querySelector<HTMLInputElement>('[data-slot="command-input"]')!;
    await typeInCommandInput(commandInput, "men");
    const options = Array.from(popover.querySelectorAll<HTMLElement>("[data-font-option]")).map(
      (item) => item.getAttribute("data-font-option"),
    );
    expect(options).toEqual(["Menlo", "Adobe Menlo"]);
    expect(popover.textContent).not.toContain("Fira Code");
    act(() => root.unmount());
  });

  it("shows only the empty state for unknown queries and never writes custom fonts", async () => {
    const queryLocalFonts = vi.fn().mockResolvedValue([{ family: "Menlo" }]);
    (window as Window & { queryLocalFonts?: unknown }).queryLocalFonts = queryLocalFonts;
    const { root, trigger, onChange } = await mountFontPicker();
    const popover = await openFontPicker(trigger);
    const commandInput = popover.querySelector<HTMLInputElement>('[data-slot="command-input"]')!;
    await typeInCommandInput(commandInput, "ABCDE");
    expect(popover.querySelector('[data-slot="command-empty"]')?.textContent).toContain(
      "无匹配字体",
    );
    expect(popover.querySelectorAll("[data-font-option]")).toHaveLength(0);
    expect(popover.querySelector("[data-font-option-custom]")).toBeNull();
    expect(popover.textContent).not.toContain("使用自定义字体");
    expect(popover.textContent).not.toContain("精选推荐");
    await act(async () => {
      commandInput.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
      await flushMicrotasks();
    });
    expect(onChange).not.toHaveBeenCalled();
    await act(async () => {
      commandInput.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
      await flushMicrotasks();
    });
    expect(document.querySelector('[data-slot="popover-content"]')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(trigger.textContent).toContain("系统默认");
    act(() => root.unmount());
  });

  it("shows a borderless retry row on load failure and recovers on click", async () => {
    let fail = true;
    const queryLocalFonts = vi.fn(async () => {
      if (fail) {
        throw new Error("permission denied");
      }
      return [{ family: "Menlo" }, { family: "MiSans" }];
    });
    (window as Window & { queryLocalFonts?: unknown }).queryLocalFonts = queryLocalFonts;
    const { root, trigger, onChange } = await mountFontPicker();
    const popover = await openFontPicker(trigger);
    expect(queryLocalFonts).toHaveBeenCalledTimes(2);
    const retry = popover.querySelector<HTMLElement>('[data-font-retry="true"]');
    expect(retry).not.toBeNull();
    expect(retry!.textContent).toContain("未读取到本机字体，点击重试");
    expect(retry!.tagName).not.toBe("BUTTON");
    expect(retry!.querySelector("svg")).not.toBeNull();
    expect(retry!.className).toContain("hover:bg-menu-hover");
    expect(retry!.className).not.toContain("border");
    expect(popover.textContent).not.toContain("本机已安装字体");
    fail = false;
    await act(async () => {
      retry!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await flushMicrotasks();
    });
    expect(queryLocalFonts).toHaveBeenCalledTimes(3);
    expect(popover.textContent).toContain("本机已安装字体（2）");
    expect(popover.textContent).toContain("MiSans");
    expect(onChange).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  it("shows a muted static notice when local font lookup is unsupported", async () => {
    delete (window as Window & { queryLocalFonts?: unknown }).queryLocalFonts;
    const { root, trigger, onChange } = await mountFontPicker();
    const popover = await openFontPicker(trigger);
    expect(popover.textContent).toContain("当前环境不支持读取本机字体，仅可使用默认字体");
    expect(popover.querySelector('[data-font-retry="true"]')).toBeNull();
    const notice = popover.querySelector<HTMLElement>('[data-font-unsupported="true"]');
    expect(notice).not.toBeNull();
    expect(notice!.tagName).toBe("DIV");
    expect(popover.textContent).toContain("系统默认");
    expect(onChange).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  it("shows monospace search guidance for code fonts and hides it once typing", async () => {
    const queryLocalFonts = vi
      .fn()
      .mockResolvedValue([{ family: "Menlo" }, { family: "Cascadia Mono" }, { family: "MiSans" }]);
    (window as Window & { queryLocalFonts?: unknown }).queryLocalFonts = queryLocalFonts;
    const { root, trigger, onChange } = await mountFontPicker({
      kind: "code",
      ariaLabel: "代码字体",
    });
    expect(trigger.textContent).toContain("系统等宽默认");
    const popover = await openFontPicker(trigger);
    const commandInput = popover.querySelector<HTMLInputElement>('[data-slot="command-input"]')!;
    expect(commandInput.placeholder).toBe("搜索等宽字体，如 Mono / Code / Consolas…");
    const hint = popover.querySelector<HTMLElement>('[data-font-code-hint="true"]');
    expect(hint).not.toBeNull();
    expect(hint!.textContent).toContain("建议搜索 Mono / Code / Consolas / Menlo 等等宽字体");
    expect(popover.textContent).toContain("系统等宽默认");
    expect(popover.textContent).toContain("本机已安装字体（3）");
    expect(popover.textContent).not.toContain("精选等宽字体");
    await typeInCommandInput(commandInput, "mono");
    expect(popover.querySelector('[data-font-code-hint="true"]')).toBeNull();
    expect(popover.textContent).toContain("本机已安装字体（1）");
    expect(popover.textContent).toContain("Cascadia Mono");
    expect(popover.textContent).not.toContain("MiSans");
    expect(onChange).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  it("silently falls back to the default item when a saved font is not installed", async () => {
    const queryLocalFonts = vi.fn().mockResolvedValue([{ family: "Menlo" }]);
    (window as Window & { queryLocalFonts?: unknown }).queryLocalFonts = queryLocalFonts;
    const { root, trigger, onChange } = await mountFontPicker({ value: "UninstalledFont" });
    expect(trigger.textContent).toContain("系统默认");
    expect(trigger.textContent).not.toContain("UninstalledFont");
    expect(onChange).toHaveBeenCalledWith("system");
    expect(document.body.textContent).not.toContain("未安装");
    act(() => root.unmount());
  });
});
