// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IDataPortabilityService } from "@zcode/services";
import type {
  DataPortabilityApplyResult,
  DataPortabilityDryRunReport,
  IPlatformService,
  ZCodeSourceDetectionResult,
  ZCodeSourceScanResult,
} from "@zcode/shared";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { DataMigrationSection } from "@/settings/DataMigrationSection.js";
import { StoreContext } from "@/store/StoreProvider.js";
import type { ZCodeStore } from "@/store/index.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function createFakePlatform(selectedDir: string | null = null): IPlatformService {
  return {
    selectDirectory: vi.fn(async () => selectedDir),
  } as unknown as IPlatformService;
}

function createFakeDataPortabilityService(overrides?: {
  detection?: ZCodeSourceDetectionResult;
  scan?: ZCodeSourceScanResult;
  dryRun?: DataPortabilityDryRunReport;
  apply?: DataPortabilityApplyResult;
}): IDataPortabilityService {
  const detection: ZCodeSourceDetectionResult = overrides?.detection ?? {
    defaultDir: "/tmp/fake-home/.zcode",
    detectedDir: "/tmp/fake-custom-zcode",
    customDataBaseDirFromSettings: "/tmp/fake-custom-zcode",
    exists: true,
  };
  const scan: ZCodeSourceScanResult = overrides?.scan ?? {
    sourceDir: "/tmp/fake-custom-zcode",
    hasApiKeys: true,
    warnings: [],
    summary: {
      projectCount: 14,
      sessionCount: 89,
      hasSettings: true,
      settingsFieldCount: 24,
      providerCount: 5,
      apiKeyCount: 3,
      agentAssetCount: 16,
      memoryWorkspaceCount: 6,
    },
  };
  const dryRun: DataPortabilityDryRunReport = overrides?.dryRun ?? {
    strategy: "merge",
    requiresKeychainConsent: true,
    warnings: [],
    modules: [
      { moduleId: "sessions", willAdd: 12, willSkip: 77, willOverwrite: 0 },
      { moduleId: "settings", willAdd: 8, willSkip: 16, willOverwrite: 0 },
      {
        moduleId: "providers",
        willAdd: 2,
        willSkip: 3,
        willOverwrite: 0,
        includesApiKeys: true,
        apiKeyAddCount: 2,
        apiKeySkipCount: 1,
        apiKeyOverwriteCount: 0,
      },
      { moduleId: "agentAssets", willAdd: 5, willSkip: 11, willOverwrite: 0 },
      { moduleId: "memories", willAdd: 3, willSkip: 3, willOverwrite: 0 },
    ],
  };
  const apply: DataPortabilityApplyResult = overrides?.apply ?? {
    snapshotDir: "/tmp/fake-harnex/v2/backup/pre-import-20261230-110000-000",
    warnings: [],
    restartRecommended: true,
    modules: [
      { moduleId: "sessions", willAdd: 12, willSkip: 77, willOverwrite: 0 },
      { moduleId: "settings", willAdd: 8, willSkip: 16, willOverwrite: 0 },
      {
        moduleId: "providers",
        willAdd: 2,
        willSkip: 3,
        willOverwrite: 0,
        includesApiKeys: true,
        apiKeyAddCount: 2,
        apiKeySkipCount: 1,
        apiKeyOverwriteCount: 0,
      },
      { moduleId: "agentAssets", willAdd: 5, willSkip: 11, willOverwrite: 0 },
      { moduleId: "memories", willAdd: 3, willSkip: 3, willOverwrite: 0 },
    ],
  };

  return {
    getLocalSummary: vi.fn(),
    exportBackup: vi.fn(),
    inspectBackup: vi.fn(),
    previewBackupRestore: vi.fn(),
    applyBackupRestore: vi.fn(),
    detectZCodeSource: vi.fn(async () => detection),
    scanZCodeSource: vi.fn(async (request) => ({
      ...scan,
      sourceDir: request.sourceDir ?? scan.sourceDir,
    })),
    previewZCodeMigration: vi.fn(async () => dryRun),
    applyZCodeMigration: vi.fn(async () => apply),
  };
}

async function flushPromises() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("DataMigrationSection", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    document.body.innerHTML = "";
  });

  it("auto-detects directory, scans 5 modules, and renders Dry Run preview table", async () => {
    const service = createFakeDataPortabilityService();
    const platform = createFakePlatform("/tmp/fake-browsed-zcode");

    await act(async () => {
      root.render(
        <PlatformProvider platform={platform}>
          <ZCodeIntlProvider initialLocale="zh-CN">
            <DataMigrationSection dataPortabilityService={service} />
          </ZCodeIntlProvider>
        </PlatformProvider>,
      );
    });
    await flushPromises();

    expect(service.detectZCodeSource).toHaveBeenCalledTimes(1);
    const input = container.querySelector<HTMLInputElement>(
      '[data-testid="data-migration-source-dir-input"]',
    );
    expect(input?.value).toBe("/tmp/fake-custom-zcode");

    const scanBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="data-migration-scan-btn"]',
    );
    await act(async () => {
      scanBtn?.click();
    });
    await flushPromises();

    expect(service.scanZCodeSource).toHaveBeenCalledWith({ sourceDir: "/tmp/fake-custom-zcode" });
    expect(container.querySelector('[data-testid="data-migration-scan-result"]')).not.toBeNull();
    for (const moduleId of ["sessions", "settings", "providers", "agentAssets", "memories"]) {
      expect(
        container.querySelector(`[data-testid="data-migration-module-${moduleId}"]`),
      ).not.toBeNull();
    }

    const dryRunBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="data-migration-dry-run-btn"]',
    );
    await act(async () => {
      dryRunBtn?.click();
    });
    await flushPromises();

    expect(service.previewZCodeMigration).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="data-migration-dry-run-table"]')).not.toBeNull();
    expect(
      container.querySelector('[data-testid="data-migration-dry-run-row-sessions"]')?.textContent,
    ).toContain("12");
  });

  it("gates includeApiKeys behind explicit consent dialog before applying migration", async () => {
    const service = createFakeDataPortabilityService();
    const platform = createFakePlatform();

    await act(async () => {
      root.render(
        <PlatformProvider platform={platform}>
          <ZCodeIntlProvider initialLocale="zh-CN">
            <DataMigrationSection dataPortabilityService={service} />
          </ZCodeIntlProvider>
        </PlatformProvider>,
      );
    });
    await flushPromises();

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="data-migration-scan-btn"]')
        ?.click();
    });
    await flushPromises();

    // 默认不勾选 API 密钥；取消供应商模块应自动禁用并取消 API 密钥子项。
    const apiKeysCheckbox = container.querySelector<HTMLButtonElement>(
      '[data-testid="data-migration-include-api-keys"]',
    )!;
    const providersCheckbox = container.querySelector<HTMLButtonElement>(
      '[data-testid="data-migration-module-providers"]',
    )!;
    expect(apiKeysCheckbox.getAttribute("data-state")).toBe("unchecked");

    await act(async () => {
      apiKeysCheckbox.click();
    });
    expect(apiKeysCheckbox.getAttribute("data-state")).toBe("checked");

    await act(async () => {
      providersCheckbox.click();
    });
    expect(apiKeysCheckbox.getAttribute("data-state")).toBe("unchecked");
    expect(apiKeysCheckbox.disabled).toBe(true);

    await act(async () => {
      providersCheckbox.click();
    });
    expect(apiKeysCheckbox.disabled).toBe(false);

    await act(async () => {
      apiKeysCheckbox.click();
    });
    expect(apiKeysCheckbox.getAttribute("data-state")).toBe("checked");

    const applyBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="data-migration-apply-btn"]',
    )!;
    await act(async () => {
      applyBtn.click();
    });
    await flushPromises();

    expect(
      document.querySelector('[data-testid="data-migration-keychain-consent-dialog"]'),
    ).not.toBeNull();
    expect(service.applyZCodeMigration).not.toHaveBeenCalled();

    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="data-migration-keychain-consent-cancel"]')
        ?.click();
    });
    await flushPromises();

    expect(
      document.querySelector('[data-testid="data-migration-keychain-consent-dialog"]'),
    ).toBeNull();
    expect(service.applyZCodeMigration).not.toHaveBeenCalled();

    await act(async () => {
      applyBtn.click();
    });
    await flushPromises();

    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="data-migration-keychain-consent-confirm"]')
        ?.click();
    });
    await flushPromises();

    expect(service.applyZCodeMigration).toHaveBeenCalledTimes(1);
    expect(service.applyZCodeMigration).toHaveBeenCalledWith({
      sourceDir: "/tmp/fake-custom-zcode",
      selection: {
        sessions: true,
        settings: true,
        providers: true,
        includeApiKeys: true,
        agentAssets: true,
        memories: true,
      },
      strategy: "merge",
      keychainConsentConfirmed: true,
    });
    expect(
      container.querySelector('[data-testid="data-migration-snapshot-dir"]')?.textContent,
    ).toContain("/tmp/fake-harnex/v2/backup/pre-import-20261230-110000-000");
    expect(container.querySelector('[data-testid="data-migration-restart-notice"]')).not.toBeNull();
  });

  it("triggers external migration wizard via prop or store requestOnboardingDialog", async () => {
    const service = createFakeDataPortabilityService();
    const platform = createFakePlatform();
    const onOpenWizard = vi.fn();

    await act(async () => {
      root.render(
        <PlatformProvider platform={platform}>
          <ZCodeIntlProvider initialLocale="zh-CN">
            <DataMigrationSection
              dataPortabilityService={service}
              onOpenExternalMigrationWizard={onOpenWizard}
            />
          </ZCodeIntlProvider>
        </PlatformProvider>,
      );
    });
    await flushPromises();

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="data-migration-open-external-wizard-btn"]')
        ?.click();
    });
    expect(onOpenWizard).toHaveBeenCalledTimes(1);

    const requestOnboardingDialog = vi.fn();
    const fakeStore = {
      getState: () => ({ requestOnboardingDialog }),
      subscribe: () => () => {},
    } as unknown as ZCodeStore;

    await act(async () => {
      root.render(
        <StoreContext.Provider value={fakeStore}>
          <PlatformProvider platform={platform}>
            <ZCodeIntlProvider initialLocale="zh-CN">
              <DataMigrationSection dataPortabilityService={service} />
            </ZCodeIntlProvider>
          </PlatformProvider>
        </StoreContext.Provider>,
      );
    });
    await flushPromises();

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="data-migration-open-external-wizard-btn"]')
        ?.click();
    });
    expect(requestOnboardingDialog).toHaveBeenCalledTimes(1);
  });

  it("renders read-only desktop notice when dataPortabilityService is unavailable", async () => {
    const platform = createFakePlatform();
    await act(async () => {
      root.render(
        <PlatformProvider platform={platform}>
          <ZCodeIntlProvider initialLocale="zh-CN">
            <DataMigrationSection />
          </ZCodeIntlProvider>
        </PlatformProvider>,
      );
    });

    expect(container.querySelector('[data-testid="data-migration-desktop-only"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="data-migration-zcode-card"]')).toBeNull();
  });

  it("clears stale Dry Run on edits, supports directory browse, and applies directly without API keys", async () => {
    const service = createFakeDataPortabilityService();
    const platform = createFakePlatform("/tmp/fake-browsed-zcode");

    await act(async () => {
      root.render(
        <PlatformProvider platform={platform}>
          <ZCodeIntlProvider initialLocale="zh-CN">
            <DataMigrationSection dataPortabilityService={service} />
          </ZCodeIntlProvider>
        </PlatformProvider>,
      );
    });
    await flushPromises();

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="data-migration-browse-dir-btn"]')
        ?.click();
    });
    await flushPromises();
    expect(
      container.querySelector<HTMLInputElement>('[data-testid="data-migration-source-dir-input"]')
        ?.value,
    ).toBe("/tmp/fake-browsed-zcode");

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="data-migration-scan-btn"]')
        ?.click();
    });
    await flushPromises();

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="data-migration-dry-run-btn"]')
        ?.click();
    });
    await flushPromises();
    expect(container.querySelector('[data-testid="data-migration-dry-run-panel"]')).not.toBeNull();

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="data-migration-strategy-overwrite"]')
        ?.click();
    });
    expect(container.querySelector('[data-testid="data-migration-dry-run-panel"]')).toBeNull();

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="data-migration-apply-btn"]')
        ?.click();
    });
    await flushPromises();

    expect(
      document.querySelector('[data-testid="data-migration-keychain-consent-dialog"]'),
    ).toBeNull();
    expect(service.applyZCodeMigration).toHaveBeenCalledWith({
      sourceDir: "/tmp/fake-browsed-zcode",
      selection: {
        sessions: true,
        settings: true,
        providers: true,
        includeApiKeys: false,
        agentAssets: true,
        memories: true,
      },
      strategy: "overwrite",
      keychainConsentConfirmed: false,
    });
  });

  it("prevents concurrent directory browse re-entry and ignores stale scan results", async () => {
    let resolveBrowse: (value: string | null) => void = () => {};
    const browsePromise = new Promise<string | null>((resolve) => {
      resolveBrowse = resolve;
    });
    const platform = {
      selectDirectory: vi.fn(() => browsePromise),
    } as unknown as IPlatformService;

    let resolveStaleScan: (value: ZCodeSourceScanResult) => void = () => {};
    const staleScanPromise = new Promise<ZCodeSourceScanResult>((resolve) => {
      resolveStaleScan = resolve;
    });
    const service = createFakeDataPortabilityService();
    const scanMock = vi.mocked(service.scanZCodeSource);
    scanMock.mockImplementationOnce(() => staleScanPromise);

    await act(async () => {
      root.render(
        <PlatformProvider platform={platform}>
          <ZCodeIntlProvider initialLocale="zh-CN">
            <DataMigrationSection dataPortabilityService={service} />
          </ZCodeIntlProvider>
        </PlatformProvider>,
      );
    });
    await flushPromises();

    const browseBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="data-migration-browse-dir-btn"]',
    )!;
    const scanBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="data-migration-scan-btn"]',
    )!;

    await act(async () => {
      browseBtn.click();
      browseBtn.click();
    });
    expect(platform.selectDirectory).toHaveBeenCalledTimes(1);
    expect(browseBtn.disabled).toBe(true);
    expect(scanBtn.disabled).toBe(true);

    await act(async () => {
      resolveBrowse("/tmp/fake-first-dir");
      await browsePromise;
    });
    await flushPromises();
    expect(browseBtn.disabled).toBe(false);

    await act(async () => {
      scanBtn.click();
    });

    // 在过期扫描尚未返回时卸载组件，后续 resolve 不应触发异常或回写状态。
    act(() => {
      root.unmount();
    });
    await act(async () => {
      resolveStaleScan({
        sourceDir: "/tmp/fake-stale-dir",
        hasApiKeys: false,
        warnings: [],
        summary: {
          projectCount: 99,
          sessionCount: 99,
          hasSettings: false,
          settingsFieldCount: 0,
          providerCount: 0,
          apiKeyCount: 0,
          agentAssetCount: 0,
          memoryWorkspaceCount: 0,
        },
      });
      await staleScanPromise;
    });
  });
});
