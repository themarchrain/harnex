import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Download,
  FolderOpen,
  KeyRound,
  LoaderCircle,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Upload,
} from "lucide-react";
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
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert.js";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card.js";
import { Input } from "@/components/ui/input.js";
import { cn } from "@/components/lib/utils.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useOptionalServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  ApiKeySubRow,
  DEFAULT_EXPORT_SELECTION,
  DryRunPreviewBox,
  EMPTY_SELECTION,
  ExportPasswordBox,
  MIN_PASSWORD_LENGTH,
  ModuleCheckboxRow,
  RestoreReceiptAlert,
  buildDefaultFileName,
  buildInitialRestoreSelection,
  formatArchiveDate,
  formatByteSize,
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
  const [exportPassword, setExportPassword] = useState("");
  const [exportPasswordConfirm, setExportPasswordConfirm] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportResult, setExportResult] = useState<BackupExportResult | null>(null);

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
    setExportSelection((prev) => {
      const next = normalizeDataPortabilitySelection({ ...prev, ...patch });
      if (!next.includeApiKeys && prev.includeApiKeys) {
        setExportPassword("");
        setExportPasswordConfirm("");
      }
      return next;
    });
  }, []);

  const exportSensitive = exportSelection.includeApiKeys;
  const exportPasswordValid =
    !exportSensitive ||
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
    const normalized = normalizeDataPortabilitySelection(exportSelection);
    const selectedPath = await platform.saveBackupFile({
      defaultFileName: buildDefaultFileName(normalized.includeApiKeys),
      encrypted: normalized.includeApiKeys,
    });
    if (!selectedPath || !mountedRef.current) return;
    setExporting(true);
    try {
      const result = await service.exportBackup({
        outputPath: selectedPath,
        selection: normalized,
        ...(normalized.includeApiKeys ? { password: exportPassword } : {}),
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
  }, [canExport, exportPassword, exportSelection, intl, platform, service]);

  const runInspect = useCallback(
    async (targetPath: string, password?: string) => {
      if (!service) return;
      const seq = ++inspectSeqRef.current;
      setInspectState("inspecting");
      setInspectError(null);
      setRestoreError(null);
      setDryRunReport(null);
      setApplyResult(null);
      try {
        const result = await service.inspectBackup({
          archivePath: targetPath,
          ...(password !== undefined ? { password } : {}),
        });
        if (!mountedRef.current || inspectSeqRef.current !== seq) return;
        if (result.status === "passwordRequired") {
          setEncrypted(true);
          setManifest(null);
          setInspectState("passwordRequired");
          return;
        }
        if (result.status === "invalidPassword") {
          setEncrypted(true);
          setManifest(null);
          setInspectError(
            intl.formatMessage({ id: "settings.backupRestore.restore.invalidPassword" }),
          );
          setInspectState("invalidPassword");
          return;
        }
        if (result.status === "invalidArchive") {
          setEncrypted(result.encrypted);
          setManifest(null);
          setInspectError(
            intl.formatMessage({ id: "settings.backupRestore.restore.invalidArchive" }),
          );
          setInspectState("invalidArchive");
          return;
        }
        setEncrypted(result.encrypted);
        setManifest(result.manifest);
        setRestoreSelection(buildInitialRestoreSelection(result.manifest, result.encrypted));
        setStrategy("merge");
        setInspectState("ready");
      } catch (error) {
        if (!mountedRef.current || inspectSeqRef.current !== seq) return;
        setManifest(null);
        setInspectError(formatPortabilityError(intl, error));
        setInspectState("invalidArchive");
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
    await runInspect(selected);
  }, [platform, runInspect, service]);

  const handleUnlockArchive = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();
      if (archivePath) await runInspect(archivePath, restorePassword);
    },
    [archivePath, restorePassword, runInspect],
  );

  const updateRestoreSelection = useCallback((patch: Partial<DataPortabilityModuleSelection>) => {
    // 变更模块勾选或策略后清空旧预演结果，防止基于过期预览执行还原。
    setDryRunReport(null);
    setRestoreError(null);
    setRestoreSelection((prev) => normalizeDataPortabilitySelection({ ...prev, ...patch }));
  }, []);

  const restoreCredentialsCleared =
    encrypted && applyResult !== null && restorePassword.length === 0;
  const canRunRestoreAction =
    Boolean(service && archivePath && manifest) &&
    inspectState === "ready" &&
    !previewing &&
    !applying &&
    !restoreCredentialsCleared &&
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
        <div>
          <h2 className="text-lg font-semibold text-foreground">
            {intl.formatMessage({ id: "settings.backupRestore.title" })}
          </h2>
          <p className="mt-1 text-ui-base text-foreground-subtle">
            {intl.formatMessage({ id: "settings.backupRestore.description" })}
          </p>
        </div>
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
  const restoreHasApiKeys = Boolean(manifest && encrypted && manifest.includesApiKeys);
  // 解锁检视期间保持密码表单挂载，避免输入框失焦与 DOM 节点重建。
  const showPasswordForm =
    encrypted &&
    !manifest &&
    (inspectState === "passwordRequired" ||
      inspectState === "invalidPassword" ||
      inspectState === "inspecting");

  return (
    <div className="space-y-6" data-testid="backup-restore-section">
      <div>
        <h2 className="text-lg font-semibold text-foreground">
          {intl.formatMessage({ id: "settings.backupRestore.title" })}
        </h2>
        <p className="mt-1 text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "settings.backupRestore.description" })}
        </p>
      </div>

      <Card>
        <CardHeader>
          <div className="flex items-start justify-between gap-3">
            <div>
              <CardTitle className="text-base font-semibold">
                {intl.formatMessage({ id: "settings.backupRestore.export.title" })}
              </CardTitle>
              <CardDescription className="mt-1">
                {intl.formatMessage({ id: "settings.backupRestore.export.description" })}
              </CardDescription>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="backup-export-refresh"
              disabled={summaryLoading}
              onClick={() => void loadSummary()}
            >
              {summaryLoading ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <RefreshCw className="size-3.5" />
              )}
              {intl.formatMessage({ id: "settings.backupRestore.export.refresh" })}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {summaryError ? (
            <Alert variant="warning">
              <AlertTriangle className="size-4" />
              <AlertDescription>
                {intl.formatMessage({ id: "settings.backupRestore.export.summaryError" })}
              </AlertDescription>
            </Alert>
          ) : null}

          <div className="space-y-2">
            {DATA_PORTABILITY_MODULE_IDS.map((moduleId) => (
              <div key={moduleId} className="space-y-2">
                <ModuleCheckboxRow
                  id={`backup-export-module-${moduleId}`}
                  testId={`backup-export-module-${moduleId}`}
                  moduleId={moduleId}
                  checked={exportSelection[moduleId]}
                  disabled={exporting}
                  countText={formatModuleCount(intl, moduleId, summary)}
                  onCheckedChange={(checked) => updateExportSelection({ [moduleId]: checked })}
                  intl={intl}
                />
                {moduleId === "providers" ? (
                  <ApiKeySubRow
                    id="backup-export-include-api-keys"
                    testId="backup-export-include-api-keys"
                    checked={exportSelection.includeApiKeys}
                    disabled={!exportSelection.providers || exporting}
                    badgeText={intl.formatMessage({
                      id: "settings.backupRestore.module.includeApiKeys.badge",
                    })}
                    count={summary ? summary.apiKeyCount : null}
                    descriptionId="settings.backupRestore.module.includeApiKeys.description"
                    onCheckedChange={(checked) =>
                      updateExportSelection({ includeApiKeys: checked })
                    }
                    intl={intl}
                  />
                ) : null}
              </div>
            ))}
          </div>

          {exportSensitive ? (
            <ExportPasswordBox
              password={exportPassword}
              confirmPassword={exportPasswordConfirm}
              valid={exportPasswordValid}
              disabled={exporting}
              onPasswordChange={(value) => {
                setExportError(null);
                setExportPassword(value);
              }}
              onConfirmChange={(value) => {
                setExportError(null);
                setExportPasswordConfirm(value);
              }}
              intl={intl}
            />
          ) : null}

          {exportError ? (
            <Alert variant="destructive" data-testid="backup-export-error">
              <ShieldAlert className="size-4" />
              <AlertDescription>{exportError}</AlertDescription>
            </Alert>
          ) : null}

          {exportResult ? (
            <Alert data-testid="backup-export-result" className="border-border bg-surface">
              <CheckCircle2 className="size-4 text-success-surface-foreground" />
              <AlertTitle>
                {intl.formatMessage({ id: "settings.backupRestore.export.resultTitle" })}
              </AlertTitle>
              <AlertDescription className="space-y-1">
                <div className="font-mono text-ui-xs break-all">
                  {intl.formatMessage(
                    { id: "settings.backupRestore.export.resultPath" },
                    { path: exportResult.outputPath },
                  )}
                </div>
                <div className="text-ui-xs">
                  {intl.formatMessage(
                    { id: "settings.backupRestore.export.resultMeta" },
                    {
                      size: formatByteSize(exportResult.byteSize),
                      encrypted: intl.formatMessage({
                        id: exportResult.encrypted
                          ? "settings.backupRestore.export.encryptedYes"
                          : "settings.backupRestore.export.encryptedNo",
                      }),
                    },
                  )}
                </div>
              </AlertDescription>
            </Alert>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <Badge
              variant="outline"
              data-testid="backup-export-format-pill"
              className={cn(exportSensitive && "border-warning/40 bg-warning/10 text-warning")}
            >
              {exportSensitive ? <Lock className="size-3" /> : <Archive className="size-3" />}
              {intl.formatMessage({
                id: exportSensitive
                  ? "settings.backupRestore.export.formatEncrypted"
                  : "settings.backupRestore.export.formatPlain",
              })}
            </Badge>
            <Button
              type="button"
              data-testid="backup-export-submit"
              disabled={!canExport}
              onClick={() => void handleExport()}
            >
              {exporting ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <Download className="size-3.5" />
              )}
              {intl.formatMessage({
                id: exporting
                  ? "settings.backupRestore.export.exporting"
                  : exportSensitive
                    ? "settings.backupRestore.export.submitEncrypted"
                    : "settings.backupRestore.export.submitPlain",
              })}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base font-semibold">
            {intl.formatMessage({ id: "settings.backupRestore.restore.title" })}
          </CardTitle>
          <CardDescription>
            {intl.formatMessage({ id: "settings.backupRestore.restore.description" })}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Button
            type="button"
            variant="outline"
            data-testid="backup-restore-select-file"
            disabled={!platform?.selectBackupFile || inspectState === "inspecting" || applying}
            onClick={() => void handleSelectArchive()}
          >
            {inspectState === "inspecting" ? (
              <LoaderCircle className="size-3.5 animate-spin" />
            ) : (
              <FolderOpen className="size-3.5" />
            )}
            {intl.formatMessage({
              id:
                inspectState === "inspecting"
                  ? "settings.backupRestore.restore.inspecting"
                  : "settings.backupRestore.restore.selectFile",
            })}
          </Button>

          {archivePath ? (
            <div
              data-testid="backup-restore-loaded-package"
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface px-3.5 py-2.5"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium text-foreground">
                  {getFileName(archivePath)}
                </div>
                <div className="mt-0.5 truncate text-ui-xs text-foreground-subtle">
                  {manifest
                    ? intl.formatMessage(
                        { id: "settings.backupRestore.restore.packageMeta" },
                        {
                          formatVersion: manifest.formatVersion,
                          appVersion: manifest.appVersion,
                          createdAt: formatArchiveDate(manifest.createdAt, locale),
                        },
                      )
                    : archivePath}
                </div>
              </div>
              {inspectState !== "invalidArchive" && inspectState !== "idle" ? (
                <Badge
                  variant="outline"
                  className={cn(encrypted && "border-warning/40 bg-warning/10 text-warning")}
                >
                  {encrypted ? <Lock className="size-3" /> : <ShieldCheck className="size-3" />}
                  {intl.formatMessage({
                    id: encrypted
                      ? "settings.backupRestore.restore.badgeEncrypted"
                      : "settings.backupRestore.restore.badgePlain",
                  })}
                </Badge>
              ) : null}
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
            <form
              data-testid="backup-restore-password-form"
              onSubmit={(event) => void handleUnlockArchive(event)}
              className="space-y-3 rounded-lg border border-warning/40 bg-warning/10 p-3.5"
            >
              <div className="flex items-center gap-2 text-ui-base font-medium text-warning">
                <Lock className="size-4" />
                <span>
                  {intl.formatMessage({
                    id: "settings.backupRestore.restore.passwordPromptTitle",
                  })}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  data-testid="backup-restore-password"
                  type="password"
                  autoComplete="current-password"
                  value={restorePassword}
                  disabled={inspectState === "inspecting"}
                  placeholder={intl.formatMessage({
                    id: "settings.backupRestore.restore.passwordPlaceholder",
                  })}
                  onChange={(event) => setRestorePassword(event.currentTarget.value)}
                  className="min-w-[220px] flex-1"
                />
                <Button
                  type="submit"
                  data-testid="backup-restore-unlock-submit"
                  disabled={restorePassword.length === 0 || inspectState === "inspecting"}
                >
                  {inspectState === "inspecting" ? (
                    <LoaderCircle className="size-3.5 animate-spin" />
                  ) : (
                    <KeyRound className="size-3.5" />
                  )}
                  {intl.formatMessage({
                    id:
                      inspectState === "inspecting"
                        ? "settings.backupRestore.restore.unlocking"
                        : "settings.backupRestore.restore.unlockButton",
                  })}
                </Button>
              </div>
              {inspectState === "invalidPassword" ? (
                <p
                  data-testid="backup-restore-password-error"
                  className="text-ui-xs text-destructive"
                >
                  {inspectError ??
                    intl.formatMessage({ id: "settings.backupRestore.restore.invalidPassword" })}
                </p>
              ) : null}
            </form>
          ) : null}

          {inspectState === "ready" && manifest ? (
            <div className="space-y-4">
              <div className="space-y-2">
                <div className="text-ui-base font-medium text-foreground">
                  {intl.formatMessage({ id: "settings.backupRestore.restore.modulesHeading" })}
                </div>
                {DATA_PORTABILITY_MODULE_IDS.map((moduleId) => {
                  const available = manifestModules.has(moduleId);
                  return (
                    <div key={moduleId} className="space-y-2">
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
                          descriptionId="settings.backupRestore.module.includeApiKeys.restoreDescription"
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

              <div className="space-y-2">
                <div className="text-ui-base font-medium text-foreground">
                  {intl.formatMessage({ id: "settings.backupRestore.restore.strategyHeading" })}
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {(["merge", "overwrite"] as const).map((option) => (
                    <label
                      key={option}
                      className={cn(
                        "flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 transition-colors",
                        strategy === option
                          ? "border-primary bg-primary/10"
                          : "border-border bg-surface hover:bg-hover",
                      )}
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
                        className="mt-1 accent-primary"
                      />
                      <div className="min-w-0">
                        <div className="text-ui-base font-medium text-foreground">
                          {intl.formatMessage({
                            id:
                              option === "merge"
                                ? "settings.backupRestore.restore.strategyMerge.label"
                                : "settings.backupRestore.restore.strategyOverwrite.label",
                          })}
                        </div>
                        <div className="mt-0.5 text-ui-xs text-foreground-subtle">
                          {intl.formatMessage({
                            id:
                              option === "merge"
                                ? "settings.backupRestore.restore.strategyMerge.description"
                                : "settings.backupRestore.restore.strategyOverwrite.description",
                          })}
                        </div>
                      </div>
                    </label>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <Button
                  type="button"
                  variant="outline"
                  data-testid="backup-restore-dry-run-button"
                  disabled={!canRunRestoreAction}
                  onClick={() => void handlePreviewRestore()}
                >
                  {previewing ? (
                    <LoaderCircle className="size-3.5 animate-spin" />
                  ) : (
                    <ShieldCheck className="size-3.5" />
                  )}
                  {intl.formatMessage({
                    id: previewing
                      ? "settings.backupRestore.restore.previewing"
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
                    <LoaderCircle className="size-3.5 animate-spin" />
                  ) : (
                    <Upload className="size-3.5" />
                  )}
                  {intl.formatMessage({
                    id: applying
                      ? "settings.backupRestore.restore.applying"
                      : "settings.backupRestore.restore.applyButton",
                  })}
                </Button>
              </div>

              {restoreError ? (
                <Alert variant="destructive" data-testid="backup-restore-error">
                  <ShieldAlert className="size-4" />
                  <AlertDescription>{restoreError}</AlertDescription>
                </Alert>
              ) : null}

              {dryRunReport ? <DryRunPreviewBox report={dryRunReport} intl={intl} /> : null}
              {applyResult ? <RestoreReceiptAlert result={applyResult} intl={intl} /> : null}
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
