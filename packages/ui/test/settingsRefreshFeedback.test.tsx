// @vitest-environment jsdom
import { useEffect } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { IDataPortabilityService } from "@zcode/services";
import type { DataPortabilityLocalSummary, StorageManagementBridge } from "@zcode/shared";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { BackupRestoreSection } from "@/settings/BackupRestoreSection.js";
import {
  MINIMUM_REFRESH_FEEDBACK_MS,
  SettingsResourceHeaderActions,
  useMinimumRefreshFeedback,
} from "@/settings/SettingsResourceHeaderActions.js";
import { AppUsagePanel } from "@/settings/usage-stats/AppUsagePanel.js";
import { SavedWorkflowsSection } from "@/settings/saved-workflows/SavedWorkflowsSection.js";
import { WorktreesSettingsSection } from "@/managed-worktrees/WorktreesSettingsSection.js";
import { StorageSection } from "@/resource-manager/storage/StorageSection.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  appUsageRefresh: vi.fn(),
  appUsageLifetimeRefresh: vi.fn(),
  worktreeList: vi.fn(),
  worktreeMeasure: vi.fn(),
  savedWorkflowProjects: [] as Array<{
    projectId: string;
    hostId: string;
    label: string;
    workspacePath: string;
  }>,
  globalRefreshImpl: null as null | (() => Promise<void>),
  projectRefreshImpls: new Map<string, () => Promise<void>>(),
}));

vi.mock("@/hooks/useUsageStats.js", () => ({
  useAppUsageStats: (range: string) => ({
    snapshot: {
      range,
      generatedAt: 1_700_000_000_000,
      summary: {
        totalTokens: 100,
        peakDayTokens: 50,
        longestSessionMs: 60_000,
        currentStreakDays: 1,
        longestStreakDays: 2,
      },
      heatmap: { weeks: [] },
      dailySeries: [],
      modelBreakdown: [],
    },
    loading: false,
    error: null,
    refresh: range === "all" ? mocks.appUsageLifetimeRefresh : mocks.appUsageRefresh,
  }),
}));

vi.mock("@/settings/usage-stats/AppUsageDailyModelTrendChart.js", () => ({
  AppUsageDailyModelTrendChart: () => <div data-testid="mock-trend-chart" />,
}));

vi.mock("@/settings/usage-stats/AppUsageModelUsagePieChart.js", () => ({
  AppUsageModelUsagePieChart: () => <div data-testid="mock-pie-chart" />,
}));

vi.mock("@/project-sidebar/useSavedWorkflowProjectOptions.js", () => ({
  useSavedWorkflowProjectOptions: () => mocks.savedWorkflowProjects,
}));

vi.mock("@/hooks/useDynamicWorkflowAvailability.js", () => ({
  useDynamicWorkflowAvailability: () => ({ config: null }),
}));

vi.mock("@/store/TabStoreProvider.js", () => ({
  useTabStore: (selector: (store: { openSettingsTab: () => void }) => unknown) =>
    selector({ openSettingsTab: vi.fn() }),
}));

vi.mock("@/settings/saved-workflows/SavedWorkflowGlobalGroup.js", () => ({
  SavedWorkflowGlobalGroup: ({
    onRegisterRefresh,
  }: {
    onRegisterRefresh: (key: string, refresher: () => Promise<void>) => () => void;
  }) => {
    useEffect(() => {
      const refresher = () =>
        mocks.globalRefreshImpl ? mocks.globalRefreshImpl() : Promise.resolve();
      return onRegisterRefresh("global", refresher);
    }, [onRegisterRefresh]);
    return <div data-testid="mock-global-group" />;
  },
}));

vi.mock("@/settings/saved-workflows/SavedWorkflowProjectGroup.js", () => ({
  SavedWorkflowProjectGroup: ({
    project,
    onRegisterRefresh,
  }: {
    project: { workspacePath: string };
    onRegisterRefresh: (key: string, refresher: () => Promise<void>) => () => void;
  }) => {
    useEffect(() => {
      const key = project.workspacePath;
      const refresher = () => {
        const impl = mocks.projectRefreshImpls.get(key);
        return impl ? impl() : Promise.resolve();
      };
      return onRegisterRefresh(key, refresher);
    }, [onRegisterRefresh, project.workspacePath]);
    return <div data-testid="mock-project-group" />;
  },
}));

vi.mock("@/settings-scope/index.js", () => ({
  LOCAL_USER_SCOPE_KEY: "user",
  remoteUserScopeKey: (id: string) => `remote:${id}`,
  resolveSettingsScopeBlock: () => null,
  SettingsScopeBlockedNotice: () => null,
  useSettingsScope: () => ({
    groups: [
      {
        id: "local",
        options: [{ kind: "user", key: "user", label: "User" }],
      },
    ],
    selectedScopeKey: "user",
    device: { kind: "local" },
    setSelectedScopeKey: vi.fn(),
    user: {
      status: "ready",
      unscopedServices: {
        managedWorktreeInventoryService: {
          listWorktrees: mocks.worktreeList,
          measureWorktree: mocks.worktreeMeasure,
          onDidChangeWorktrees: () => ({ dispose: vi.fn() }),
          removeWorktree: vi.fn(),
          pruneWorktrees: vi.fn(),
        },
      },
    },
  }),
}));

vi.mock("@/settings/PluginScopeMenu.js", () => ({
  PluginScopeMenu: () => <div data-testid="mock-scope-menu" />,
}));

vi.mock("@/managed-worktrees/WorktreeInventoryRow.js", () => ({
  WorktreeInventoryRow: () => null,
  useWorktreeOpenActions: () => ({}),
  worktreeTitle: () => "",
}));

vi.mock("@/resource-manager/storage/StorageCategoryDetail.js", () => ({
  StorageCategoryDetail: () => null,
}));

vi.mock("@/resource-manager/storage/StorageCategoryList.js", () => ({
  StorageCategoryList: () => null,
}));

vi.mock("@/resource-manager/storage/StorageCleanConfirmDialog.js", () => ({
  StorageCleanConfirmDialog: () => null,
}));

vi.mock("@/resource-manager/storage/StorageDiskCard.js", () => ({
  StorageDiskCard: () => null,
}));

let mounted: { container: HTMLDivElement; root: Root } | null = null;

function mountElement(element: React.ReactNode) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { container, root };
  return act(async () => {
    root.render(
      <TooltipProvider>
        <ZCodeIntlProvider initialLocale="zh-CN">{element}</ZCodeIntlProvider>
      </TooltipProvider>,
    );
  });
}

function createDeferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.appUsageRefresh.mockReset();
  mocks.appUsageLifetimeRefresh.mockReset();
  mocks.worktreeList.mockReset();
  mocks.worktreeMeasure.mockReset();
  mocks.savedWorkflowProjects = [];
  mocks.globalRefreshImpl = null;
  mocks.projectRefreshImpls.clear();
});

afterEach(async () => {
  if (mounted) {
    await act(async () => {
      mounted!.root.unmount();
    });
    mounted.container.remove();
    mounted = null;
  }
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("useMinimumRefreshFeedback", () => {
  function Harness({ active = false, onAction }: { active?: boolean; onAction?: () => unknown }) {
    const { refreshing, manualRefreshing, startRefresh } = useMinimumRefreshFeedback({ active });
    return (
      <button
        type="button"
        data-testid="refresh-trigger"
        data-refreshing={String(refreshing)}
        data-manual-refreshing={String(manualRefreshing)}
        disabled={refreshing}
        onClick={() => startRefresh(onAction)}
      >
        refresh
      </button>
    );
  }

  it("holds refreshing state for at least 350ms for fast async actions and blocks double-clicks", async () => {
    const action = vi.fn(async () => {});
    await mountElement(<Harness onAction={action} />);
    const button = mounted!.container.querySelector(
      '[data-testid="refresh-trigger"]',
    ) as HTMLButtonElement;

    await act(async () => {
      button.click();
      button.click();
      await Promise.resolve();
    });
    expect(action).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("data-refreshing")).toBe("true");

    await act(async () => {
      vi.advanceTimersByTime(MINIMUM_REFRESH_FEEDBACK_MS - 1);
    });
    expect(button.disabled).toBe(true);

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("data-refreshing")).toBe("false");
  });

  it("waits until long async actions settle even after 350ms elapsed", async () => {
    const deferred = createDeferred();
    await mountElement(<Harness onAction={() => deferred.promise} />);
    const button = mounted!.container.querySelector(
      '[data-testid="refresh-trigger"]',
    ) as HTMLButtonElement;

    await act(async () => {
      button.click();
      vi.advanceTimersByTime(MINIMUM_REFRESH_FEEDBACK_MS + 100);
    });
    expect(button.disabled).toBe(true);

    await act(async () => {
      deferred.resolve();
      await Promise.resolve();
    });
    expect(button.disabled).toBe(false);
  });

  it("handles sync callbacks, sync throws, and async rejections without getting stuck", async () => {
    for (const action of [
      () => {},
      () => {
        throw new Error("sync boom");
      },
      () => Promise.reject(new Error("async boom")),
    ]) {
      await mountElement(<Harness onAction={action} />);
      const button = mounted!.container.querySelector(
        '[data-testid="refresh-trigger"]',
      ) as HTMLButtonElement;

      await act(async () => {
        button.click();
        await Promise.resolve();
      });
      expect(button.disabled).toBe(true);

      await act(async () => {
        vi.advanceTimersByTime(MINIMUM_REFRESH_FEEDBACK_MS);
      });
      expect(button.disabled).toBe(false);

      await act(async () => {
        mounted!.root.unmount();
      });
      mounted!.container.remove();
      mounted = null;
    }
  });

  it("clears pending feedback timer on unmount", async () => {
    const clearSpy = vi.spyOn(globalThis, "clearTimeout");
    await mountElement(<Harness onAction={() => {}} />);
    const button = mounted!.container.querySelector(
      '[data-testid="refresh-trigger"]',
    ) as HTMLButtonElement;

    await act(async () => {
      button.click();
    });
    expect(button.disabled).toBe(true);

    await act(async () => {
      mounted!.root.unmount();
    });
    mounted!.container.remove();
    mounted = null;
    expect(clearSpy).toHaveBeenCalled();
    clearSpy.mockRestore();
  });

  it("distinguishes external initial loading from manual refresh holding window", async () => {
    const fastAction = vi.fn(async () => {});
    const slowDeferred = createDeferred();

    await mountElement(<Harness active onAction={fastAction} />);
    const button = mounted!.container.querySelector(
      '[data-testid="refresh-trigger"]',
    ) as HTMLButtonElement;

    expect(button.getAttribute("data-refreshing")).toBe("true");
    expect(button.getAttribute("data-manual-refreshing")).toBe("false");
    expect(button.disabled).toBe(true);

    await act(async () => {
      button.click();
    });
    expect(fastAction).not.toHaveBeenCalled();
    expect(button.getAttribute("data-manual-refreshing")).toBe("false");

    await act(async () => {
      mounted!.root.render(
        <TooltipProvider>
          <ZCodeIntlProvider initialLocale="zh-CN">
            <Harness active={false} onAction={fastAction} />
          </ZCodeIntlProvider>
        </TooltipProvider>,
      );
    });
    expect(button.getAttribute("data-refreshing")).toBe("false");
    expect(button.getAttribute("data-manual-refreshing")).toBe("false");

    await act(async () => {
      button.click();
      await Promise.resolve();
    });
    expect(fastAction).toHaveBeenCalledTimes(1);
    expect(button.getAttribute("data-refreshing")).toBe("true");
    expect(button.getAttribute("data-manual-refreshing")).toBe("true");

    await act(async () => {
      vi.advanceTimersByTime(MINIMUM_REFRESH_FEEDBACK_MS - 1);
    });
    expect(button.getAttribute("data-manual-refreshing")).toBe("true");

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(button.getAttribute("data-refreshing")).toBe("false");
    expect(button.getAttribute("data-manual-refreshing")).toBe("false");

    await act(async () => {
      mounted!.root.render(
        <TooltipProvider>
          <ZCodeIntlProvider initialLocale="zh-CN">
            <Harness active={false} onAction={() => slowDeferred.promise} />
          </ZCodeIntlProvider>
        </TooltipProvider>,
      );
    });
    await act(async () => {
      button.click();
      vi.advanceTimersByTime(MINIMUM_REFRESH_FEEDBACK_MS + 100);
    });
    expect(button.getAttribute("data-manual-refreshing")).toBe("true");

    await act(async () => {
      slowDeferred.resolve();
      await Promise.resolve();
    });
    expect(button.getAttribute("data-refreshing")).toBe("false");
    expect(button.getAttribute("data-manual-refreshing")).toBe("false");
  });
});

function expectSpinningRefreshCw(button: HTMLButtonElement) {
  expect(button.querySelector("svg.lucide-loader-circle")).toBeNull();
  const icon = button.querySelector("svg.lucide-refresh-cw");
  expect(icon).not.toBeNull();
  expect(icon?.classList.contains("animate-spin")).toBe(true);
}

function expectIdleRefreshCw(button: HTMLButtonElement) {
  expect(button.querySelector("svg.lucide-loader-circle")).toBeNull();
  const icon = button.querySelector("svg.lucide-refresh-cw");
  expect(icon).not.toBeNull();
  expect(icon?.classList.contains("animate-spin")).toBe(false);
}

describe("Settings refresh buttons alignment", () => {
  it("spins RefreshCw and disables SettingsResourceHeaderActions for 350ms", async () => {
    const onRefresh = vi.fn(async () => {});
    await mountElement(
      <SettingsResourceHeaderActions refreshTestId="header-refresh" onRefresh={onRefresh} />,
    );
    const button = mounted!.container.querySelector(
      '[data-testid="header-refresh"]',
    ) as HTMLButtonElement;

    expectIdleRefreshCw(button);
    await act(async () => {
      button.click();
      await Promise.resolve();
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(true);
    expectSpinningRefreshCw(button);

    await act(async () => {
      vi.advanceTimersByTime(MINIMUM_REFRESH_FEEDBACK_MS);
    });
    expect(button.disabled).toBe(false);
    expectIdleRefreshCw(button);
  });

  it("spins and waits for both usage refreshes in AppUsagePanel", async () => {
    const d1 = createDeferred();
    const d2 = createDeferred();
    mocks.appUsageRefresh.mockReturnValue(d1.promise);
    mocks.appUsageLifetimeRefresh.mockReturnValue(d2.promise);

    await mountElement(<AppUsagePanel />);
    const button = [...mounted!.container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("刷新"),
    ) as HTMLButtonElement;

    expectIdleRefreshCw(button);
    await act(async () => {
      button.click();
    });
    expect(mocks.appUsageRefresh).toHaveBeenCalledTimes(1);
    expect(mocks.appUsageLifetimeRefresh).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(true);
    expectSpinningRefreshCw(button);

    await act(async () => {
      d1.resolve();
      vi.advanceTimersByTime(MINIMUM_REFRESH_FEEDBACK_MS + 50);
      await Promise.resolve();
    });
    expect(button.disabled).toBe(true);

    await act(async () => {
      d2.resolve();
      await Promise.resolve();
    });
    expect(button.disabled).toBe(false);
    expectIdleRefreshCw(button);
  });

  it("spins and disables SavedWorkflowsSection refresh for at least 350ms", async () => {
    await mountElement(<SavedWorkflowsSection />);
    const button = mounted!.container.querySelector(
      'button[aria-label*="刷新"]',
    ) as HTMLButtonElement;

    expectIdleRefreshCw(button);
    await act(async () => {
      button.click();
    });
    expect(button.disabled).toBe(true);
    expectSpinningRefreshCw(button);

    await act(async () => {
      vi.advanceTimersByTime(MINIMUM_REFRESH_FEEDBACK_MS);
    });
    expect(button.disabled).toBe(false);
    expectIdleRefreshCw(button);
  });

  it("waits for all mounted SavedWorkflowsSection group refreshes before restoring the button", async () => {
    const globalDeferred = createDeferred();
    const projectADeferred = createDeferred();
    const projectBDeferred = createDeferred();
    const projectACall = vi.fn(() => projectADeferred.promise);
    const projectBCall = vi.fn(() => projectBDeferred.promise);
    const globalCall = vi.fn(() => globalDeferred.promise);

    mocks.savedWorkflowProjects = [
      { projectId: "p1", hostId: "local", label: "A", workspacePath: "/tmp/wf-a" },
      { projectId: "p2", hostId: "local", label: "B", workspacePath: "/tmp/wf-b" },
    ];
    mocks.globalRefreshImpl = globalCall;
    mocks.projectRefreshImpls.set("/tmp/wf-a", projectACall);
    mocks.projectRefreshImpls.set("/tmp/wf-b", projectBCall);

    await mountElement(<SavedWorkflowsSection />);
    const button = mounted!.container.querySelector(
      'button[aria-label*="刷新"]',
    ) as HTMLButtonElement;

    await act(async () => {
      button.click();
      button.click();
      vi.advanceTimersByTime(MINIMUM_REFRESH_FEEDBACK_MS + 150);
      await Promise.resolve();
    });
    expect(globalCall).toHaveBeenCalledTimes(1);
    expect(projectACall).toHaveBeenCalledTimes(1);
    expect(projectBCall).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(true);
    expect(button.querySelector("svg.animate-spin")).not.toBeNull();

    // Reject one group and resolve another while project B is still pending -> must stay disabled.
    await act(async () => {
      globalDeferred.reject(new Error("global refresh failed"));
      projectADeferred.resolve();
      await Promise.resolve();
    });
    expect(button.disabled).toBe(true);
    expect(button.querySelector("svg.animate-spin")).not.toBeNull();

    // Once the last pending group resolves past 350ms, the button recovers.
    await act(async () => {
      projectBDeferred.resolve();
      await Promise.resolve();
    });
    expect(button.disabled).toBe(false);
    expect(button.querySelector("svg.animate-spin")).toBeNull();

    // Unmounting project B unregisters its refresher so the next refresh only calls mounted groups.
    const nextGlobal = createDeferred();
    const nextProjectA = createDeferred();
    globalCall.mockReturnValueOnce(nextGlobal.promise);
    projectACall.mockReturnValueOnce(nextProjectA.promise);
    mocks.savedWorkflowProjects = [
      { projectId: "p1", hostId: "local", label: "A", workspacePath: "/tmp/wf-a" },
    ];
    await act(async () => {
      mounted!.root.render(
        <TooltipProvider>
          <ZCodeIntlProvider initialLocale="zh-CN">
            <SavedWorkflowsSection />
          </ZCodeIntlProvider>
        </TooltipProvider>,
      );
    });
    await act(async () => {
      button.click();
      await Promise.resolve();
    });
    expect(globalCall).toHaveBeenCalledTimes(2);
    expect(projectACall).toHaveBeenCalledTimes(2);
    expect(projectBCall).toHaveBeenCalledTimes(1);

    await act(async () => {
      nextGlobal.resolve();
      nextProjectA.resolve();
      vi.advanceTimersByTime(MINIMUM_REFRESH_FEEDBACK_MS);
      await Promise.resolve();
    });
    expect(button.disabled).toBe(false);
  });

  it("spins and disables WorktreesSettingsSection refresh for at least 350ms", async () => {
    mocks.worktreeList.mockResolvedValue([]);
    await mountElement(<WorktreesSettingsSection />);
    await act(async () => {
      await Promise.resolve();
    });
    const button = mounted!.container.querySelector(
      '[data-testid="worktrees-refresh"]',
    ) as HTMLButtonElement;
    expect(button.disabled).toBe(false);

    await act(async () => {
      button.click();
      await Promise.resolve();
    });
    expect(button.disabled).toBe(true);
    expect(button.querySelector("svg.animate-spin")).not.toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(MINIMUM_REFRESH_FEEDBACK_MS);
    });
    expect(button.disabled).toBe(false);
    expect(button.querySelector("svg.animate-spin")).toBeNull();
  });

  it("spins and disables StorageSection rescan button for at least 350ms", async () => {
    let listener:
      | ((snapshot: {
          jobId: string;
          status: string;
          roots: never[];
          errors: never[];
          finishedAt: number;
        }) => void)
      | null = null;
    const bridge: StorageManagementBridge = {
      getSnapshot: vi.fn(async () => null),
      startScan: vi.fn(async () => ({ jobId: "job-1" })),
      cancelScan: vi.fn(async () => {}),
      subscribeScanProgress: vi.fn((cb) => {
        listener = cb as typeof listener;
        return () => {
          listener = null;
        };
      }),
      clean: vi.fn(async () => ({
        freedBytes: 0,
        deletedCount: 0,
        skippedCount: 0,
        failures: [],
      })),
      revealPath: vi.fn(async () => {}),
    };

    await mountElement(<StorageSection bridge={bridge} active />);
    await act(async () => {
      await Promise.resolve();
      listener?.({ jobId: "job-1", status: "done", roots: [], errors: [], finishedAt: Date.now() });
    });

    const button = mounted!.container.querySelector("button") as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(button.querySelector("svg.animate-spin")).toBeNull();

    await act(async () => {
      button.click();
      await Promise.resolve();
      listener?.({ jobId: "job-1", status: "done", roots: [], errors: [], finishedAt: Date.now() });
    });
    expect(button.disabled).toBe(true);
    expect(button.querySelector("svg.animate-spin")).not.toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(MINIMUM_REFRESH_FEEDBACK_MS);
    });
    expect(button.disabled).toBe(false);
    expectIdleRefreshCw(button);
  });

  it("spins and disables BackupRestoreSection summary refresh for at least 350ms", async () => {
    const summary: DataPortabilityLocalSummary = {
      projectCount: 1,
      sessionCount: 2,
      hasSettings: true,
      settingsFieldCount: 3,
      providerCount: 1,
      apiKeyCount: 1,
      agentAssetCount: 4,
      memoryWorkspaceCount: 1,
    };
    const getLocalSummary = vi.fn(async () => summary);
    const service = {
      getLocalSummary,
      exportBackup: vi.fn(),
      inspectBackup: vi.fn(),
      previewBackupRestore: vi.fn(),
      applyBackupRestore: vi.fn(),
      detectZCodeSource: vi.fn(),
      scanZCodeSource: vi.fn(),
      previewZCodeMigration: vi.fn(),
      applyZCodeMigration: vi.fn(),
    } as IDataPortabilityService;

    await mountElement(<BackupRestoreSection dataPortabilityService={service} />);
    await act(async () => {
      await Promise.resolve();
    });

    const button = mounted!.container.querySelector(
      '[data-testid="backup-export-refresh"]',
    ) as HTMLButtonElement;
    expect(button).not.toBeNull();
    expect(button.disabled).toBe(false);
    expectIdleRefreshCw(button);

    await act(async () => {
      button.click();
      button.click();
      await Promise.resolve();
    });
    expect(getLocalSummary).toHaveBeenCalledTimes(2);
    expect(button.disabled).toBe(true);
    expectSpinningRefreshCw(button);

    await act(async () => {
      vi.advanceTimersByTime(MINIMUM_REFRESH_FEEDBACK_MS - 1);
    });
    expect(button.disabled).toBe(true);
    expectSpinningRefreshCw(button);

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(button.disabled).toBe(false);
    expectIdleRefreshCw(button);
  });

  it("uses RefreshCw and removes RefreshCcw across settings refresh controls", () => {
    const uiSrcDir = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
    const refreshFiles = [
      "settings/SettingsResourceHeaderActions.tsx",
      "settings/usage-stats/AppUsagePanel.tsx",
      "settings/saved-workflows/SavedWorkflowsSection.tsx",
      "settings/AutomationsSection.tsx",
      "managed-worktrees/WorktreesSettingsSection.tsx",
      "resource-manager/storage/StorageSection.tsx",
      "settings/MigrationSection.tsx",
      "settings/ExternalAgentImportDialog.tsx",
      "settings/PluginStorePage.tsx",
      "settings/PluginStoreSourcesDialog.tsx",
      "settings/PluginStoreDetailView.tsx",
      "settings/BackupRestoreParts.tsx",
    ];
    for (const relPath of refreshFiles) {
      const content = readFileSync(resolve(uiSrcDir, relPath), "utf8");
      expect(content, `${relPath} should not use RefreshCcw`).not.toContain("RefreshCcw");
      expect(content, `${relPath} should wire useMinimumRefreshFeedback`).toContain(
        "useMinimumRefreshFeedback",
      );
      expect(content, `${relPath} should keep RefreshCw or AutomationRefreshIcon`).toMatch(
        /RefreshCw|AutomationRefreshIcon/,
      );
    }
  });

  it("keeps loading fallback on initial load while preserving header during manual refresh", async () => {
    function GateHarness({
      loading,
      onRefresh,
    }: {
      loading: boolean;
      onRefresh: () => Promise<void>;
    }) {
      const refreshFeedback = useMinimumRefreshFeedback({ active: loading });
      return loading && !refreshFeedback.manualRefreshing ? (
        <div data-testid="initial-loading">loading</div>
      ) : (
        <SettingsResourceHeaderActions
          refreshTestId="gate-refresh"
          refreshing={refreshFeedback.refreshing}
          onRefresh={() => refreshFeedback.startRefresh(onRefresh)}
        />
      );
    }

    const deferred = createDeferred();

    await mountElement(<GateHarness loading onRefresh={() => deferred.promise} />);
    expect(mounted!.container.querySelector('[data-testid="initial-loading"]')).not.toBeNull();
    expect(mounted!.container.querySelector('[data-testid="gate-refresh"]')).toBeNull();

    await act(async () => {
      mounted!.root.render(
        <TooltipProvider>
          <ZCodeIntlProvider initialLocale="zh-CN">
            <GateHarness loading={false} onRefresh={() => deferred.promise} />
          </ZCodeIntlProvider>
        </TooltipProvider>,
      );
    });
    const button = mounted!.container.querySelector(
      '[data-testid="gate-refresh"]',
    ) as HTMLButtonElement;
    expect(button).not.toBeNull();

    await act(async () => {
      button.click();
    });
    await act(async () => {
      mounted!.root.render(
        <TooltipProvider>
          <ZCodeIntlProvider initialLocale="zh-CN">
            <GateHarness loading onRefresh={() => deferred.promise} />
          </ZCodeIntlProvider>
        </TooltipProvider>,
      );
    });
    expect(mounted!.container.querySelector('[data-testid="initial-loading"]')).toBeNull();
    expect(mounted!.container.querySelector('[data-testid="gate-refresh"]')).not.toBeNull();
    expect(button.disabled).toBe(true);
    expect(button.querySelector("svg.animate-spin")).not.toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(MINIMUM_REFRESH_FEEDBACK_MS + 50);
    });
    expect(mounted!.container.querySelector('[data-testid="initial-loading"]')).toBeNull();
    expect(button.disabled).toBe(true);

    await act(async () => {
      deferred.resolve();
      await Promise.resolve();
      mounted!.root.render(
        <TooltipProvider>
          <ZCodeIntlProvider initialLocale="zh-CN">
            <GateHarness loading={false} onRefresh={() => deferred.promise} />
          </ZCodeIntlProvider>
        </TooltipProvider>,
      );
    });
    expect(button.disabled).toBe(false);
    expect(button.querySelector("svg.animate-spin")).toBeNull();
  });
});
