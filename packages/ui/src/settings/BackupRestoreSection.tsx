import { useCallback, useEffect, useRef, useState } from "react";
import { Archive, LoaderCircle, ShieldAlert } from "lucide-react";
import type { IDataPortabilityService } from "@zcode/services";
import {
  DATA_PORTABILITY_MODULE_IDS,
  normalizeDataPortabilitySelection,
  type BackupArchiveManifest,
  type BackupExportResult,
  type DataPortabilityApplyResult,
  type DataPortabilityConflictStrategy,
  type DataPortabilityDryRunReport,
  type DataPortabilityLocalSummary,
  type DataPortabilityModuleSelection,
} from "@zcode/shared";
import { Alert, AlertDescription } from "@/components/ui/alert.js";
import { Button } from "@/components/ui/button.js";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useOptionalServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { getContainingDirectoryPath } from "@/lib/path.js";
import { getSystemFileLocatorEditorId } from "@/workspace-file-tree/helpers.js";
import {
  ApiKeySubRow,
  BackupExportCard,
  DEFAULT_EXPORT_SELECTION,
  DryRunPreviewBox,
  EMPTY_SELECTION,
  MIN_PASSWORD_LENGTH,
  ModuleCheckboxRow,
  RestorePasswordForm,
  RestoreReceiptAlert,
  buildDefaultFileName,
  buildInitialRestoreSelection,
  formatArchiveDate,
  formatModuleCount,
  formatPortabilityError,
  getFileName,
  hasAnyModule,
} from "@/settings/BackupRestoreParts.js";

type InspectState =
  | "idle"
  | "inspecting"
  | "passwordRequired"
  | "invalidPassword"
  | "invalidArchive"
  | "ready";

export interface BackupRestoreSectionProps {
  /** 可选注入，便于测试直接传入 fake 服务；未传时从 useOptionalServices() 读取。 */
  dataPortabilityService?: IDataPortabilityService;
}

export function BackupRestoreSection(props: BackupRestoreSectionProps) {
  const { intl, locale } = useZCodeIntl();
  const services = useOptionalServices();
  const platform = useOptionalPlatform();
  const service = props.dataPortabilityService ?? services?.dataPortabilityService;

  const mountedRef = useRef(true);
  const summarySeqRef = useRef(0);
  const inspectSeqRef = useRef(0);

  const [summary, setSummary] = useState<DataPortabilityLocalSummary | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState<string | null>(null);

  const [exportSelection, setExportSelection] =
    useState<DataPortabilityModuleSelection>(DEFAULT_EXPORT_SELECTION);
  const [exportEncrypt, setExportEncrypt] = useState(false);
  const [exportPassword, setExportPassword] = useState("");
  const [exportPasswordConfirm, setExportPasswordConfirm] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportResult, setExportResult] = useState<BackupExportResult | null>(null);
  const [revealError, setRevealError] = useState<string | null>(null);

  const [archivePath, setArchivePath] = useState<string | null>(null);
  const [inspectState, setInspectState] = useState<InspectState>("idle");
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [restorePassword, setRestorePassword] = useState("");
  const [manifest, setManifest] = useState<BackupArchiveManifest | null>(null);
  const [encrypted, setEncrypted] = useState(false);
  const [restoreSelection, setRestoreSelection] =
    useState<DataPortabilityModuleSelection>(EMPTY_SELECTION);
  const [strategy, setStrategy] = useState<DataPortabilityConflictStrategy>("merge");
  const [dryRunReport, setDryRunReport] = useState<DataPortabilityDryRunReport | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [applyResult, setApplyResult] = useState<DataPortabilityApplyResult | null>(null);
  const [needsReunlock, setNeedsReunlock] = useState(false);
  const [reunlocking, setReunlocking] = useState(false);
  const [reunlockError, setReunlockError] = useState<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadSummary = useCallback(async () => {
    if (!service) return;
    const seq = ++summarySeqRef.current;
    setSummaryLoading(true);
    setSummaryError(null);
    try {
      const next = await service.getLocalSummary();
      if (mountedRef.current && summarySeqRef.current === seq) setSummary(next);
    } catch (error) {
      if (mountedRef.current && summarySeqRef.current === seq) {
        setSummaryError(formatPortabilityError(intl, error));
      }
    } finally {
      if (mountedRef.current && summarySeqRef.current === seq) setSummaryLoading(false);
    }
  }, [intl, service]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const updateExportSelection = useCallback((patch: Partial<DataPortabilityModuleSelection>) => {
    setExportResult(null);
    setExportError(null);
    setRevealError(null);
    setExportSelection((prev) => normalizeDataPortabilitySelection({ ...prev, ...patch }));
  }, []);

  const handleExportEncryptChange = useCallback((checked: boolean) => {
    setExportResult(null);
    setExportError(null);
    setRevealError(null);
    setExportEncrypt(checked);
    if (!checked) {
      setExportPassword("");
      setExportPasswordConfirm("");
    }
  }, []);

  const locatorId = getSystemFileLocatorEditorId();
  const canRevealExport = Boolean(
    (locatorId && typeof platform?.openInEditor === "function") ||
    typeof platform?.openInFileManager === "function",
  );

  const handleRevealExport = useCallback(
    async (outputPath: string) => {
      if (!platform) return;
      setRevealError(null);
      try {
        const currentLocator = getSystemFileLocatorEditorId();
        const result =
          currentLocator && typeof platform.openInEditor === "function"
            ? await platform.openInEditor(currentLocator, outputPath, { pathKind: "file" })
            : typeof platform.openInFileManager === "function"
              ? await platform.openInFileManager(
                  getContainingDirectoryPath(outputPath) ?? outputPath,
                )
              : { success: false, error: "unsupported" };
        if (mountedRef.current && !result?.success) {
          setRevealError(intl.formatMessage({ id: "settings.backupRestore.export.revealFailed" }));
        }
      } catch {
        if (mountedRef.current) {
          setRevealError(intl.formatMessage({ id: "settings.backupRestore.export.revealFailed" }));
        }
      }
    },
    [intl, platform],
  );

  const exportPasswordValid =
    !exportEncrypt ||
    (exportPassword.length >= MIN_PASSWORD_LENGTH &&
      exportPassword.trim().length > 0 &&
      exportPassword === exportPasswordConfirm);
  const canExport =
    Boolean(service && platform?.saveBackupFile) &&
    !exporting &&
    hasAnyModule(exportSelection) &&
    exportPasswordValid;

  const handleExport = useCallback(async () => {
    if (!service || !platform?.saveBackupFile || !canExport) return;
    setExportError(null);
    setExportResult(null);
    setRevealError(null);
    const normalized = normalizeDataPortabilitySelection(exportSelection);
    const selectedPath = await platform.saveBackupFile({
      defaultFileName: buildDefaultFileName(exportEncrypt),
      encrypted: exportEncrypt,
    });
    if (!selectedPath || !mountedRef.current) return;
    setExporting(true);
    try {
      const result = await service.exportBackup({
        outputPath: selectedPath,
        selection: normalized,
        encrypt: exportEncrypt,
        ...(exportEncrypt ? { password: exportPassword } : {}),
      });
      if (!mountedRef.current) return;
      setExportResult(result);
      // 导出完成后立即清空内存中的口令状态。
      setExportPassword("");
      setExportPasswordConfirm("");
    } catch (error) {
      if (mountedRef.current) setExportError(formatPortabilityError(intl, error));
    } finally {
      if (mountedRef.current) setExporting(false);
    }
  }, [canExport, exportEncrypt, exportPassword, exportSelection, intl, platform, service]);

  const runInspect = useCallback(
    async (targetPath: string, password?: string, preserveReceipt = false) => {
      if (!service) return;
      const seq = ++inspectSeqRef.current;
      if (preserveReceipt) {
        setReunlocking(true);
        setReunlockError(null);
      } else {
        setInspectState("inspecting");
        setInspectError(null);
        setRestoreError(null);
        setDryRunReport(null);
        setApplyResult(null);
        setNeedsReunlock(false);
        setReunlockError(null);
      }
      try {
        const result = await service.inspectBackup({
          archivePath: targetPath,
          ...(password !== undefined ? { password } : {}),
        });
        if (!mountedRef.current || inspectSeqRef.current !== seq) return;
        if (result.status === "passwordRequired" || result.status === "invalidPassword") {
          setEncrypted(true);
          const msg = intl.formatMessage({ id: "settings.backupRestore.restore.invalidPassword" });
          if (preserveReceipt) {
            setReunlockError(msg);
          } else {
            setManifest(null);
            setInspectError(result.status === "invalidPassword" ? msg : null);
            setInspectState(result.status);
          }
          return;
        }
        if (result.status === "invalidArchive") {
          setEncrypted(result.encrypted);
          setManifest(null);
          setNeedsReunlock(false);
          const detail = result.message?.trim();
          setInspectError(
            detail || intl.formatMessage({ id: "settings.backupRestore.restore.invalidArchive" }),
          );
          setInspectState("invalidArchive");
          return;
        }
        setEncrypted(result.encrypted);
        setManifest(result.manifest);
        if (preserveReceipt) {
          setNeedsReunlock(false);
          setReunlockError(null);
        } else {
          setRestoreSelection(buildInitialRestoreSelection(result.manifest, result.encrypted));
          setStrategy("merge");
        }
        setInspectState("ready");
      } catch (error) {
        if (!mountedRef.current || inspectSeqRef.current !== seq) return;
        setManifest(null);
        setNeedsReunlock(false);
        setInspectError(formatPortabilityError(intl, error));
        setInspectState("invalidArchive");
      } finally {
        if (preserveReceipt && mountedRef.current && inspectSeqRef.current === seq) {
          setReunlocking(false);
        }
      }
    },
    [intl, service],
  );

  const handleSelectArchive = useCallback(async () => {
    if (!service || !platform?.selectBackupFile) return;
    const selected = await platform.selectBackupFile();
    if (!selected || !mountedRef.current) return;
    setArchivePath(selected);
    setRestorePassword("");
    setManifest(null);
    setEncrypted(false);
    setDryRunReport(null);
    setApplyResult(null);
    setRestoreError(null);
    setNeedsReunlock(false);
    setReunlockError(null);
    await runInspect(selected);
  }, [platform, runInspect, service]);

  const handleUnlockArchive = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();
      if (archivePath) await runInspect(archivePath, restorePassword, needsReunlock);
    },
    [archivePath, needsReunlock, restorePassword, runInspect],
  );

  const updateRestoreSelection = useCallback((patch: Partial<DataPortabilityModuleSelection>) => {
    // 变更模块勾选或策略后清空旧预演结果，防止基于过期预览执行还原。
    setDryRunReport(null);
    setRestoreError(null);
    setRestoreSelection((prev) => normalizeDataPortabilitySelection({ ...prev, ...patch }));
  }, []);

  const canRunRestoreAction =
    Boolean(service && archivePath && manifest) &&
    inspectState === "ready" &&
    !previewing &&
    !applying &&
    !needsReunlock &&
    hasAnyModule(restoreSelection);

  const handlePreviewRestore = useCallback(async () => {
    if (!service || !archivePath || !canRunRestoreAction) return;
    setPreviewing(true);
    setRestoreError(null);
    setApplyResult(null);
    try {
      const report = await service.previewBackupRestore({
        archivePath,
        ...(encrypted ? { password: restorePassword } : {}),
        selection: normalizeDataPortabilitySelection(restoreSelection),
        strategy,
      });
      if (mountedRef.current) setDryRunReport(report);
    } catch (error) {
      if (mountedRef.current) setRestoreError(formatPortabilityError(intl, error));
    } finally {
      if (mountedRef.current) setPreviewing(false);
    }
  }, [
    archivePath,
    canRunRestoreAction,
    encrypted,
    intl,
    restorePassword,
    restoreSelection,
    service,
    strategy,
  ]);

  const handleApplyRestore = useCallback(async () => {
    if (!service || !archivePath || !canRunRestoreAction) return;
    setApplying(true);
    setRestoreError(null);
    try {
      const result = await service.applyBackupRestore({
        archivePath,
        ...(encrypted ? { password: restorePassword } : {}),
        selection: normalizeDataPortabilitySelection(restoreSelection),
        strategy,
      });
      if (!mountedRef.current) return;
      setApplyResult(result);
      setDryRunReport(null);
      setRestorePassword("");
      setReunlockError(null);
      // 加密包还原后已清空内存口令；引导用户按需重新解锁再执行后续预演或还原。
      if (encrypted) setNeedsReunlock(true);
      void loadSummary();
    } catch (error) {
      if (mountedRef.current) setRestoreError(formatPortabilityError(intl, error));
    } finally {
      if (mountedRef.current) setApplying(false);
    }
  }, [
    archivePath,
    canRunRestoreAction,
    encrypted,
    intl,
    loadSummary,
    restorePassword,
    restoreSelection,
    service,
    strategy,
  ]);

  if (!service) {
    return (
      <div className="space-y-4" data-testid="backup-restore-section">
        <Alert data-testid="backup-restore-unavailable">
          <Archive className="size-4" />
          <AlertDescription>
            {intl.formatMessage({ id: "settings.backupRestore.unavailable" })}
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  const manifestModules = new Set(manifest?.modules ?? []);
  const restoreHasApiKeys = Boolean(manifest && manifest.includesApiKeys);
  // 解锁检视期间保持密码表单挂载，避免输入框失焦与 DOM 节点重建。
  const showPasswordForm =
    encrypted &&
    !manifest &&
    (inspectState === "passwordRequired" ||
      inspectState === "invalidPassword" ||
      inspectState === "inspecting");
  const hasRestoreBody = Boolean(
    archivePath ||
    inspectState === "invalidArchive" ||
    showPasswordForm ||
    (inspectState === "ready" && manifest),
  );

  return (
    <div className="space-y-5" data-testid="backup-restore-section">
      <BackupExportCard
        summary={summary}
        summaryLoading={summaryLoading}
        summaryError={summaryError}
        selection={exportSelection}
        encrypt={exportEncrypt}
        password={exportPassword}
        confirmPassword={exportPasswordConfirm}
        exporting={exporting}
        canExport={canExport}
        exportError={exportError}
        exportResult={exportResult}
        canRevealExport={canRevealExport}
        revealError={revealError}
        onRefreshSummary={() => loadSummary()}
        onUpdateSelection={updateExportSelection}
        onEncryptChange={handleExportEncryptChange}
        onPasswordChange={(value) => {
          setExportError(null);
          setExportPassword(value);
        }}
        onConfirmChange={(value) => {
          setExportError(null);
          setExportPasswordConfirm(value);
        }}
        onExport={() => void handleExport()}
        onRevealExport={(outputPath) => void handleRevealExport(outputPath)}
        intl={intl}
      />

      <Card>
        <CardHeader>
          <CardTitle className="text-base font-semibold">
            {intl.formatMessage({ id: "settings.backupRestore.restore.title" })}
          </CardTitle>
          <CardDescription>
            {intl.formatMessage({ id: "settings.backupRestore.restore.description" })}
          </CardDescription>
          <CardAction>
            <Button
              type="button"
              variant="outline"
              data-testid="backup-restore-select-file"
              disabled={!platform?.selectBackupFile || inspectState === "inspecting" || applying}
              onClick={() => void handleSelectArchive()}
            >
              {inspectState === "inspecting" ? (
                <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
              ) : null}
              {intl.formatMessage({
                id:
                  inspectState === "inspecting"
                    ? "settings.backupRestore.restore.inspecting"
                    : "settings.backupRestore.restore.selectFile",
              })}
            </Button>
          </CardAction>
        </CardHeader>
        {hasRestoreBody ? (
          <CardContent className="space-y-3">
            {archivePath ? (
              <div
                data-testid="backup-restore-loaded-package"
                className="truncate text-ui-xs text-foreground-subtle"
              >
                <span className="font-mono text-foreground">{getFileName(archivePath)}</span>
                {manifest
                  ? ` · ${intl.formatMessage(
                      { id: "settings.backupRestore.restore.packageMeta" },
                      {
                        formatVersion: manifest.formatVersion,
                        appVersion: manifest.appVersion,
                        createdAt: formatArchiveDate(manifest.createdAt, locale),
                      },
                    )}`
                  : null}
              </div>
            ) : null}

            {inspectState === "invalidArchive" ? (
              <Alert variant="destructive" data-testid="backup-restore-invalid-archive">
                <ShieldAlert className="size-4" />
                <AlertDescription>
                  {inspectError ??
                    intl.formatMessage({ id: "settings.backupRestore.restore.invalidArchive" })}
                </AlertDescription>
              </Alert>
            ) : null}

            {showPasswordForm ? (
              <RestorePasswordForm
                testId="backup-restore-password-form"
                titleId="settings.backupRestore.restore.passwordPromptTitle"
                password={restorePassword}
                busy={inspectState === "inspecting"}
                errorText={
                  inspectState === "invalidPassword"
                    ? (inspectError ??
                      intl.formatMessage({ id: "settings.backupRestore.restore.invalidPassword" }))
                    : null
                }
                onPasswordChange={setRestorePassword}
                onSubmit={(event) => void handleUnlockArchive(event)}
                intl={intl}
              />
            ) : null}

            {inspectState === "ready" && manifest ? (
              <div className="space-y-3">
                <div className="border-t border-border">
                  {DATA_PORTABILITY_MODULE_IDS.map((moduleId) => {
                    const available = manifestModules.has(moduleId);
                    return (
                      <div key={moduleId} className="group/row">
                        <ModuleCheckboxRow
                          id={`backup-restore-module-${moduleId}`}
                          testId={`backup-restore-module-${moduleId}`}
                          moduleId={moduleId}
                          checked={available && restoreSelection[moduleId]}
                          disabled={!available || applying || previewing}
                          countText={
                            available ? formatModuleCount(intl, moduleId, manifest.summary) : null
                          }
                          unavailableLabel={intl.formatMessage({
                            id: "settings.backupRestore.restore.moduleUnavailable",
                          })}
                          onCheckedChange={(checked) =>
                            updateRestoreSelection({ [moduleId]: checked })
                          }
                          intl={intl}
                        />
                        {moduleId === "providers" && restoreHasApiKeys ? (
                          <ApiKeySubRow
                            id="backup-restore-include-api-keys"
                            testId="backup-restore-include-api-keys"
                            checked={restoreSelection.providers && restoreSelection.includeApiKeys}
                            disabled={!restoreSelection.providers || applying || previewing}
                            count={manifest.summary.apiKeyCount}
                            labelId="settings.backupRestore.module.includeApiKeys.restoreLabel"
                            onCheckedChange={(checked) =>
                              updateRestoreSelection({ includeApiKeys: checked })
                            }
                            intl={intl}
                          />
                        ) : null}
                      </div>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-border pt-3 text-ui-xs">
                  {(["merge", "overwrite"] as const).map((option) => (
                    <label
                      key={option}
                      className="inline-flex cursor-pointer items-center gap-1.5 text-foreground"
                    >
                      <input
                        type="radio"
                        name="backup-restore-strategy"
                        data-testid={`backup-restore-strategy-${option}`}
                        value={option}
                        checked={strategy === option}
                        disabled={applying || previewing}
                        onChange={() => {
                          setDryRunReport(null);
                          setRestoreError(null);
                          setStrategy(option);
                        }}
                        className="accent-primary"
                      />
                      <span>
                        {intl.formatMessage({
                          id:
                            option === "merge"
                              ? "settings.backupRestore.restore.strategyMerge.label"
                              : "settings.backupRestore.restore.strategyOverwrite.label",
                        })}
                      </span>
                    </label>
                  ))}
                </div>

                {restoreError ? (
                  <Alert variant="destructive" data-testid="backup-restore-error">
                    <ShieldAlert className="size-4" />
                    <AlertDescription>{restoreError}</AlertDescription>
                  </Alert>
                ) : null}

                {dryRunReport ? <DryRunPreviewBox report={dryRunReport} intl={intl} /> : null}
                {applyResult ? <RestoreReceiptAlert result={applyResult} intl={intl} /> : null}
                {needsReunlock ? (
                  <RestorePasswordForm
                    testId="backup-restore-reunlock-form"
                    titleId="settings.backupRestore.restore.reunlockHint"
                    password={restorePassword}
                    busy={reunlocking}
                    errorText={reunlockError}
                    onPasswordChange={setRestorePassword}
                    onSubmit={(event) => void handleUnlockArchive(event)}
                    intl={intl}
                  />
                ) : null}

                <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                  <Button
                    type="button"
                    variant="outline"
                    data-testid="backup-restore-dry-run-button"
                    disabled={!canRunRestoreAction}
                    onClick={() => void handlePreviewRestore()}
                  >
                    {previewing ? (
                      <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                    ) : null}
                    {intl.formatMessage({
                      id: previewing
                        ? "settings.backupRestore.restore.previewing"
                        : dryRunReport
                          ? "settings.backupRestore.restore.repreviewButton"
                          : "settings.backupRestore.restore.dryRunButton",
                    })}
                  </Button>
                  <Button
                    type="button"
                    data-testid="backup-restore-apply-button"
                    disabled={!canRunRestoreAction}
                    onClick={() => void handleApplyRestore()}
                  >
                    {applying ? (
                      <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                    ) : null}
                    {intl.formatMessage({
                      id: applying
                        ? "settings.backupRestore.restore.applying"
                        : "settings.backupRestore.restore.applyButton",
                    })}
                  </Button>
                </div>
              </div>
            ) : null}
          </CardContent>
        ) : null}
      </Card>
    </div>
  );
}
