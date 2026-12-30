import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DATA_PORTABILITY_MODULE_IDS,
  DATA_PORTABILITY_UNSAFE_PATH,
  KEYCHAIN_CONSENT_REQUIRED,
  normalizeDataPortabilitySelection,
  type DataPortabilityApplyResult,
  type DataPortabilityConflictStrategy,
  type DataPortabilityDryRunReport,
  type DataPortabilityModuleDryRunRow,
  type DataPortabilityModuleId,
  type DataPortabilityModuleSelection,
  type ZCodeSourceDetectionResult,
  type ZCodeSourceScanResult,
} from "@zcode/shared";
import type { IDataPortabilityService } from "@zcode/services";
import {
  AlertTriangle,
  CheckCircle2,
  FolderOpen,
  KeyRound,
  LoaderCircle,
  Search,
} from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog.js";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { Input } from "@/components/ui/input.js";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useOptionalServices } from "@/hooks/useServices.js";
import { useZCodeIntl, type IntlInstance } from "@/i18n/IntlProvider.js";
import { useZCodeStoreWithDefault } from "@/store/StoreProvider.js";

export interface DataMigrationSectionProps {
  /** 可选注入，便于测试直接传入替身服务；未传时从 useServices().dataPortabilityService 读取。 */
  dataPortabilityService?: IDataPortabilityService;
  /** 可选注入，未传时调用 useZCodeStore((state) => state.requestOnboardingDialog)。 */
  onOpenExternalMigrationWizard?: () => void;
}

const DEFAULT_SELECTION: DataPortabilityModuleSelection = {
  sessions: true,
  settings: true,
  providers: true,
  includeApiKeys: false,
  agentAssets: true,
  memories: true,
};
const CONFLICT_STRATEGIES: readonly DataPortabilityConflictStrategy[] = ["merge", "overwrite"];
const NOOP = () => {};
const SELECT_REQUEST_ONBOARDING_DIALOG = (state: { requestOnboardingDialog: () => void }) =>
  state.requestOnboardingDialog;

function readErrorCode(error: unknown): string | null {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : null;
  }
  return null;
}

function readErrorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim().length > 0 ? error.message : String(error);
}

function formatModuleBadge(
  intl: IntlInstance,
  moduleId: DataPortabilityModuleId,
  summary: ZCodeSourceScanResult["summary"],
): string {
  if (moduleId === "sessions") {
    return intl.formatMessage(
      { id: "settings.dataMigration.module.sessions.badge" },
      { projectCount: summary.projectCount, sessionCount: summary.sessionCount },
    );
  }
  const countMap: Record<Exclude<DataPortabilityModuleId, "sessions">, number> = {
    settings: summary.settingsFieldCount,
    providers: summary.providerCount,
    agentAssets: summary.agentAssetCount,
    memories: summary.memoryWorkspaceCount,
  };
  return intl.formatMessage(
    { id: `settings.dataMigration.module.${moduleId}.badge` },
    { count: countMap[moduleId] },
  );
}

function formatRowNote(intl: IntlInstance, row: DataPortabilityModuleDryRunRow): string {
  if (row.note) return row.note;
  if (row.moduleId === "providers" && row.includesApiKeys) {
    return intl.formatMessage(
      { id: "settings.dataMigration.dryRun.apiKeysNote" },
      {
        addCount: row.apiKeyAddCount ?? 0,
        skipCount: row.apiKeySkipCount ?? 0,
        overwriteCount: row.apiKeyOverwriteCount ?? 0,
      },
    );
  }
  return "-";
}

function MigrationRowsTable({
  intl,
  modules,
  testId,
  rowTestIdPrefix,
}: {
  intl: IntlInstance;
  modules: readonly DataPortabilityModuleDryRunRow[];
  testId?: string;
  rowTestIdPrefix?: string;
}) {
  return (
    <div className="overflow-x-auto">
      <table data-testid={testId} className="w-full border-collapse text-left text-ui-xs">
        <thead>
          <tr className="border-b border-border text-foreground-subtle">
            <th className="py-1.5 pr-3 font-medium">
              {intl.formatMessage({ id: "settings.dataMigration.dryRun.column.module" })}
            </th>
            <th className="py-1.5 pr-3 font-medium">
              {intl.formatMessage({ id: "settings.dataMigration.dryRun.column.willAdd" })}
            </th>
            <th className="py-1.5 pr-3 font-medium">
              {intl.formatMessage({ id: "settings.dataMigration.dryRun.column.willSkip" })}
            </th>
            <th className="py-1.5 pr-3 font-medium">
              {intl.formatMessage({ id: "settings.dataMigration.dryRun.column.willOverwrite" })}
            </th>
            <th className="py-1.5 font-medium">
              {intl.formatMessage({ id: "settings.dataMigration.dryRun.column.note" })}
            </th>
          </tr>
        </thead>
        <tbody>
          {modules.map((row) => (
            <tr
              key={row.moduleId}
              data-testid={rowTestIdPrefix ? `${rowTestIdPrefix}${row.moduleId}` : undefined}
              className="border-b border-border/60 last:border-b-0"
            >
              <td className="py-1.5 pr-3 font-medium text-foreground">
                {intl.formatMessage({ id: `settings.dataMigration.module.${row.moduleId}.label` })}
              </td>
              <td className="py-1.5 pr-3 tabular-nums">{row.willAdd}</td>
              <td className="py-1.5 pr-3 tabular-nums">{row.willSkip}</td>
              <td className="py-1.5 pr-3 tabular-nums">{row.willOverwrite}</td>
              <td className="py-1.5 text-foreground-subtle">{formatRowNote(intl, row)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DataMigrationSection({
  dataPortabilityService,
  onOpenExternalMigrationWizard,
}: DataMigrationSectionProps) {
  const { intl } = useZCodeIntl();
  const services = useOptionalServices();
  const platform = useOptionalPlatform();
  const requestOnboardingDialog = useZCodeStoreWithDefault(SELECT_REQUEST_ONBOARDING_DIALOG, NOOP);
  const service = dataPortabilityService ?? services?.dataPortabilityService;

  const [detection, setDetection] = useState<ZCodeSourceDetectionResult | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [sourceDir, setSourceDir] = useState("");
  const [scanning, setScanning] = useState(false);
  const [scanResult, setScanResult] = useState<ZCodeSourceScanResult | null>(null);
  const [selection, setSelection] = useState<DataPortabilityModuleSelection>(DEFAULT_SELECTION);
  const [strategy, setStrategy] = useState<DataPortabilityConflictStrategy>("merge");
  const [previewing, setPreviewing] = useState(false);
  const [dryRunReport, setDryRunReport] = useState<DataPortabilityDryRunReport | null>(null);
  const [applying, setApplying] = useState(false);
  const [applyResult, setApplyResult] = useState<DataPortabilityApplyResult | null>(null);
  const [consentModalOpen, setConsentModalOpen] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const hasUserEditedSourceDirRef = useRef(false);

  const normalizedSelection = useMemo(
    () => normalizeDataPortabilitySelection(selection),
    [selection],
  );
  const hasSelectedModule = useMemo(
    () => DATA_PORTABILITY_MODULE_IDS.some((id) => normalizedSelection[id]),
    [normalizedSelection],
  );
  const isBusy = detecting || scanning || previewing || applying;

  const formatActionError = useCallback(
    (kind: "scan" | "preview" | "apply", error: unknown): string => {
      const code = readErrorCode(error);
      if (code === KEYCHAIN_CONSENT_REQUIRED) {
        return intl.formatMessage({ id: "settings.dataMigration.error.keychainConsentRequired" });
      }
      if (code === DATA_PORTABILITY_UNSAFE_PATH) {
        return intl.formatMessage({ id: "settings.dataMigration.error.unsafePath" });
      }
      return intl.formatMessage(
        { id: `settings.dataMigration.error.${kind}Failed` },
        { message: readErrorMessage(error) },
      );
    },
    [intl],
  );

  useEffect(() => {
    if (!service) return;
    let active = true;
    setDetecting(true);
    void service
      .detectZCodeSource()
      .then((result) => {
        if (!active) return;
        setDetection(result);
        if (!hasUserEditedSourceDirRef.current) {
          setSourceDir(result.detectedDir ?? result.defaultDir);
        }
      })
      .catch(() => {
        if (active) setDetection(null);
      })
      .finally(() => {
        if (active) setDetecting(false);
      });
    return () => {
      active = false;
    };
  }, [service]);

  const clearTransientResults = useCallback(() => {
    setDryRunReport(null);
    setApplyResult(null);
    setErrorMessage(null);
  }, []);

  const updateSourceDir = useCallback(
    (nextDir: string) => {
      hasUserEditedSourceDirRef.current = true;
      setSourceDir(nextDir);
      setScanResult(null);
      clearTransientResults();
    },
    [clearTransientResults],
  );

  const handleBrowseDirectory = useCallback(async () => {
    if (!platform) return;
    const selected = await platform.selectDirectory();
    if (selected) updateSourceDir(selected);
  }, [platform, updateSourceDir]);

  const handleScan = useCallback(async () => {
    if (!service) return;
    setScanning(true);
    clearTransientResults();
    try {
      const trimmed = sourceDir.trim();
      const result = await service.scanZCodeSource({ sourceDir: trimmed || undefined });
      setSourceDir(result.sourceDir);
      setScanResult(result);
    } catch (error) {
      setScanResult(null);
      setErrorMessage(formatActionError("scan", error));
    } finally {
      setScanning(false);
    }
  }, [clearTransientResults, formatActionError, service, sourceDir]);

  const updateSelection = useCallback(
    (patch: Partial<DataPortabilityModuleSelection>) => {
      setSelection((prev) => normalizeDataPortabilitySelection({ ...prev, ...patch }));
      clearTransientResults();
    },
    [clearTransientResults],
  );

  const handleStrategyChange = useCallback(
    (nextValue: string) => {
      if (nextValue !== "merge" && nextValue !== "overwrite") return;
      setStrategy(nextValue);
      clearTransientResults();
    },
    [clearTransientResults],
  );

  const handlePreview = useCallback(async () => {
    if (!service || !scanResult || !hasSelectedModule) return;
    setPreviewing(true);
    setErrorMessage(null);
    setApplyResult(null);
    try {
      const report = await service.previewZCodeMigration({
        sourceDir: sourceDir.trim() || scanResult.sourceDir,
        selection: normalizedSelection,
        strategy,
      });
      setDryRunReport(report);
    } catch (error) {
      setDryRunReport(null);
      setErrorMessage(formatActionError("preview", error));
    } finally {
      setPreviewing(false);
    }
  }, [
    formatActionError,
    hasSelectedModule,
    normalizedSelection,
    scanResult,
    service,
    sourceDir,
    strategy,
  ]);

  const executeApply = useCallback(
    async (keychainConsentConfirmed: boolean) => {
      if (!service || !scanResult || !hasSelectedModule) return;
      setApplying(true);
      setErrorMessage(null);
      try {
        const result = await service.applyZCodeMigration({
          sourceDir: sourceDir.trim() || scanResult.sourceDir,
          selection: normalizedSelection,
          strategy,
          keychainConsentConfirmed,
        });
        setApplyResult(result);
        setDryRunReport(null);
      } catch (error) {
        setApplyResult(null);
        setErrorMessage(formatActionError("apply", error));
      } finally {
        setApplying(false);
      }
    },
    [
      formatActionError,
      hasSelectedModule,
      normalizedSelection,
      scanResult,
      service,
      sourceDir,
      strategy,
    ],
  );

  const handleStartMigration = useCallback(() => {
    if (!service || !scanResult || !hasSelectedModule) return;
    if (normalizedSelection.includeApiKeys) {
      setConsentModalOpen(true);
      return;
    }
    void executeApply(false);
  }, [executeApply, hasSelectedModule, normalizedSelection.includeApiKeys, scanResult, service]);

  const handleOpenExternalWizard = useCallback(() => {
    (onOpenExternalMigrationWizard ?? requestOnboardingDialog)();
  }, [onOpenExternalMigrationWizard, requestOnboardingDialog]);

  if (!service) {
    return (
      <div data-testid="data-migration-section" className="space-y-4">
        <Card data-testid="data-migration-desktop-only">
          <CardHeader>
            <CardTitle>
              {intl.formatMessage({ id: "settings.dataMigration.desktopOnly.title" })}
            </CardTitle>
            <CardDescription>
              {intl.formatMessage({ id: "settings.dataMigration.desktopOnly.description" })}
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  return (
    <div data-testid="data-migration-section" className="space-y-4">
      <Card data-testid="data-migration-zcode-card">
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <CardTitle>
                {intl.formatMessage({ id: "settings.dataMigration.zcode.title" })}
              </CardTitle>
              <CardDescription>
                {intl.formatMessage({ id: "settings.dataMigration.zcode.description" })}
              </CardDescription>
            </div>
            <Badge variant="outline">
              {intl.formatMessage({ id: "settings.dataMigration.zcode.readOnlyBadge" })}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              data-testid="data-migration-source-dir-input"
              value={sourceDir}
              onChange={(event) => updateSourceDir(event.currentTarget.value)}
              placeholder={intl.formatMessage({
                id: "settings.dataMigration.zcode.dirPlaceholder",
              })}
              disabled={isBusy}
              className="min-w-64 flex-1 font-mono"
            />
            <Button
              type="button"
              variant="outline"
              data-testid="data-migration-browse-dir-btn"
              disabled={!platform || isBusy}
              onClick={() => void handleBrowseDirectory()}
            >
              <FolderOpen className="size-4" aria-hidden="true" />
              {intl.formatMessage({ id: "settings.dataMigration.zcode.browseDir" })}
            </Button>
            <Button
              type="button"
              data-testid="data-migration-scan-btn"
              disabled={isBusy || sourceDir.trim().length === 0}
              onClick={() => void handleScan()}
            >
              {scanning ? (
                <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <Search className="size-4" aria-hidden="true" />
              )}
              {intl.formatMessage({
                id: scanning
                  ? "settings.dataMigration.zcode.scanning"
                  : "settings.dataMigration.zcode.scan",
              })}
            </Button>
          </div>

          {detecting ? (
            <p className="text-ui-xs text-foreground-subtle">
              {intl.formatMessage({ id: "settings.dataMigration.zcode.detecting" })}
            </p>
          ) : detection && !detection.exists ? (
            <p
              data-testid="data-migration-not-detected-hint"
              className="text-ui-xs text-foreground-subtle"
            >
              {intl.formatMessage(
                { id: "settings.dataMigration.zcode.notDetectedHint" },
                { defaultDir: detection.defaultDir },
              )}
            </p>
          ) : detection?.customDataBaseDirFromSettings ? (
            <p
              data-testid="data-migration-custom-dir-hint"
              className="text-ui-xs text-foreground-subtle"
            >
              {intl.formatMessage(
                { id: "settings.dataMigration.zcode.customDirDetected" },
                { dir: detection.customDataBaseDirFromSettings },
              )}
            </p>
          ) : null}

          {errorMessage ? (
            <div
              role="alert"
              data-testid="data-migration-error"
              className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-base text-destructive"
            >
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{errorMessage}</span>
            </div>
          ) : null}

          {scanResult ? (
            <div data-testid="data-migration-scan-result" className="space-y-4">
              <div className="space-y-2">
                {DATA_PORTABILITY_MODULE_IDS.map((moduleId) => (
                  <div key={moduleId} className="space-y-2">
                    <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-surface px-3 py-2.5">
                      <Checkbox
                        data-testid={`data-migration-module-${moduleId}`}
                        checked={normalizedSelection[moduleId]}
                        disabled={isBusy}
                        onCheckedChange={(checked) =>
                          updateSelection({ [moduleId]: checked === true })
                        }
                        className="mt-0.5"
                      />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-ui-base font-medium text-foreground">
                            {intl.formatMessage({
                              id: `settings.dataMigration.module.${moduleId}.label`,
                            })}
                          </span>
                          <Badge
                            variant="secondary"
                            data-testid={`data-migration-module-badge-${moduleId}`}
                          >
                            {formatModuleBadge(intl, moduleId, scanResult.summary)}
                          </Badge>
                        </div>
                        <p className="text-ui-xs text-foreground-subtle">
                          {intl.formatMessage({
                            id: `settings.dataMigration.module.${moduleId}.description`,
                          })}
                        </p>
                      </div>
                    </label>

                    {moduleId === "providers" ? (
                      <label
                        className={`ml-6 flex cursor-pointer items-start gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 ${
                          normalizedSelection.providers ? "" : "opacity-50"
                        }`}
                      >
                        <Checkbox
                          data-testid="data-migration-include-api-keys"
                          checked={normalizedSelection.includeApiKeys}
                          disabled={!normalizedSelection.providers || isBusy}
                          onCheckedChange={(checked) =>
                            updateSelection({ includeApiKeys: checked === true })
                          }
                          className="mt-0.5"
                        />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <KeyRound className="size-3.5 text-amber-500" aria-hidden="true" />
                            <span className="text-ui-base font-medium text-amber-700 dark:text-amber-300">
                              {intl.formatMessage({
                                id: "settings.dataMigration.module.includeApiKeys.label",
                              })}
                            </span>
                            <Badge variant="outline" data-testid="data-migration-api-keys-badge">
                              {intl.formatMessage(
                                { id: "settings.dataMigration.module.includeApiKeys.badge" },
                                { count: scanResult.summary.apiKeyCount },
                              )}
                            </Badge>
                          </div>
                          <p className="text-ui-xs text-foreground-subtle">
                            {intl.formatMessage({
                              id: "settings.dataMigration.module.includeApiKeys.description",
                            })}
                          </p>
                        </div>
                      </label>
                    ) : null}
                  </div>
                ))}
              </div>

              <div className="space-y-2">
                <div className="text-ui-base font-medium text-foreground">
                  {intl.formatMessage({ id: "settings.dataMigration.strategy.title" })}
                </div>
                <RadioGroup
                  value={strategy}
                  onValueChange={handleStrategyChange}
                  disabled={isBusy}
                  className="grid gap-2 md:grid-cols-2"
                >
                  {CONFLICT_STRATEGIES.map((item) => (
                    <label
                      key={item}
                      className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-surface px-3 py-2.5"
                    >
                      <RadioGroupItem
                        value={item}
                        data-testid={`data-migration-strategy-${item}`}
                        className="mt-0.5"
                      />
                      <div className="space-y-0.5">
                        <div className="text-ui-base font-medium text-foreground">
                          {intl.formatMessage({
                            id: `settings.dataMigration.strategy.${item}.label`,
                          })}
                        </div>
                        <p className="text-ui-xs text-foreground-subtle">
                          {intl.formatMessage({
                            id: `settings.dataMigration.strategy.${item}.description`,
                          })}
                        </p>
                      </div>
                    </label>
                  ))}
                </RadioGroup>
              </div>

              {scanResult.warnings.length > 0 ? (
                <div
                  data-testid="data-migration-scan-warnings"
                  className="space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-ui-xs text-foreground"
                >
                  <div className="font-medium">
                    {intl.formatMessage({ id: "settings.dataMigration.warnings.title" })}
                  </div>
                  <ul className="list-disc space-y-0.5 pl-4">
                    {scanResult.warnings.map((warning, index) => (
                      <li key={`${warning}-${index}`}>{warning}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  data-testid="data-migration-dry-run-btn"
                  disabled={isBusy || !hasSelectedModule}
                  onClick={() => void handlePreview()}
                >
                  {previewing ? (
                    <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                  ) : null}
                  {intl.formatMessage({ id: "settings.dataMigration.action.preview" })}
                </Button>
                <Button
                  type="button"
                  data-testid="data-migration-apply-btn"
                  disabled={isBusy || !hasSelectedModule}
                  onClick={handleStartMigration}
                >
                  {applying ? (
                    <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                  ) : null}
                  {intl.formatMessage({
                    id: applying
                      ? "settings.dataMigration.action.applying"
                      : "settings.dataMigration.action.apply",
                  })}
                </Button>
              </div>

              {dryRunReport ? (
                <div
                  data-testid="data-migration-dry-run-panel"
                  className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-ui-base font-medium text-foreground">
                      {intl.formatMessage({ id: "settings.dataMigration.dryRun.title" })}
                    </div>
                    {dryRunReport.requiresKeychainConsent ? (
                      <Badge variant="outline" data-testid="data-migration-dry-run-consent-badge">
                        {intl.formatMessage({
                          id: "settings.dataMigration.dryRun.keychainConsentRequiredBadge",
                        })}
                      </Badge>
                    ) : null}
                  </div>
                  <MigrationRowsTable
                    intl={intl}
                    modules={dryRunReport.modules}
                    testId="data-migration-dry-run-table"
                    rowTestIdPrefix="data-migration-dry-run-row-"
                  />
                  {dryRunReport.warnings.length > 0 ? (
                    <ul className="list-disc space-y-0.5 pl-4 text-ui-xs text-foreground-subtle">
                      {dryRunReport.warnings.map((warning, index) => (
                        <li key={`${warning}-${index}`}>{warning}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}

              {applyResult ? (
                <div
                  data-testid="data-migration-apply-result"
                  className="space-y-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-ui-base"
                >
                  <div className="flex items-center gap-2 font-medium text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
                    <span>{intl.formatMessage({ id: "settings.dataMigration.result.title" })}</span>
                  </div>
                  <div className="space-y-0.5 text-ui-xs text-foreground">
                    <div className="text-foreground-subtle">
                      {intl.formatMessage({ id: "settings.dataMigration.result.snapshotLabel" })}
                    </div>
                    <code
                      data-testid="data-migration-snapshot-dir"
                      className="block break-all font-mono"
                    >
                      {applyResult.snapshotDir}
                    </code>
                  </div>
                  <MigrationRowsTable intl={intl} modules={applyResult.modules} />
                  {applyResult.warnings.length > 0 ? (
                    <ul className="list-disc space-y-0.5 pl-4 text-ui-xs text-foreground-subtle">
                      {applyResult.warnings.map((warning, index) => (
                        <li key={`${warning}-${index}`}>{warning}</li>
                      ))}
                    </ul>
                  ) : null}
                  {applyResult.restartRecommended ? (
                    <p
                      data-testid="data-migration-restart-notice"
                      className="text-ui-xs font-medium text-amber-700 dark:text-amber-300"
                    >
                      {intl.formatMessage({
                        id: "settings.dataMigration.result.restartRecommended",
                      })}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card data-testid="data-migration-external-card">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <CardTitle>
                {intl.formatMessage({ id: "settings.dataMigration.external.title" })}
              </CardTitle>
              <CardDescription>
                {intl.formatMessage({ id: "settings.dataMigration.external.description" })}
              </CardDescription>
            </div>
            <Button
              type="button"
              variant="outline"
              data-testid="data-migration-open-external-wizard-btn"
              onClick={handleOpenExternalWizard}
            >
              {intl.formatMessage({ id: "settings.dataMigration.external.openWizard" })}
            </Button>
          </div>
        </CardHeader>
      </Card>

      <AlertDialog open={consentModalOpen} onOpenChange={setConsentModalOpen}>
        <AlertDialogContent data-testid="data-migration-keychain-consent-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {intl.formatMessage({ id: "settings.dataMigration.keychainConsent.title" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {intl.formatMessage({ id: "settings.dataMigration.keychainConsent.description" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1.5 rounded-lg border border-border bg-surface px-3 py-3 text-ui-xs text-foreground">
            <div className="font-medium">
              {intl.formatMessage({ id: "settings.dataMigration.keychainConsent.detailTitle" })}
            </div>
            <ol className="list-decimal space-y-1 pl-4 text-foreground-subtle">
              <li>
                {intl.formatMessage({ id: "settings.dataMigration.keychainConsent.detailStep1" })}
              </li>
              <li>
                {intl.formatMessage({ id: "settings.dataMigration.keychainConsent.detailStep2" })}
              </li>
              <li>
                {intl.formatMessage({ id: "settings.dataMigration.keychainConsent.detailStep3" })}
              </li>
            </ol>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel
              data-testid="data-migration-keychain-consent-cancel"
              onClick={() => setConsentModalOpen(false)}
            >
              {intl.formatMessage({ id: "settings.dataMigration.keychainConsent.cancel" })}
            </AlertDialogCancel>
            <AlertDialogAction
              data-testid="data-migration-keychain-consent-confirm"
              onClick={(event) => {
                event.preventDefault();
                setConsentModalOpen(false);
                void executeApply(true);
              }}
            >
              {intl.formatMessage({ id: "settings.dataMigration.keychainConsent.confirm" })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
