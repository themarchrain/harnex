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
import { CheckCircle2, LoaderCircle, ShieldAlert } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert.js";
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
  readErrorMessageDetail,
} from "./DataMigrationParts.js";
import { PortabilityWarningsNotice } from "./PortabilityWarningsNotice.js";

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
        const detail = readErrorMessageDetail(error);
        return detail || intl.formatMessage({ id: "settings.dataMigration.error.unsafePath" });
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
    <div data-testid="data-migration-section" className="space-y-5">
      <Card data-testid="data-migration-zcode-card">
        <CardHeader>
          <CardTitle className="text-base font-semibold">
            {intl.formatMessage({ id: "settings.dataMigration.zcode.title" })}
          </CardTitle>
          <CardDescription>
            {intl.formatMessage({ id: "settings.dataMigration.zcode.description" })}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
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
              {intl.formatMessage({ id: "settings.dataMigration.zcode.browseDir" })}
            </Button>
            <Button
              type="button"
              data-testid="data-migration-scan-btn"
              disabled={isBusy || sourceDir.trim().length === 0}
              onClick={() => void handleScan()}
            >
              {scanning ? (
                <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
              ) : null}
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
            <Alert variant="destructive" data-testid="data-migration-error">
              <ShieldAlert className="size-4" />
              <AlertDescription className="break-words">{errorMessage}</AlertDescription>
            </Alert>
          ) : null}

          {scanResult ? (
            <div data-testid="data-migration-scan-result" className="space-y-3">
              <PortabilityWarningsNotice
                warnings={scanResult.warnings}
                title={intl.formatMessage({ id: "settings.dataMigration.warnings.title" })}
                testId="data-migration-scan-warnings"
              />

              <MigrationModuleList
                intl={intl}
                selection={normalizedSelection}
                summary={scanResult.summary}
                disabled={isBusy}
                onUpdateSelection={updateSelection}
              />

              <RadioGroup
                value={strategy}
                onValueChange={handleStrategyChange}
                disabled={isBusy}
                className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-border pt-3 text-ui-xs"
              >
                {CONFLICT_STRATEGIES.map((item) => (
                  <label
                    key={item}
                    className="inline-flex cursor-pointer items-center gap-1.5 text-foreground"
                  >
                    <RadioGroupItem value={item} data-testid={`data-migration-strategy-${item}`} />
                    <span>
                      {intl.formatMessage({
                        id: `settings.dataMigration.strategy.${item}.label`,
                      })}
                    </span>
                  </label>
                ))}
              </RadioGroup>

              {dryRunReport ? (
                <div
                  data-testid="data-migration-dry-run-panel"
                  className="space-y-3 border-t border-border pt-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-ui-xs font-medium text-foreground-subtle">
                      {intl.formatMessage({ id: "settings.dataMigration.dryRun.title" })}
                    </div>
                    {dryRunReport.requiresKeychainConsent ? (
                      <span
                        data-testid="data-migration-dry-run-consent-hint"
                        className="text-ui-xs text-foreground-subtle"
                      >
                        {intl.formatMessage({
                          id: "settings.dataMigration.dryRun.keychainConsentRequiredHint",
                        })}
                      </span>
                    ) : null}
                  </div>
                  <MigrationRowsTable
                    intl={intl}
                    modules={dryRunReport.modules}
                    testId="data-migration-dry-run-table"
                    rowTestIdPrefix="data-migration-dry-run-row-"
                  />
                  <PortabilityWarningsNotice
                    warnings={dryRunReport.warnings}
                    title={intl.formatMessage({ id: "settings.dataMigration.warnings.title" })}
                    testId="data-migration-dry-run-warnings"
                  />
                </div>
              ) : null}

              {applyResult ? (
                <div
                  data-testid="data-migration-apply-result"
                  className="space-y-2.5 rounded-lg border border-border bg-surface p-3 text-ui-xs"
                >
                  <div className="flex items-center gap-2 text-ui-base font-medium text-foreground">
                    <CheckCircle2
                      className="size-4 shrink-0 text-success-surface-foreground"
                      aria-hidden="true"
                    />
                    <span>{intl.formatMessage({ id: "settings.dataMigration.result.title" })}</span>
                  </div>
                  <div className="text-foreground-subtle">
                    <span>
                      {intl.formatMessage({ id: "settings.dataMigration.result.snapshotLabel" })}
                    </span>{" "}
                    <code
                      data-testid="data-migration-snapshot-dir"
                      className="break-all font-mono text-foreground"
                    >
                      {applyResult.snapshotDir}
                    </code>
                  </div>
                  <MigrationRowsTable intl={intl} modules={applyResult.modules} />
                  <PortabilityWarningsNotice
                    warnings={applyResult.warnings}
                    title={intl.formatMessage({ id: "settings.dataMigration.warnings.title" })}
                    testId="data-migration-apply-warnings"
                  />
                  {applyResult.restartRecommended ? (
                    <p
                      data-testid="data-migration-restart-notice"
                      className="font-medium text-warning"
                    >
                      {intl.formatMessage({
                        id: "settings.dataMigration.result.restartRecommended",
                      })}
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  data-testid="data-migration-dry-run-btn"
                  disabled={isBusy || !hasSelectedModule}
                  onClick={() => void handlePreview()}
                >
                  {previewing ? (
                    <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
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
                    <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                  ) : null}
                  {intl.formatMessage({
                    id: applying
                      ? "settings.dataMigration.action.applying"
                      : "settings.dataMigration.action.apply",
                  })}
                </Button>
              </div>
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
