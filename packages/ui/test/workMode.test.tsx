// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { IBroadcastService, IPluginManagementService } from "@zcode/services";
import {
  DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS,
  DEFAULT_WORK_MODE_ID,
  listWorkModes,
  normalizeWorkModeId,
  resolveBuiltinPluginEnabled,
  resolveDefaultBuiltinPluginEnabledForMode,
  resolvePluginEnabled,
  type ZCodePluginInfo,
} from "@zcode/shared";
import zhCN from "@/i18n/locales/zh-CN.js";
import enUS from "@/i18n/locales/en-US.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { usePluginListWorkModeSync } from "@/lib/workModeSwitch.js";
import { PluginWorkModeSelect } from "@/settings/PluginsSection.js";
import { GeneralSectionContent } from "@/settingsPageHelpers.js";
import { createPluginManagementStore } from "@/store/pluginManagementStore.js";
import { hasWorkModeBuiltinOverrides } from "@/store/pluginManagementStoreEnabled.js";
import { StoreContext, useZCodeStore } from "@/store/StoreProvider.js";
import { createZCodeStore } from "@/store/index.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const OFFICIAL = "zcode-plugins-official";
const BUILTIN_DOC_IDS = [
  "documents",
  "pdf",
  "presentations",
  "spreadsheets",
  "zcode-site",
  "image-search",
].map((name) => `${name}@${OFFICIAL}`);
const OTHER_DEFAULT_ON_IDS = ["browser-use", "plugin-creator", "skill-creator", "zcode-guide"].map(
  (name) => `${name}@${OFFICIAL}`,
);
const THIRD_PARTY_ID = "team-tools@custom-market";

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

function makePlugin(
  id: string,
  enabled: boolean,
  source: ZCodePluginInfo["source"] = "official",
): ZCodePluginInfo {
  const [name, marketplace = OFFICIAL] = id.split("@");
  return {
    id,
    name,
    enabled,
    source,
    marketplace,
    skillCount: 0,
    skillRootCount: 0,
    commandRootCount: 0,
    mcpServerNames: [],
    rootPath: `/tmp/plugins/${name}`,
  };
}

function baseListResult(input: {
  workMode?: string;
  modeEnabledPlugins?: Record<string, Record<string, boolean>>;
  enabledPlugins?: Record<string, boolean>;
} = {}) {
  const workMode = normalizeWorkModeId(input.workMode ?? DEFAULT_WORK_MODE_ID);
  const modeEnabledPlugins = input.modeEnabledPlugins ?? {};
  const enabledPlugins = input.enabledPlugins ?? {};
  const resolvedIds = [...BUILTIN_DOC_IDS, ...OTHER_DEFAULT_ON_IDS, "design@zcode-plugins-official"];
  const plugins = resolvedIds.map((id) => {
    const enabled = resolveBuiltinPluginEnabled({
      pluginId: id,
      workMode,
      enabledPlugins,
      modeEnabledPlugins,
      defaultEnabledPlugins: DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS,
    });
    return makePlugin(id, enabled);
  });
  plugins.push(makePlugin(THIRD_PARTY_ID, enabledPlugins[THIRD_PARTY_ID] ?? true, "cache"));
  return {
    plugins,
    diagnostics: [],
    workMode,
    modeEnabledPlugins,
    enabledPlugins,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function createStore(
  overrides: Partial<{
    workMode: string;
    modeEnabledPlugins: Record<string, Record<string, boolean>>;
    enabledPlugins: Record<string, boolean>;
  }> = {},
) {
  const listResult = baseListResult(overrides);
  const service = {
    listPlugins: vi.fn(async () => listResult),
    getPluginsOverview: vi.fn(async () => ({
      marketplaces: [],
      availablePlugins: [],
      installedPlugins: [],
      restorableBuiltins: [],
      diagnostics: [],
    })),
    setWorkMode: vi.fn(),
    resetWorkModeBuiltinPlugins: vi.fn(),
    setPluginEnabled: vi.fn(),
  };
  const store = createPluginManagementStore(service as unknown as IPluginManagementService);
  await store.getState().initialize({
    workspacePath: "/workspace/project",
    configScope: "user",
    pluginService: service as unknown as IPluginManagementService,
  });
  return { store, service, listResult };
}

describe("work mode registry and effective plugin state", () => {
  it("keeps coding mode defaults off for six built-in plugins and office mode defaults on", () => {
    for (const id of BUILTIN_DOC_IDS) {
      expect(resolveDefaultBuiltinPluginEnabledForMode("coding", id)).toBe(false);
      expect(resolveDefaultBuiltinPluginEnabledForMode("office", id)).toBe(true);
    }
    for (const id of OTHER_DEFAULT_ON_IDS) {
      expect(resolveDefaultBuiltinPluginEnabledForMode("coding", id)).toBe(true);
      expect(resolveDefaultBuiltinPluginEnabledForMode("office", id)).toBe(true);
    }
    expect(resolveDefaultBuiltinPluginEnabledForMode("coding", "design@zcode-plugins-official")).toBe(
      false,
    );
    expect(resolveDefaultBuiltinPluginEnabledForMode("office", "design@zcode-plugins-official")).toBe(
      false,
    );
  });

  it("exposes an extensible registry and normalizes legacy mode ids", () => {
    const modes = listWorkModes();
    expect(modes.map((mode) => mode.id)).toEqual(expect.arrayContaining(["coding", "office"]));
    for (const mode of modes) {
      expect(mode.labelKey.length).toBeGreaterThan(0);
      expect(mode.descriptionKey.length).toBeGreaterThan(0);
      expect(Array.isArray(mode.defaultDisabledBuiltinPluginIds)).toBe(true);
    }
    expect(normalizeWorkModeId("general")).toBe("office");
    expect(normalizeWorkModeId(" CONCISE ")).toBe("office");
    expect(normalizeWorkModeId("office")).toBe("office");
    expect(normalizeWorkModeId("minimal")).toBe("minimal");
    expect(normalizeWorkModeId("")).toBe("coding");
    expect(normalizeWorkModeId(null)).toBe("coding");
  });

  it("applies workspace and mode overrides, ignores legacy official user toggles, then mode defaults", () => {
    const docs = "documents@zcode-plugins-official";
    expect(resolveBuiltinPluginEnabled({ pluginId: docs, workMode: "coding" })).toBe(false);
    expect(
      resolveBuiltinPluginEnabled({
        pluginId: docs,
        workMode: "coding",
        enabledPlugins: { [docs]: true },
      }),
    ).toBe(false);
    expect(
      resolveBuiltinPluginEnabled({
        pluginId: docs,
        workMode: "office",
        enabledPlugins: { [docs]: false },
      }),
    ).toBe(true);
    expect(
      resolveBuiltinPluginEnabled({
        pluginId: docs,
        workMode: "coding",
        modeEnabledPlugins: { coding: { [docs]: true } },
      }),
    ).toBe(true);
    expect(
      resolveBuiltinPluginEnabled({
        pluginId: docs,
        workMode: "coding",
        modeEnabledPlugins: { coding: { [docs]: false } },
      }),
    ).toBe(false);
    expect(
      resolveBuiltinPluginEnabled({
        pluginId: docs,
        workMode: "coding",
        modeEnabledPlugins: { coding: { [docs]: true } },
        workspaceEnabledPlugins: { [docs]: false },
      }),
    ).toBe(false);
    expect(
      resolvePluginEnabled({
        source: "cache",
        pluginId: THIRD_PARTY_ID,
        workMode: "coding",
        enabledPlugins: { [THIRD_PARTY_ID]: true },
        modeEnabledPlugins: { coding: { "documents@zcode-plugins-official": false } },
      }),
    ).toBe(true);
    expect(
      resolvePluginEnabled({
        source: "cache",
        pluginId: THIRD_PARTY_ID,
        workMode: "office",
      }),
    ).toBe(false);
  });

  it("exempts the hidden host plugin from work mode switching", () => {
    const hostId = "node-repl-host@zcode-plugins-official";
    expect(
      resolveBuiltinPluginEnabled({ pluginId: hostId, workMode: "coding" }),
    ).toBe(true);
    expect(
      resolveBuiltinPluginEnabled({
        pluginId: hostId,
        workMode: "coding",
        enabledPlugins: { [hostId]: false },
      }),
    ).toBe(false);
    expect(
      resolveBuiltinPluginEnabled({
        pluginId: hostId,
        workMode: "office",
        enabledPlugins: { [hostId]: true },
      }),
    ).toBe(true);
  });
});

describe("plugin management store work mode actions", () => {
  it("switches optimistically and drops stale out-of-order responses", async () => {
    const { store, service } = await createStore();
    const docsId = BUILTIN_DOC_IDS[0]!;
    expect(store.getState().workMode).toBe("coding");
    expect(store.getState().plugins.find((plugin) => plugin.id === docsId)?.enabled).toBe(false);

    const first = deferred<{ workMode: string; modeEnabledPlugins: Record<string, never> }>();
    const second = deferred<{ workMode: string; modeEnabledPlugins: Record<string, never> }>();
    service.setWorkMode
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    let firstPromise!: Promise<boolean>;
    let secondPromise!: Promise<boolean>;
    await act(async () => {
      firstPromise = store.getState().setWorkMode("office", service as unknown as IPluginManagementService);
      expect(store.getState().workMode).toBe("office");
      expect(store.getState().plugins.find((plugin) => plugin.id === docsId)?.enabled).toBe(true);
      secondPromise = store.getState().setWorkMode("coding", service as unknown as IPluginManagementService);
      expect(store.getState().workMode).toBe("coding");
      expect(store.getState().plugins.find((plugin) => plugin.id === docsId)?.enabled).toBe(false);
    });

    await act(async () => {
      first.resolve({ workMode: "office", modeEnabledPlugins: {} });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(store.getState().workMode).toBe("coding");

    await act(async () => {
      second.resolve({ workMode: "coding", modeEnabledPlugins: {} });
      await expect(secondPromise).resolves.toBe(true);
      await expect(firstPromise).resolves.toBe(true);
    });
    expect(store.getState().workMode).toBe("coding");
    expect(service.setWorkMode).toHaveBeenCalledTimes(2);
  });

  it("rolls back optimistic state when the latest mode request fails", async () => {
    const { store, service } = await createStore();
    const docsId = BUILTIN_DOC_IDS[0]!;
    const pending = deferred<{ workMode: string }>();
    service.setWorkMode.mockReturnValueOnce(pending.promise);
    let request!: Promise<boolean>;
    await act(async () => {
      request = store.getState().setWorkMode("office", service as unknown as IPluginManagementService);
      expect(store.getState().workMode).toBe("office");
      expect(store.getState().plugins.find((plugin) => plugin.id === docsId)?.enabled).toBe(true);
    });
    await act(async () => {
      pending.reject(new Error("write failed"));
      await expect(request).resolves.toBe(false);
    });
    expect(store.getState().workMode).toBe("coding");
    expect(store.getState().plugins.find((plugin) => plugin.id === docsId)?.enabled).toBe(false);
    expect(store.getState().error).toContain("write failed");
  });

  it("updates builtin toggles through modeEnabledPlugins without a full list refresh", async () => {
    const { store, service } = await createStore();
    const docsId = BUILTIN_DOC_IDS[0]!;
    service.setPluginEnabled.mockImplementation(async (params) => ({
      plugin: { ...makePlugin(docsId, params.enabled), enabledSource: "user" },
      enabled: params.enabled,
    }));
    await act(async () => {
      await expect(
        store
          .getState()
          .setEnabled(docsId, true, service as unknown as IPluginManagementService, "user"),
      ).resolves.toBe(true);
    });
    expect(store.getState().plugins.find((plugin) => plugin.id === docsId)?.enabled).toBe(true);
    expect(store.getState().modeEnabledPlugins.coding?.[docsId]).toBe(true);
    expect(store.getState().enabledPlugins[docsId]).toBeUndefined();
    expect(hasWorkModeBuiltinOverrides(store.getState())).toBe(true);
    expect(service.listPlugins).toHaveBeenCalledTimes(1);
    expect(service.getPluginsOverview).toHaveBeenCalledTimes(1);

    service.setPluginEnabled.mockImplementation(async (params) => ({
      plugin: { ...makePlugin(docsId, params.enabled), enabledSource: "user" },
      enabled: params.enabled,
    }));
    await act(async () => {
      await expect(
        store
          .getState()
          .setEnabled(docsId, false, service as unknown as IPluginManagementService, "user"),
      ).resolves.toBe(true);
    });
    expect(store.getState().modeEnabledPlugins.coding).toBeUndefined();
    expect(hasWorkModeBuiltinOverrides(store.getState())).toBe(false);
  });

  it("resets the current mode overrides optimistically and activates only when overrides exist", async () => {
    const { store, service } = await createStore();
    const docsId = BUILTIN_DOC_IDS[0]!;
    service.setPluginEnabled.mockImplementation(async (params) => ({
      plugin: { ...makePlugin(docsId, params.enabled), enabledSource: "user" },
      enabled: params.enabled,
    }));
    expect(hasWorkModeBuiltinOverrides(store.getState())).toBe(false);
    await store
      .getState()
      .setEnabled(docsId, true, service as unknown as IPluginManagementService, "user");
    expect(hasWorkModeBuiltinOverrides(store.getState())).toBe(true);

    const pending = deferred<{ workMode: string; modeEnabledPlugins: Record<string, never> }>();
    service.resetWorkModeBuiltinPlugins.mockReturnValueOnce(pending.promise);
    let request!: Promise<boolean>;
    await act(async () => {
      request = store.getState().resetWorkModeBuiltinPlugins(
        service as unknown as IPluginManagementService,
      );
      expect(store.getState().plugins.find((plugin) => plugin.id === docsId)?.enabled).toBe(false);
      expect(hasWorkModeBuiltinOverrides(store.getState())).toBe(false);
    });
    await act(async () => {
      pending.resolve({ workMode: "coding", modeEnabledPlugins: {} });
      await expect(request).resolves.toBe(true);
    });
    expect(store.getState().modeEnabledPlugins.coding).toBeUndefined();
    expect(service.resetWorkModeBuiltinPlugins).toHaveBeenCalledWith({
      workspacePath: "/workspace/project",
      workMode: "coding",
    });
  });

  it("derives reset availability only from overrides in the active mode", async () => {
    const docsId = BUILTIN_DOC_IDS[0]!;
    const legacy = await createStore({
      enabledPlugins: { [docsId]: true, [THIRD_PARTY_ID]: true },
    });
    expect(hasWorkModeBuiltinOverrides(legacy.store.getState())).toBe(false);
    expect(
      legacy.store.getState().plugins.find((plugin) => plugin.id === docsId)?.enabled,
    ).toBe(false);

    const otherMode = await createStore({
      modeEnabledPlugins: { office: { [docsId]: false } },
    });
    expect(hasWorkModeBuiltinOverrides(otherMode.store.getState())).toBe(false);

    const activeMode = await createStore({
      modeEnabledPlugins: { coding: { [docsId]: true } },
    });
    expect(hasWorkModeBuiltinOverrides(activeMode.store.getState())).toBe(true);
  });

  it("projects external global switches without touching third-party plugins", async () => {
    const { store } = await createStore();
    store.getState().syncWorkMode("office");
    expect(store.getState().workMode).toBe("office");
    expect(
      store.getState().plugins.find((plugin) => plugin.id === BUILTIN_DOC_IDS[0])?.enabled,
    ).toBe(true);
    expect(
      store.getState().plugins.find((plugin) => plugin.id === THIRD_PARTY_ID)?.enabled,
    ).toBe(true);
  });

  it("keeps global and cached plugin page work mode on office after remount", async () => {
    window.localStorage.clear();
    const broadcast = {
      send: vi.fn(async () => {}),
      onMessage: vi.fn(() => () => {}),
    } as unknown as IBroadcastService;
    const globalStore = createZCodeStore(broadcast);
    const { store: pluginStore } = await createStore({ workMode: "coding" });
    expect(pluginStore.getState().hasLoaded).toBe(true);
    expect(pluginStore.getState().workMode).toBe("coding");

    function PluginListWorkModeHarness() {
      const workMode = pluginStore((state) => state.workMode);
      const hasLoaded = pluginStore((state) => state.hasLoaded);
      const syncWorkMode = pluginStore((state) => state.syncWorkMode);
      const globalWorkMode = useZCodeStore((state) => state.workMode);
      usePluginListWorkModeSync({
        storeMatchesTarget: true,
        hasLoaded,
        workMode,
        globalWorkMode,
        syncWorkMode,
      });
      return (
        <div data-testid="plugin-page-work-mode" data-work-mode={workMode}>
          <PluginWorkModeSelect workMode={workMode} onValueChange={() => {}} />
        </div>
      );
    }

    const container = document.createElement("div");
    document.body.append(container);
    let root = createRoot(container);
    const renderPluginPage = async () => {
      await act(async () => {
        root.render(
          <StoreContext.Provider value={globalStore}>
            <ZCodeIntlProvider initialLocale="zh-CN">
              <PluginListWorkModeHarness />
            </ZCodeIntlProvider>
          </StoreContext.Provider>,
        );
        await Promise.resolve();
      });
    };

    await renderPluginPage();
    expect(container.textContent).toContain("编程模式");
    await act(async () => {
      root.unmount();
    });
    await act(async () => {
      globalStore.getState().setWorkMode("office");
    });

    root = createRoot(container);
    await renderPluginPage();
    expect(globalStore.getState().workMode).toBe("office");
    expect(pluginStore.getState().workMode).toBe("office");
    expect(
      container
        .querySelector('[data-testid="plugin-page-work-mode"]')
        ?.getAttribute("data-work-mode"),
    ).toBe("office");
    expect(
      container.querySelector('[data-testid="plugin-work-mode-select"]')?.textContent,
    ).toContain("通用模式");
    expect(pluginStore.getState().plugins.find((plugin) => plugin.id === BUILTIN_DOC_IDS[0])?.enabled).toBe(
      true,
    );
    await act(async () => {
      root.unmount();
    });
  });
});

describe("general settings work mode row", () => {
  it("uses the registry labels, concise description and plugin page link without listing plugins", () => {
    const markup = renderToStaticMarkup(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <GeneralSectionContent
          localePreference="zh-CN"
          workMode="coding"
          setWorkMode={() => {}}
          onOpenPlugins={() => {}}
          notificationEnabled={false}
          notificationSoundEnabled={false}
          closeToTrayOnWindows={false}
          receivePreviewUpdates={false}
          autoDownloadAndInstallUpdates={false}
          dataBaseDir=""
          terminalInheritSystemProfile
          terminalFontFamily=""
          defaultHomeDir=""
          setLocalePreference={() => {}}
          setNotificationEnabled={() => {}}
          setNotificationSoundEnabled={() => {}}
          onDataBaseDirChange={async () => {}}
          onSelectDataBaseDir={async () => null}
          onTerminalInheritSystemProfileChange={async () => {}}
          onTerminalFontFamilyChange={async () => {}}
          onCloseToTrayOnWindowsChange={async () => {}}
          onReceivePreviewUpdatesChange={async () => {}}
          onAutoDownloadAndInstallUpdatesChange={async () => {}}
          onOpenOnboardingDialog={() => {}}
        />
      </ZCodeIntlProvider>,
    );
    expect(markup).toContain("工作模式");
    expect(markup).toContain("不同工作模式独立保存内置插件的启用状态");
    expect(markup).toContain("前往插件页调整 →");
    expect(markup).toContain('data-testid="settings-work-mode-select"');
    expect(markup).toContain('data-slot="select-trigger"');
    expect(markup).not.toContain("settings-work-mode-native-select");
    for (const id of BUILTIN_DOC_IDS) {
      expect(markup).not.toContain(id);
    }
    expect(markup).not.toContain("documents");
  });
});

describe("plugin work mode selector labels", () => {
  async function readSelectOptionLabels(trigger: HTMLElement): Promise<(string | null)[]> {
    await act(async () => {
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await Promise.resolve();
    });
    const labels = Array.from(document.querySelectorAll('[role="option"]')).map((option) =>
      option.textContent?.trim() ?? null,
    );
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await Promise.resolve();
    });
    return labels;
  }

  it("renders plain registry labels without a current-mode prefix in trigger and options", async () => {
    expect(zhCN).not.toHaveProperty("settings.plugins.workMode.current");
    expect(enUS).not.toHaveProperty("settings.plugins.workMode.current");
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <ZCodeIntlProvider initialLocale="zh-CN">
            <PluginWorkModeSelect workMode="coding" onValueChange={() => {}} />
          </ZCodeIntlProvider>,
        );
        await Promise.resolve();
      });
      let trigger = container.querySelector<HTMLElement>('[data-testid="plugin-work-mode-select"]')!;
      expect(trigger.textContent).toContain("编程模式");
      expect(trigger.textContent).not.toContain("当前：");
      expect(await readSelectOptionLabels(trigger)).toEqual(["编程模式", "通用模式"]);

      await act(async () => {
        root.render(
          <ZCodeIntlProvider key="en" initialLocale="en-US">
            <PluginWorkModeSelect workMode="office" onValueChange={() => {}} />
          </ZCodeIntlProvider>,
        );
        await Promise.resolve();
      });
      trigger = container.querySelector<HTMLElement>('[data-testid="plugin-work-mode-select"]')!;
      expect(trigger.textContent).toContain("General Mode");
      expect(trigger.textContent).not.toContain("Current:");
      expect(await readSelectOptionLabels(trigger)).toEqual(["Coding Mode", "General Mode"]);
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });
});
