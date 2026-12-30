import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DATA_PORTABILITY_MODULE_IDS,
  DATA_PORTABILITY_UNSAFE_PATH,
  KEYCHAIN_CONSENT_REQUIRED,
  normalizeDataPortabilitySelection,
  type DataPortabilityApplyResult,
  type DataPortabilityConflictStrategy,
  type DataPortabilityDryRunReport,
  type DataPortabilityModuleSelection,
  type ZCodeSourceDetectionResult,
  type ZCodeSourceScanResult,
} from "@zcode/shared";
import type { IDataPortabilityService } from "@zcode/services";
import { AlertTriangle, CheckCircle2, FolderOpen, LoaderCircle, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card.js";
import { Input } from "@/components/ui/input.js";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useOptionalServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useZCodeStoreWithDefault } from "@/store/StoreProvider.js";
import {
  CONFLICT_STRATEGIES,
  DEFAULT_SELECTION,
  ExternalMigrationCard,
  KeychainConsentDialog,
  MigrationModuleList,
  MigrationRowsTable,
  readErrorCode,
  readErrorMessage,
} from "./DataMigrationParts.js";

export interface DataMigrationSectionProps {
  /** 可选注入，便于测试直接传入替身服务；未传时从 useServices().dataPortabilityService 读取。 */
  dataPortabilityService?: IDataPortabilityService;
  /** 可选注入，未传时调用 useZCodeStore((state) => state.requestOnboardingDialog)。 */
  onOpenExternalMigrationWizard?: () => void;
}

const NOOP = () => {};
const SELECT_REQUEST_ONBOARDING_DIALOG = (state: { requestOnboardingDialog: () => void }) =>
  state.requestOnboardingDialog;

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
  const [browsing, setBrowsing] = useState(false);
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

  const mountedRef = useRef(true);
  const browsingRef = useRef(false);
  const scanRequestIdRef = useRef(0);
  const hasUserEditedSourceDirRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      scanRequestIdRef.current += 1;
    };
  }, []);

  const normalizedSelection = useMemo(
    () => normalizeDataPortabilitySelection(selection),
    [selection],
  );
  const hasSelectedModule = useMemo(
    () => DATA_PORTABILITY_MODULE_IDS.some((id) => normalizedSelection[id]),
    [normalizedSelection],
  );
  const isBusy = detecting || browsing || scanning || previewing || applying;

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
        if (!active || !mountedRef.current) return;
        setDetection(result);
        if (!hasUserEditedSourceDirRef.current) {
          setSourceDir(result.detectedDir ?? result.defaultDir);
        }
      })
      .catch(() => {
        if (active && mountedRef.current) setDetection(null);
      })
      .finally(() => {
        if (active && mountedRef.current) setDetecting(false);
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
      scanRequestIdRef.current += 1;
      setScanning(false);
      setSourceDir(nextDir);
      setScanResult(null);
      clearTransientResults();
    },
    [clearTransientResults],
  );

  const handleBrowseDirectory = useCallback(async () => {
    if (!platform || browsingRef.current) return;
    browsingRef.current = true;
    setBrowsing(true);
    try {
      const selected = await platform.selectDirectory();
      if (!mountedRef.current || !selected) return;
      updateSourceDir(selected);
    } finally {
      browsingRef.current = false;
      if (mountedRef.current) setBrowsing(false);
    }
  }, [platform, updateSourceDir]);

  const handleScan = useCallback(async () => {
    if (!service) return;
    const requestId = scanRequestIdRef.current + 1;
    scanRequestIdRef.current = requestId;
    setScanning(true);
    clearTransientResults();
    try {
      const trimmed = sourceDir.trim();
      const result = await service.scanZCodeSource({ sourceDir: trimmed || undefined });
      if (!mountedRef.current || scanRequestIdRef.current !== requestId) return;
      setSourceDir(result.sourceDir);
      setScanResult(result);
    } catch (error) {
      if (!mountedRef.current || scanRequestIdRef.current !== requestId) return;
      setScanResult(null);
      setErrorMessage(formatActionError("scan", error));
    } finally {
      if (mountedRef.current && scanRequestIdRef.current === requestId) {
        setScanning(false);
      }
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
      if (!mountedRef.current) return;
      setDryRunReport(report);
    } catch (error) {
      if (!mountedRef.current) return;
      setDryRunReport(null);
      setErrorMessage(formatActionError("preview", error));
    } finally {
      if (mountedRef.current) setPreviewing(false);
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
        if (!mountedRef.current) return;
        setApplyResult(result);
        setDryRunReport(null);
      } catch (error) {
        if (!mountedRef.current) return;
        setApplyResult(null);
        setErrorMessage(formatActionError("apply", error));
      } finally {
        if (mountedRef.current) setApplying(false);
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
              <MigrationModuleList
                intl={intl}
                selection={normalizedSelection}
                summary={scanResult.summary}
                disabled={isBusy}
                onUpdateSelection={updateSelection}
              />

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

      <ExternalMigrationCard intl={intl} onOpenWizard={handleOpenExternalWizard} />

      <KeychainConsentDialog
        intl={intl}
        open={consentModalOpen}
        onOpenChange={setConsentModalOpen}
        onCancel={() => setConsentModalOpen(false)}
        onConfirm={() => {
          setConsentModalOpen(false);
          void executeApply(true);
        }}
      />
    </div>
  );
}
