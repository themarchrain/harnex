// @vitest-environment jsdom
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IPlatformService } from "@zcode/shared";
import { DataSyncSection } from "@/data-sync/ui/DataSyncSection.js";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import zhCN from "@/i18n/locales/zh-CN.js";
import {
  getOnboardingStepMessageKey,
  OnboardingWizardFooter,
  OnboardingWizardSidebar,
  type OnboardingWizardStep,
} from "@/onboarding/OnboardingDialogParts.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const EXPECTED_WIZARD_STEPS: Array<{
  step: OnboardingWizardStep;
  messageKey: string;
  label: string;
}> = [
  { step: "session", messageKey: "session", label: zhCN["onboarding.step.session"] },
  { step: "mcp-import", messageKey: "mcpImport", label: zhCN["onboarding.step.mcpImport"] },
  {
    step: "commands-import",
    messageKey: "commandsImport",
    label: zhCN["onboarding.step.commandsImport"],
  },
  { step: "agents-file", messageKey: "agentsFile", label: zhCN["onboarding.step.agentsFile"] },
  { step: "migration", messageKey: "migration", label: zhCN["onboarding.step.migration"] },
];

function createTestPlatform(): IPlatformService {
  return {
    selectDirectory: vi.fn(async () => null),
    selectFile: vi.fn(async () => null),
    selectBackupFile: vi.fn(async () => null),
    saveBackupFile: vi.fn(async () => null),
    onRemoteConnectionLog: () => () => {},
    onRemoteSessionClosed: () => () => {},
    connectRemote: vi.fn(async () => ({ success: false, error: "unsupported" })),
    disposeRemoteSession: vi.fn(async () => {}),
    isDockerAvailable: vi.fn(async () => false),
    listWSLDistros: vi.fn(async () => []),
    listDockerContainers: vi.fn(async () => []),
    listSSHConfigAliases: vi.fn(async () => []),
    openExternal: vi.fn(),
    onPaymentCallback: () => () => {},
    notifyRendererReady: vi.fn(),
    onFocusTab: () => () => {},
    onNewTab: () => () => {},
    onWindowFullscreenChanged: () => () => {},
    onUpdateReady: () => () => {},
    onUpdateCheckResult: () => () => {},
    downloadUpdate: vi.fn(async () => {}),
    cancelUpdateDownload: vi.fn(async () => {}),
    acknowledgePostUpdateReleaseNotes: vi.fn(async () => {}),
    quitAndInstallUpdate: vi.fn(async () => {}),
    getInstalledEditors: vi.fn(async () => []),
    openInEditor: vi.fn(async () => {}),
  } as unknown as IPlatformService;
}

describe("DataSyncSection and onboarding wizard cleanup", () => {
  let sandboxDir = "";
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    sandboxDir = mkdtempSync(join(tmpdir(), "harnex-migration-cleanup-"));
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    if (sandboxDir) {
      rmSync(sandboxDir, { recursive: true, force: true });
      sandboxDir = "";
    }
  });

  it("renders DataSyncSection without the removed migration action button", async () => {
    const platform = createTestPlatform();
    await act(async () => {
      root.render(
        <PlatformProvider platform={platform}>
          <ZCodeIntlProvider initialLocale="zh-CN">
            <DataSyncSection snapshot={null} />
          </ZCodeIntlProvider>
        </PlatformProvider>,
      );
    });

    expect(container.querySelector('[data-testid="remote-sync-section"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="remote-sync-description"]')).not.toBeNull();
    expect(container.querySelector("h2")?.textContent).toBe(zhCN["remoteSync.title"]);
    expect(container.querySelector('[data-testid="remote-sync-list-actions"]')).toBeNull();
    expect(container.querySelector('[data-testid="remote-sync-migrate"]')).toBeNull();
    expect(container.textContent).not.toContain(zhCN["remoteSync.action.migrate"]);
  });

  it("renders exactly 5 sequential wizard steps without skills-import", async () => {
    await act(async () => {
      root.render(
        <ZCodeIntlProvider initialLocale="zh-CN">
          <OnboardingWizardSidebar currentStep="session" />
        </ZCodeIntlProvider>,
      );
    });

    const stepBadges = [...container.querySelectorAll("aside div.font-mono")].map((element) =>
      element.textContent?.trim(),
    );
    const stepLabels = [...container.querySelectorAll("aside div.min-w-0 > div")].map((element) =>
      element.textContent?.trim(),
    );

    expect(stepBadges).toEqual(["1", "2", "3", "4", "5"]);
    expect(stepLabels).toEqual(EXPECTED_WIZARD_STEPS.map((entry) => entry.label));
    expect(stepLabels).not.toContain(zhCN["onboarding.step.skillsImport"]);
    expect(container.innerHTML).not.toContain("skills-import");
  });

  it("maps the 5 remaining wizard steps and keeps external import footer actions", async () => {
    for (const entry of EXPECTED_WIZARD_STEPS) {
      expect(getOnboardingStepMessageKey(entry.step)).toBe(entry.messageKey);
    }

    for (const externalStep of ["mcp-import", "commands-import"] as const) {
      await act(async () => {
        root.render(
          <ZCodeIntlProvider initialLocale="zh-CN">
            <OnboardingWizardFooter
              currentStep={externalStep}
              selectedWorkspaceCount={0}
              settingsTaskCount={0}
              finishRunning={false}
              finishReady={false}
              onCancelFirstStep={vi.fn()}
              onBackStep={vi.fn()}
              onNextStep={vi.fn()}
              onBeginMigration={vi.fn()}
              onFinish={vi.fn()}
            />
          </ZCodeIntlProvider>,
        );
      });

      const buttonLabels = [...container.querySelectorAll("button")].map((button) =>
        button.textContent?.trim(),
      );
      expect(buttonLabels).toEqual([zhCN["common.back"], zhCN["onboarding.action.continue"]]);
    }
  });
});
