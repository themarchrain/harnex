// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IDataPortabilityService } from "@zcode/services";
import {
  BACKUP_INVALID_ARCHIVE,
  BACKUP_INVALID_PASSWORD,
  DATA_PORTABILITY_UNSAFE_PATH,
  type BackupArchiveManifest,
  type DataPortabilityLocalSummary,
  type IPlatformService,
} from "@zcode/shared";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { BackupRestoreSection } from "@/settings/BackupRestoreSection.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SAMPLE_SUMMARY: DataPortabilityLocalSummary = {
  projectCount: 4,
  sessionCount: 19,
  hasSettings: true,
  settingsFieldCount: 12,
  providerCount: 3,
  apiKeyCount: 2,
  agentAssetCount: 8,
  memoryWorkspaceCount: 2,
};

const ENCRYPTED_MANIFEST: BackupArchiveManifest = {
  formatVersion: 1,
  app: "harnex",
  appVersion: "0.0.1",
  createdAt: Date.UTC(2026, 11, 29, 10, 0, 0),
  encrypted: true,
  includesApiKeys: true,
  modules: ["sessions", "settings", "providers", "agentAssets", "memories"],
  summary: SAMPLE_SUMMARY,
};

function createTestPlatform(overrides?: {
  selectBackupFile?: () => Promise<string | null>;
  saveBackupFile?: (options: {
    defaultFileName: string;
    encrypted: boolean;
  }) => Promise<string | null>;
  openInEditor?: IPlatformService["openInEditor"];
  openInFileManager?: IPlatformService["openInFileManager"];
}): IPlatformService {
  return {
    selectBackupFile: vi.fn(overrides?.selectBackupFile ?? (async () => null)),
    saveBackupFile: vi.fn(overrides?.saveBackupFile ?? (async () => null)),
    ...(overrides?.openInEditor ? { openInEditor: overrides.openInEditor } : {}),
    ...(overrides?.openInFileManager ? { openInFileManager: overrides.openInFileManager } : {}),
  } as unknown as IPlatformService;
}

function createFakeService(
  overrides: Partial<IDataPortabilityService> = {},
): IDataPortabilityService {
  return {
    getLocalSummary: vi.fn(async () => SAMPLE_SUMMARY),
    exportBackup: vi.fn(async (request) => {
      const encrypted = request.encrypt === true;
      return {
        outputPath: request.outputPath,
        byteSize: 4096,
        encrypted,
        manifest: {
          ...ENCRYPTED_MANIFEST,
          encrypted,
          includesApiKeys: request.selection.includeApiKeys,
        },
      };
    }),
    inspectBackup: vi.fn(async () => ({
      status: "ready" as const,
      encrypted: false,
      manifest: {
        ...ENCRYPTED_MANIFEST,
        encrypted: false,
        includesApiKeys: false,
      },
    })),
    previewBackupRestore: vi.fn(async (request) => ({
      strategy: request.strategy,
      modules: [
        {
          moduleId: "sessions",
          willAdd: 5,
          willSkip: 14,
          willOverwrite: 0,
          note: "Incremental merge",
        },
        {
          moduleId: "providers",
          willAdd: 1,
          willSkip: 2,
          willOverwrite: 0,
          includesApiKeys: request.selection.includeApiKeys,
          apiKeyAddCount: request.selection.includeApiKeys ? 1 : 0,
          apiKeySkipCount: request.selection.includeApiKeys ? 1 : 0,
          apiKeyOverwriteCount: 0,
        },
      ],
      warnings: [],
    })),
    applyBackupRestore: vi.fn(async () => ({
      snapshotDir: "/sandbox/.harnex/v2/backup/pre-import-20261229-120000-000",
      modules: [{ moduleId: "sessions", willAdd: 5, willSkip: 14, willOverwrite: 0 }],
      warnings: [],
      restartRecommended: true,
    })),
    detectZCodeSource: vi.fn(),
    scanZCodeSource: vi.fn(),
    previewZCodeMigration: vi.fn(),
    applyZCodeMigration: vi.fn(),
    ...overrides,
  };
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("BackupRestoreSection", () => {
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
  });

  async function renderSection(service?: IDataPortabilityService, platform?: IPlatformService) {
    await act(async () => {
      root.render(
        <TooltipProvider>
          <PlatformProvider platform={platform ?? createTestPlatform()}>
            <ZCodeIntlProvider initialLocale="zh-CN">
              <BackupRestoreSection dataPortabilityService={service} />
            </ZCodeIntlProvider>
          </PlatformProvider>
        </TooltipProvider>,
      );
      await flushMicrotasks();
    });
  }

  it("renders unavailable notice without duplicate heading when dataPortabilityService is missing", async () => {
    await renderSection(undefined);
    expect(container.querySelector('[data-testid="backup-restore-unavailable"]')).not.toBeNull();
    expect(container.querySelector("h2")).toBeNull();
  });

  it("omits internal heading and renders labeled refresh button with spinning RefreshCw on export card", async () => {
    vi.useFakeTimers();
    try {
      const service = createFakeService();
      await renderSection(service);
      expect(container.querySelector("h2")).toBeNull();
      const refreshButton = container.querySelector(
        '[data-testid="backup-export-refresh"]',
      ) as HTMLButtonElement;
      expect(refreshButton.textContent).toContain("刷新概要");
      expect(container.querySelector('[data-testid="backup-export-format-hint"]')).not.toBeNull();

      await act(async () => {
        refreshButton.click();
        await flushMicrotasks();
      });
      const icon = refreshButton.querySelector("svg.lucide-refresh-cw");
      expect(refreshButton.disabled).toBe(true);
      expect(icon?.classList.contains("animate-spin")).toBe(true);

      await act(async () => {
        vi.advanceTimersByTime(350);
      });
      expect(refreshButton.disabled).toBe(false);
      expect(icon?.classList.contains("animate-spin")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows concrete invalidArchive message returned by inspectBackup", async () => {
    const reason = "Refusing symlink entry in zip archive: skills/bad";
    const service = createFakeService({
      inspectBackup: vi.fn(async () => ({
        status: "invalidArchive" as const,
        encrypted: false,
        errorCode: BACKUP_INVALID_ARCHIVE,
        message: reason,
      })),
    });
    const platform = createTestPlatform({
      selectBackupFile: async () => "/sandbox/bad.zip",
    });
    await renderSection(service, platform);

    await act(async () => {
      (
        container.querySelector('[data-testid="backup-restore-select-file"]') as HTMLButtonElement
      ).click();
      await flushMicrotasks();
    });
    expect(
      container.querySelector('[data-testid="backup-restore-invalid-archive"]')?.textContent,
    ).toContain(reason);
  });

  it("shows concrete summaryError details and export result warnings", async () => {
    const summaryFailure = "Permission denied reading /sandbox/.harnex/settings.json";
    const exportWarning = "Skipped dangling symlink skills/broken -> /missing/target";
    const service = createFakeService({
      getLocalSummary: vi.fn(async () => {
        throw new Error(summaryFailure);
      }),
      exportBackup: vi.fn(async (request) => ({
        outputPath: request.outputPath,
        byteSize: 2048,
        encrypted: false,
        manifest: {
          ...ENCRYPTED_MANIFEST,
          encrypted: false,
          includesApiKeys: false,
        },
        warnings: [exportWarning],
      })),
    });
    const platform = createTestPlatform({
      saveBackupFile: async () => "/sandbox/out-with-warnings.zip",
    });
    await renderSection(service, platform);

    expect(
      container.querySelector('[data-testid="backup-export-summary-error"]')?.textContent,
    ).toContain(summaryFailure);

    await act(async () => {
      (
        container.querySelector('[data-testid="backup-export-submit"]') as HTMLButtonElement
      ).click();
      await flushMicrotasks();
    });
    expect(
      container.querySelector('[data-testid="backup-export-result-warnings"]')?.textContent,
    ).toContain("跳过 1 个失效链接");
    expect(
      container.querySelector('[data-testid="backup-export-result-warnings-body"]'),
    ).toBeNull();
    await act(async () => {
      (
        container.querySelector(
          '[data-testid="backup-export-result-warnings-toggle"]',
        ) as HTMLButtonElement
      ).click();
      await flushMicrotasks();
    });
    const exportWarnBody = container.querySelector(
      '[data-testid="backup-export-result-warnings-body"]',
    );
    expect(exportWarnBody?.className).toContain("max-h-60");
    expect(exportWarnBody?.className).toContain("overflow-y-auto");
    expect(exportWarnBody?.textContent).toContain("skills/broken");
  });

  it("surfaces concrete DATA_PORTABILITY_UNSAFE_PATH messages and renders grouped restore warnings with nested scroll", async () => {
    const unsafeDetail = "Unsafe path rejected: /sandbox/.harnex/skills/loop";
    const symlinkWarningA =
      'Materialized symlink "skills/shared/SKILL.md" from target "/ext/shared/SKILL.md"';
    const symlinkWarningB =
      'Materialized symlink "skills/shared/guide.md" from target "/ext/shared/guide.md"';
    const service = createFakeService({
      exportBackup: vi.fn(async () => {
        throw Object.assign(new Error(unsafeDetail), { code: DATA_PORTABILITY_UNSAFE_PATH });
      }),
      previewBackupRestore: vi.fn(async (request) => ({
        strategy: request.strategy,
        modules: [{ moduleId: "agentAssets", willAdd: 2, willSkip: 0, willOverwrite: 0 }],
        warnings: [symlinkWarningA, symlinkWarningB],
      })),
      applyBackupRestore: vi.fn(async () => ({
        snapshotDir: "/sandbox/.harnex/v2/backup/pre-import-20261230-120000-000",
        modules: [{ moduleId: "agentAssets", willAdd: 2, willSkip: 0, willOverwrite: 0 }],
        warnings: [symlinkWarningA, symlinkWarningB],
        restartRecommended: false,
      })),
    });
    const platform = createTestPlatform({
      saveBackupFile: async () => "/sandbox/out.zip",
      selectBackupFile: async () => "/sandbox/in.zip",
    });
    await renderSection(service, platform);

    await act(async () => {
      (
        container.querySelector('[data-testid="backup-export-submit"]') as HTMLButtonElement
      ).click();
      await flushMicrotasks();
    });
    expect(container.querySelector('[data-testid="backup-export-error"]')?.textContent).toContain(
      unsafeDetail,
    );

    await act(async () => {
      (
        container.querySelector('[data-testid="backup-restore-select-file"]') as HTMLButtonElement
      ).click();
      await flushMicrotasks();
    });
    await act(async () => {
      (
        container.querySelector(
          '[data-testid="backup-restore-dry-run-button"]',
        ) as HTMLButtonElement
      ).click();
      await flushMicrotasks();
    });
    const dryRunWarn = container.querySelector('[data-testid="backup-restore-dry-run-warnings"]');
    expect(dryRunWarn?.textContent).toContain("已实体化 1 个符号链接目录（共 2 个文件）");
    expect(
      container.querySelector('[data-testid="backup-restore-dry-run-warnings-body"]'),
    ).toBeNull();
    await act(async () => {
      (
        container.querySelector(
          '[data-testid="backup-restore-dry-run-warnings-toggle"]',
        ) as HTMLButtonElement
      ).click();
      await flushMicrotasks();
    });
    const group0 = container.querySelector(
      '[data-testid="backup-restore-dry-run-warnings-group-0"]',
    );
    expect(group0?.className).toContain("shrink-0");
    await act(async () => {
      (
        container.querySelector(
          '[data-testid="backup-restore-dry-run-warnings-group-toggle-0"]',
        ) as HTMLButtonElement
      ).click();
      await flushMicrotasks();
    });
    const groupFiles = container.querySelector(
      '[data-testid="backup-restore-dry-run-warnings-group-files-0"]',
    );
    expect(groupFiles?.className).toContain("max-h-40");
    expect(groupFiles?.className).toContain("overflow-y-auto");
    expect(groupFiles?.textContent).toContain("skills/shared/SKILL.md");
    expect(groupFiles?.textContent).toContain("skills/shared/guide.md");

    await act(async () => {
      (
        container.querySelector('[data-testid="backup-restore-apply-button"]') as HTMLButtonElement
      ).click();
      await flushMicrotasks();
    });
    expect(
      container.querySelector('[data-testid="backup-restore-receipt-warnings"]')?.textContent,
    ).toContain("已实体化 1 个符号链接目录（共 2 个文件）");
  });

  it("decouples includeApiKeys from encryption toggle and keeps plaintext warning visible when unencrypted", async () => {
    const service = createFakeService();
    const saveBackupFile = vi
      .fn<(options: { defaultFileName: string; encrypted: boolean }) => Promise<string | null>>()
      .mockResolvedValue("/sandbox/plain-with-keys.zip");
    const platform = createTestPlatform({ saveBackupFile });
    await renderSection(service, platform);

    const providersCheckbox = container.querySelector(
      '[data-testid="backup-export-module-providers"]',
    ) as HTMLButtonElement;
    const apiKeysCheckbox = container.querySelector(
      '[data-testid="backup-export-include-api-keys"]',
    ) as HTMLButtonElement;
    const encryptCheckbox = container.querySelector(
      '[data-testid="backup-export-encrypt-toggle"]',
    ) as HTMLButtonElement;
    const exportButton = container.querySelector(
      '[data-testid="backup-export-submit"]',
    ) as HTMLButtonElement;

    expect(providersCheckbox.getAttribute("aria-checked")).toBe("true");
    expect(apiKeysCheckbox.getAttribute("aria-checked")).toBe("false");
    expect(encryptCheckbox.getAttribute("aria-checked")).toBe("false");
    expect(
      container.querySelector('[data-testid="backup-export-plaintext-warning"]'),
    ).not.toBeNull();
    expect(container.querySelector('[data-testid="backup-export-password-box"]')).toBeNull();
    expect(exportButton.textContent).toContain("导出备份 ZIP");

    // Checking includeApiKeys alone must NOT force encryption or show password inputs.
    await act(async () => {
      apiKeysCheckbox.click();
      await flushMicrotasks();
    });
    expect(apiKeysCheckbox.getAttribute("aria-checked")).toBe("true");
    expect(encryptCheckbox.getAttribute("aria-checked")).toBe("false");
    expect(container.querySelector('[data-testid="backup-export-password-box"]')).toBeNull();
    expect(
      container.querySelector('[data-testid="backup-export-plaintext-warning"]'),
    ).not.toBeNull();
    expect(exportButton.disabled).toBe(false);

    await act(async () => {
      exportButton.click();
      await flushMicrotasks();
    });
    expect(saveBackupFile).toHaveBeenCalledWith(expect.objectContaining({ encrypted: false }));
    expect(service.exportBackup).toHaveBeenCalledWith(
      expect.objectContaining({
        outputPath: "/sandbox/plain-with-keys.zip",
        encrypt: false,
        selection: expect.objectContaining({ includeApiKeys: true }),
      }),
    );

    // Unchecking providers still disables and clears includeApiKeys.
    await act(async () => {
      providersCheckbox.click();
      await flushMicrotasks();
    });
    expect(providersCheckbox.getAttribute("aria-checked")).toBe("false");
    expect(apiKeysCheckbox.getAttribute("aria-checked")).toBe("false");
    expect(apiKeysCheckbox.disabled).toBe(true);
  });

  it("validates encryption password independently of includeApiKeys and invokes saveBackupFile then exportBackup", async () => {
    const service = createFakeService();
    const saveBackupFile = vi
      .fn<(options: { defaultFileName: string; encrypted: boolean }) => Promise<string | null>>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce("/sandbox/out.harnex-backup");
    const platform = createTestPlatform({ saveBackupFile });
    await renderSection(service, platform);

    const encryptCheckbox = container.querySelector(
      '[data-testid="backup-export-encrypt-toggle"]',
    ) as HTMLButtonElement;
    const exportButton = container.querySelector(
      '[data-testid="backup-export-submit"]',
    ) as HTMLButtonElement;

    await act(async () => {
      encryptCheckbox.click();
      await flushMicrotasks();
    });
    expect(container.querySelector('[data-testid="backup-export-plaintext-warning"]')).toBeNull();
    expect(container.querySelector('[data-testid="backup-export-password-box"]')).not.toBeNull();
    expect(exportButton.textContent).toContain("导出加密备份");
    expect(exportButton.disabled).toBe(true);

    const pwdInput = container.querySelector(
      '[data-testid="backup-export-password"]',
    ) as HTMLInputElement;
    const confirmInput = container.querySelector(
      '[data-testid="backup-export-password-confirm"]',
    ) as HTMLInputElement;

    await act(async () => {
      setInputValue(pwdInput, "short7");
      setInputValue(confirmInput, "short7");
      await flushMicrotasks();
    });
    expect(exportButton.disabled).toBe(true);

    await act(async () => {
      setInputValue(pwdInput, "strong-pass-1");
      setInputValue(confirmInput, "mismatch-pass");
      await flushMicrotasks();
    });
    expect(exportButton.disabled).toBe(true);

    await act(async () => {
      setInputValue(confirmInput, "strong-pass-1");
      await flushMicrotasks();
    });
    expect(exportButton.disabled).toBe(false);

    // First click cancelled in native dialog -> exportBackup must not run.
    await act(async () => {
      exportButton.click();
      await flushMicrotasks();
    });
    expect(saveBackupFile).toHaveBeenCalledTimes(1);
    expect(service.exportBackup).not.toHaveBeenCalled();

    // Second click returns a path -> exportBackup runs and clears password fields.
    await act(async () => {
      exportButton.click();
      await flushMicrotasks();
    });
    expect(saveBackupFile).toHaveBeenCalledTimes(2);
    expect(saveBackupFile).toHaveBeenLastCalledWith(expect.objectContaining({ encrypted: true }));
    expect(service.exportBackup).toHaveBeenCalledTimes(1);
    expect(service.exportBackup).toHaveBeenCalledWith(
      expect.objectContaining({
        outputPath: "/sandbox/out.harnex-backup",
        encrypt: true,
        password: "strong-pass-1",
        selection: expect.objectContaining({ includeApiKeys: false }),
      }),
    );
    expect(container.querySelector('[data-testid="backup-export-result"]')).not.toBeNull();
    expect(pwdInput.value).toBe("");
    expect(confirmInput.value).toBe("");
  });

  it("renders Open location button only when reveal is available and handles click and errors safely", async () => {
    const service = createFakeService();
    const saveBackupFile = async () => "/sandbox/exports/backup-20261231.zip";
    const openInEditor = vi
      .fn<IPlatformService["openInEditor"]>()
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: false, error: "failed" });
    const platform = createTestPlatform({ saveBackupFile, openInEditor });
    const originalUserAgent = navigator.userAgent;

    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)",
      configurable: true,
    });
    try {
      // Without reveal capability on platform stub, button is omitted.
      await renderSection(service, createTestPlatform({ saveBackupFile }));
      await act(async () => {
        (
          container.querySelector('[data-testid="backup-export-submit"]') as HTMLButtonElement
        ).click();
        await flushMicrotasks();
      });
      expect(container.querySelector('[data-testid="backup-export-result"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="backup-export-reveal"]')).toBeNull();

      // With reveal capability, clicking invokes openInEditor with outputPath.
      await renderSection(service, platform);
      await act(async () => {
        (
          container.querySelector('[data-testid="backup-export-submit"]') as HTMLButtonElement
        ).click();
        await flushMicrotasks();
      });
      const revealButton = container.querySelector(
        '[data-testid="backup-export-reveal"]',
      ) as HTMLButtonElement;
      expect(revealButton).not.toBeNull();
      expect(revealButton.textContent).toContain("打开所在位置");

      await act(async () => {
        revealButton.click();
        await flushMicrotasks();
      });
      expect(openInEditor).toHaveBeenCalledWith("finder", "/sandbox/exports/backup-20261231.zip", {
        pathKind: "file",
      });
      expect(container.querySelector('[data-testid="backup-export-reveal-error"]')).toBeNull();

      await act(async () => {
        revealButton.click();
        await flushMicrotasks();
      });
      expect(container.querySelector('[data-testid="backup-export-reveal-error"]')).not.toBeNull();
    } finally {
      Object.defineProperty(navigator, "userAgent", {
        value: originalUserAgent,
        configurable: true,
      });
    }
  });

  it("shows API key restore option for unencrypted zips with keys and hides it for encrypted backups without keys", async () => {
    const plainWithKeysService = createFakeService({
      inspectBackup: vi.fn(async () => ({
        status: "ready" as const,
        encrypted: false,
        manifest: {
          ...ENCRYPTED_MANIFEST,
          encrypted: false,
          includesApiKeys: true,
        },
      })),
    });
    await renderSection(
      plainWithKeysService,
      createTestPlatform({ selectBackupFile: async () => "/sandbox/plain-keys.zip" }),
    );
    await act(async () => {
      (
        container.querySelector('[data-testid="backup-restore-select-file"]') as HTMLButtonElement
      ).click();
      await flushMicrotasks();
    });
    const plainKeysRow = container.querySelector(
      '[data-testid="backup-restore-include-api-keys"]',
    ) as HTMLButtonElement;
    expect(plainKeysRow).not.toBeNull();
    expect(plainKeysRow.getAttribute("aria-checked")).toBe("true");

    const encryptedNoKeysService = createFakeService({
      inspectBackup: vi.fn(async ({ password }: { archivePath: string; password?: string }) =>
        password
          ? {
              status: "ready" as const,
              encrypted: true,
              manifest: {
                ...ENCRYPTED_MANIFEST,
                encrypted: true,
                includesApiKeys: false,
              },
            }
          : { status: "passwordRequired" as const, encrypted: true as const },
      ),
    });
    await renderSection(
      encryptedNoKeysService,
      createTestPlatform({ selectBackupFile: async () => "/sandbox/enc-no-keys.harnex-backup" }),
    );
    await act(async () => {
      (
        container.querySelector('[data-testid="backup-restore-select-file"]') as HTMLButtonElement
      ).click();
      await flushMicrotasks();
    });
    const pwdInput = container.querySelector(
      '[data-testid="backup-restore-password"]',
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(pwdInput, "valid-pass-1");
      await flushMicrotasks();
    });
    await act(async () => {
      (
        container.querySelector('[data-testid="backup-restore-unlock-submit"]') as HTMLButtonElement
      ).click();
      await flushMicrotasks();
    });
    expect(container.querySelector('[data-testid="backup-restore-include-api-keys"]')).toBeNull();
  });

  it("handles encrypted restore unlock flow, dry run table, strategy invalidation, and apply receipt", async () => {
    const inspectBackup = vi.fn(
      async ({ password }: { archivePath: string; password?: string }) => {
        if (!password) {
          return { status: "passwordRequired" as const, encrypted: true as const };
        }
        if (password !== "correct-pass-9") {
          return {
            status: "invalidPassword" as const,
            encrypted: true as const,
            errorCode: BACKUP_INVALID_PASSWORD,
            message: "Invalid backup password",
          };
        }
        return {
          status: "ready" as const,
          encrypted: true,
          manifest: ENCRYPTED_MANIFEST,
        };
      },
    );
    const service = createFakeService({ inspectBackup });
    const platform = createTestPlatform({
      selectBackupFile: async () => "/sandbox/backup.harnex-backup",
    });
    await renderSection(service, platform);

    const selectButton = container.querySelector(
      '[data-testid="backup-restore-select-file"]',
    ) as HTMLButtonElement;
    await act(async () => {
      selectButton.click();
      await flushMicrotasks();
    });

    expect(container.querySelector('[data-testid="backup-restore-password-form"]')).not.toBeNull();
    const pwdInput = container.querySelector(
      '[data-testid="backup-restore-password"]',
    ) as HTMLInputElement;
    const unlockButton = container.querySelector(
      '[data-testid="backup-restore-unlock-submit"]',
    ) as HTMLButtonElement;

    await act(async () => {
      setInputValue(pwdInput, "wrong-pass-0");
      await flushMicrotasks();
    });
    await act(async () => {
      unlockButton.click();
      await flushMicrotasks();
    });
    expect(container.querySelector('[data-testid="backup-restore-password-error"]')).not.toBeNull();

    await act(async () => {
      setInputValue(pwdInput, "correct-pass-9");
      await flushMicrotasks();
    });
    await act(async () => {
      unlockButton.click();
      await flushMicrotasks();
    });

    expect(container.querySelector('[data-testid="backup-restore-password-form"]')).toBeNull();
    expect(
      container.querySelector('[data-testid="backup-restore-include-api-keys"]'),
    ).not.toBeNull();

    const dryRunButton = container.querySelector(
      '[data-testid="backup-restore-dry-run-button"]',
    ) as HTMLButtonElement;
    await act(async () => {
      dryRunButton.click();
      await flushMicrotasks();
    });
    const dryRunBox = container.querySelector('[data-testid="backup-restore-dry-run"]');
    expect(dryRunBox).not.toBeNull();
    expect(dryRunBox?.textContent).toContain("+5");

    // Switching strategy clears the stale dry run table.
    const overwriteRadio = container.querySelector(
      '[data-testid="backup-restore-strategy-overwrite"]',
    ) as HTMLInputElement;
    await act(async () => {
      overwriteRadio.click();
      await flushMicrotasks();
    });
    expect(container.querySelector('[data-testid="backup-restore-dry-run"]')).toBeNull();

    const applyButton = container.querySelector(
      '[data-testid="backup-restore-apply-button"]',
    ) as HTMLButtonElement;
    await act(async () => {
      applyButton.click();
      await flushMicrotasks();
    });

    expect(service.applyBackupRestore).toHaveBeenCalledWith(
      expect.objectContaining({
        archivePath: "/sandbox/backup.harnex-backup",
        password: "correct-pass-9",
        strategy: "overwrite",
      }),
    );
    expect(
      container.querySelector('[data-testid="backup-restore-receipt-snapshot-dir"]')?.textContent,
    ).toBe("/sandbox/.harnex/v2/backup/pre-import-20261229-120000-000");
    expect(
      container.querySelector('[data-testid="backup-restore-receipt-restart-hint"]'),
    ).not.toBeNull();
    expect(applyButton.disabled).toBe(true);

    // After applying an encrypted archive, password is cleared and re-unlock form is shown.
    expect(container.querySelector('[data-testid="backup-restore-reunlock-form"]')).not.toBeNull();
    const reunlockInput = container.querySelector(
      '[data-testid="backup-restore-password"]',
    ) as HTMLInputElement;
    const reunlockSubmit = container.querySelector(
      '[data-testid="backup-restore-unlock-submit"]',
    ) as HTMLButtonElement;

    await act(async () => {
      setInputValue(reunlockInput, "wrong-again");
      await flushMicrotasks();
    });
    await act(async () => {
      reunlockSubmit.click();
      await flushMicrotasks();
    });
    expect(container.querySelector('[data-testid="backup-restore-password-error"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="backup-restore-receipt"]')).not.toBeNull();
    expect(applyButton.disabled).toBe(true);

    await act(async () => {
      setInputValue(reunlockInput, "correct-pass-9");
      await flushMicrotasks();
    });
    await act(async () => {
      reunlockSubmit.click();
      await flushMicrotasks();
    });
    expect(container.querySelector('[data-testid="backup-restore-reunlock-form"]')).toBeNull();
    expect(container.querySelector('[data-testid="backup-restore-receipt"]')).not.toBeNull();
    expect(applyButton.disabled).toBe(false);
  });
});
