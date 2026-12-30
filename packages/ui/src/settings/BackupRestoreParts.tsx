import { AlertTriangle, CheckCircle2, LoaderCircle, RefreshCw, ShieldAlert } from "lucide-react";
import {
  BACKUP_INVALID_ARCHIVE,
  BACKUP_INVALID_PASSWORD,
  BACKUP_PASSWORD_REQUIRED,
  DATA_PORTABILITY_MODULE_IDS,
  DATA_PORTABILITY_UNSAFE_PATH,
  type BackupArchiveManifest,
  type BackupExportResult,
  type DataPortabilityApplyResult,
  type DataPortabilityDryRunReport,
  type DataPortabilityLocalSummary,
  type DataPortabilityModuleId,
  type DataPortabilityModuleSelection,
} from "@zcode/shared";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert.js";
import { Button } from "@/components/ui/button.js";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { Input } from "@/components/ui/input.js";
import { cn } from "@/components/lib/utils.js";
import type { IntlInstance } from "@/i18n/IntlProvider.js";
import { useMinimumRefreshFeedback } from "@/settings/SettingsResourceHeaderActions.js";

export const MIN_PASSWORD_LENGTH = 8;
export const EMPTY_SELECTION: DataPortabilityModuleSelection = {
  sessions: false,
  settings: false,
  providers: false,
  includeApiKeys: false,
  agentAssets: false,
  memories: false,
};
export const DEFAULT_EXPORT_SELECTION: DataPortabilityModuleSelection = {
  ...EMPTY_SELECTION,
  sessions: true,
  settings: true,
  providers: true,
  agentAssets: true,
  memories: true,
};
export const getFileName = (filePath: string): string => filePath.split(/[/\\]/u).pop() || filePath;
export const hasAnyModule = (s: DataPortabilityModuleSelection): boolean =>
  DATA_PORTABILITY_MODULE_IDS.some((id) => s[id]);

export function formatArchiveDate(timestamp: number, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toISOString();
  }
}

export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const buildDefaultFileName = (encrypted: boolean): string => {
  const now = new Date();
  return `harnex-backup-${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}.${encrypted ? "harnex-backup" : "zip"}`;
};

function readErrorMessageDetail(error: unknown): string {
  if (error instanceof Error) return error.message.trim();
  if (typeof error === "object" && error !== null && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return message.trim();
  }
  return "";
}

export function formatPortabilityError(intl: IntlInstance, error: unknown): string {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;
  if (code === DATA_PORTABILITY_UNSAFE_PATH) {
    const detail = readErrorMessageDetail(error);
    return detail || intl.formatMessage({ id: "settings.backupRestore.error.unsafePath" });
  }
  if (code === BACKUP_INVALID_ARCHIVE) {
    const detail = readErrorMessageDetail(error);
    return detail || intl.formatMessage({ id: "settings.backupRestore.error.invalidArchive" });
  }
  const keyMap: Record<string, string> = {
    [BACKUP_PASSWORD_REQUIRED]: "settings.backupRestore.error.passwordRequired",
    [BACKUP_INVALID_PASSWORD]: "settings.backupRestore.error.invalidPassword",
  };
  const matched = typeof code === "string" ? keyMap[code] : undefined;
  if (matched) return intl.formatMessage({ id: matched });
  return intl.formatMessage(
    { id: "settings.backupRestore.error.generic" },
    { message: readErrorMessageDetail(error) || String(error) },
  );
}

export function formatModuleCount(
  intl: IntlInstance,
  moduleId: DataPortabilityModuleId,
  summary: DataPortabilityLocalSummary | null,
): string | null {
  if (!summary) return null;
  const spec: Record<DataPortabilityModuleId, [string, Record<string, number>]> = {
    sessions: ["sessions", { projects: summary.projectCount, sessions: summary.sessionCount }],
    settings: ["settings", { fields: summary.settingsFieldCount }],
    providers: ["providers", { providers: summary.providerCount }],
    agentAssets: ["agentAssets", { count: summary.agentAssetCount }],
    memories: ["memories", { workspaces: summary.memoryWorkspaceCount }],
  };
  const [name, values] = spec[moduleId];
  return intl.formatMessage({ id: `settings.backupRestore.module.${name}.count` }, values);
}

export function buildInitialRestoreSelection(
  manifest: BackupArchiveManifest,
  encrypted: boolean,
): DataPortabilityModuleSelection {
  const available = new Set(manifest.modules);
  const providers = available.has("providers");
  return {
    sessions: available.has("sessions"),
    settings: available.has("settings"),
    providers,
    includeApiKeys: providers && encrypted && manifest.includesApiKeys,
    agentAssets: available.has("agentAssets"),
    memories: available.has("memories"),
  };
}

interface ModuleCheckboxRowProps {
  id: string;
  testId: string;
  moduleId: DataPortabilityModuleId;
  checked: boolean;
  disabled: boolean;
  countText: string | null;
  unavailableLabel?: string;
  onCheckedChange: (checked: boolean) => void;
  intl: IntlInstance;
}

export function ModuleCheckboxRow(props: ModuleCheckboxRowProps) {
  const metaText = props.countText ?? props.unavailableLabel ?? null;
  return (
    <label
      htmlFor={props.id}
      className={cn(
        "flex items-center justify-between gap-3 border-b border-border py-2.5 group-last/row:border-b-0",
        props.disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
      )}
    >
      <span className="flex min-w-0 items-center gap-2.5">
        <Checkbox
          id={props.id}
          data-testid={props.testId}
          checked={props.checked}
          disabled={props.disabled}
          onCheckedChange={(next) => props.onCheckedChange(next === true)}
        />
        <span className="truncate text-ui-base text-foreground">
          {props.intl.formatMessage({
            id: `settings.backupRestore.module.${props.moduleId}.label`,
          })}
        </span>
      </span>
      {metaText ? (
        <span className="shrink-0 whitespace-nowrap text-ui-xs tabular-nums text-foreground-subtle">
          {metaText}
        </span>
      ) : null}
    </label>
  );
}

export function ApiKeySubRow(props: {
  id: string;
  testId: string;
  checked: boolean;
  disabled: boolean;
  count: number | null;
  labelId: string;
  onCheckedChange: (checked: boolean) => void;
  intl: IntlInstance;
}) {
  return (
    <label
      htmlFor={props.id}
      className={cn(
        "-mx-4 flex items-center justify-between gap-3 border-b border-border bg-surface/60 py-2.5 pl-10 pr-4",
        props.disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
      )}
    >
      <span className="flex min-w-0 items-center gap-2.5">
        <Checkbox
          id={props.id}
          data-testid={props.testId}
          checked={props.checked}
          disabled={props.disabled}
          onCheckedChange={(next) => props.onCheckedChange(next === true)}
        />
        <span className="truncate text-ui-base text-foreground">
          {props.intl.formatMessage({ id: props.labelId })}
        </span>
      </span>
      {props.count !== null ? (
        <span className="shrink-0 whitespace-nowrap text-ui-xs tabular-nums text-foreground-subtle">
          {props.intl.formatMessage(
            { id: "settings.backupRestore.module.includeApiKeys.count" },
            { count: props.count },
          )}
        </span>
      ) : null}
    </label>
  );
}

export function RestorePasswordForm(props: {
  testId: string;
  titleId: string;
  password: string;
  busy: boolean;
  errorText: string | null;
  onPasswordChange: (value: string) => void;
  onSubmit: (event: React.FormEvent) => void;
  intl: IntlInstance;
}) {
  return (
    <form
      data-testid={props.testId}
      onSubmit={props.onSubmit}
      className="space-y-2.5 border-t border-border pt-3.5"
    >
      <p className="text-ui-xs text-foreground-subtle">
        {props.intl.formatMessage({ id: props.titleId })}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          data-testid="backup-restore-password"
          type="password"
          autoComplete="current-password"
          value={props.password}
          disabled={props.busy}
          placeholder={props.intl.formatMessage({
            id: "settings.backupRestore.restore.passwordPlaceholder",
          })}
          onChange={(event) => props.onPasswordChange(event.currentTarget.value)}
          className="min-w-[220px] flex-1"
        />
        <Button
          type="submit"
          data-testid="backup-restore-unlock-submit"
          disabled={props.password.length === 0 || props.busy}
        >
          {props.busy ? (
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
          ) : null}
          {props.intl.formatMessage({
            id: props.busy
              ? "settings.backupRestore.restore.unlocking"
              : "settings.backupRestore.restore.unlockButton",
          })}
        </Button>
      </div>
      {props.errorText ? (
        <p data-testid="backup-restore-password-error" className="text-ui-xs text-destructive">
          {props.errorText}
        </p>
      ) : null}
    </form>
  );
}

export function WarningsNotice({
  warnings,
  title,
  testId,
}: {
  warnings: readonly string[];
  title: string;
  testId: string;
}) {
  if (warnings.length === 0) return null;
  return (
    <div
      data-testid={testId}
      className="space-y-1 rounded-lg border border-warning/35 bg-warning/10 px-3 py-2 text-ui-xs text-warning"
    >
      <div className="font-medium">{title}</div>
      <ul className="list-disc space-y-0.5 pl-4">
        {warnings.map((warning, index) => (
          <li key={`${warning}-${index}`} className="break-words">
            {warning}
          </li>
        ))}
      </ul>
    </div>
  );
}

interface ExportCardProps {
  summary: DataPortabilityLocalSummary | null;
  summaryLoading: boolean;
  summaryError: string | null;
  selection: DataPortabilityModuleSelection;
  password: string;
  confirmPassword: string;
  exporting: boolean;
  canExport: boolean;
  exportError: string | null;
  exportResult: BackupExportResult | null;
  onRefreshSummary: () => unknown;
  onUpdateSelection: (patch: Partial<DataPortabilityModuleSelection>) => void;
  onPasswordChange: (value: string) => void;
  onConfirmChange: (value: string) => void;
  onExport: () => void;
  intl: IntlInstance;
}

export function BackupExportCard(props: ExportCardProps) {
  const {
    summary,
    summaryLoading,
    summaryError,
    selection,
    password,
    confirmPassword,
    exporting,
    canExport,
    exportError,
    exportResult,
    onRefreshSummary,
    onUpdateSelection,
    onPasswordChange,
    onConfirmChange,
    onExport,
    intl,
  } = props;
  const refreshFeedback = useMinimumRefreshFeedback({ active: summaryLoading });
  const refreshLabel = intl.formatMessage({ id: "settings.backupRestore.export.refresh" });
  const sensitive = selection.includeApiKeys;
  const passwordTooShort = password.length > 0 && password.length < MIN_PASSWORD_LENGTH;
  const passwordMismatch = confirmPassword.length > 0 && password !== confirmPassword;
  const hintId = passwordTooShort
    ? "settings.backupRestore.export.passwordTooShort"
    : passwordMismatch
      ? "settings.backupRestore.export.passwordMismatch"
      : "settings.backupRestore.export.passwordHint";

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base font-semibold">
          {intl.formatMessage({ id: "settings.backupRestore.export.title" })}
        </CardTitle>
        <CardDescription>
          {intl.formatMessage({ id: "settings.backupRestore.export.description" })}
        </CardDescription>
        <CardAction>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="backup-export-refresh"
            disabled={refreshFeedback.refreshing}
            onClick={() => refreshFeedback.startRefresh(onRefreshSummary)}
          >
            <RefreshCw
              className={cn("size-3.5", refreshFeedback.refreshing && "animate-spin")}
              aria-hidden="true"
            />
            {refreshLabel}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-3">
        {summaryError ? (
          <Alert variant="warning" data-testid="backup-export-summary-error">
            <AlertTriangle className="size-4" />
            <AlertDescription className="space-y-1">
              <div>{intl.formatMessage({ id: "settings.backupRestore.export.summaryError" })}</div>
              <div className="break-words text-ui-xs">{summaryError}</div>
            </AlertDescription>
          </Alert>
        ) : null}
        <div className="border-t border-border">
          {DATA_PORTABILITY_MODULE_IDS.map((moduleId) => (
            <div key={moduleId} className="group/row">
              <ModuleCheckboxRow
                id={`backup-export-module-${moduleId}`}
                testId={`backup-export-module-${moduleId}`}
                moduleId={moduleId}
                checked={selection[moduleId]}
                disabled={exporting}
                countText={formatModuleCount(intl, moduleId, summary)}
                onCheckedChange={(checked) => onUpdateSelection({ [moduleId]: checked })}
                intl={intl}
              />
              {moduleId === "providers" ? (
                <ApiKeySubRow
                  id="backup-export-include-api-keys"
                  testId="backup-export-include-api-keys"
                  checked={selection.includeApiKeys}
                  disabled={!selection.providers || exporting}
                  count={summary ? summary.apiKeyCount : null}
                  labelId="settings.backupRestore.module.includeApiKeys.label"
                  onCheckedChange={(checked) => onUpdateSelection({ includeApiKeys: checked })}
                  intl={intl}
                />
              ) : null}
            </div>
          ))}
        </div>
        {sensitive ? (
          <div
            data-testid="backup-export-password-box"
            className="space-y-2 border-t border-border pt-3.5"
          >
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {(
                [
                  {
                    id: "backup-export-password-input",
                    testId: "backup-export-password",
                    labelId: "settings.backupRestore.export.passwordLabel",
                    placeholderId: "settings.backupRestore.export.passwordPlaceholder",
                    value: password,
                    onChange: onPasswordChange,
                  },
                  {
                    id: "backup-export-password-confirm-input",
                    testId: "backup-export-password-confirm",
                    labelId: "settings.backupRestore.export.passwordConfirmLabel",
                    placeholderId: "settings.backupRestore.export.passwordConfirmPlaceholder",
                    value: confirmPassword,
                    onChange: onConfirmChange,
                  },
                ] as const
              ).map((field) => (
                <div key={field.id} className="space-y-1">
                  <label htmlFor={field.id} className="block text-ui-xs text-foreground-subtle">
                    {intl.formatMessage({ id: field.labelId })}
                  </label>
                  <Input
                    id={field.id}
                    data-testid={field.testId}
                    type="password"
                    autoComplete="new-password"
                    value={field.value}
                    disabled={exporting}
                    placeholder={intl.formatMessage({ id: field.placeholderId })}
                    onChange={(e) => field.onChange(e.currentTarget.value)}
                  />
                </div>
              ))}
            </div>
            <p
              data-testid="backup-export-password-hint"
              className={cn(
                "text-ui-xs",
                passwordTooShort || passwordMismatch
                  ? "text-destructive"
                  : "text-foreground-subtle",
              )}
            >
              {intl.formatMessage({ id: hintId })}
            </p>
          </div>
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
              <div className="break-all font-mono text-ui-xs">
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
              <WarningsNotice
                warnings={exportResult.warnings ?? []}
                title={intl.formatMessage({ id: "settings.backupRestore.restore.warningsTitle" })}
                testId="backup-export-result-warnings"
              />
            </AlertDescription>
          </Alert>
        ) : null}
      </CardContent>
      <CardFooter className="flex-wrap justify-between gap-3 border-t border-border">
        <span data-testid="backup-export-format-hint" className="text-ui-xs text-foreground-subtle">
          {intl.formatMessage({
            id: sensitive
              ? "settings.backupRestore.export.formatEncrypted"
              : "settings.backupRestore.export.formatPlain",
          })}
        </span>
        <Button
          type="button"
          data-testid="backup-export-submit"
          disabled={!canExport}
          onClick={onExport}
        >
          {exporting ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" /> : null}
          {intl.formatMessage({
            id: exporting
              ? "settings.backupRestore.export.exporting"
              : sensitive
                ? "settings.backupRestore.export.submitEncrypted"
                : "settings.backupRestore.export.submitPlain",
          })}
        </Button>
      </CardFooter>
    </Card>
  );
}

export function DryRunPreviewBox({
  report,
  intl,
}: {
  report: DataPortabilityDryRunReport;
  intl: IntlInstance;
}) {
  return (
    <div data-testid="backup-restore-dry-run" className="space-y-3 border-t border-border pt-3.5">
      <div className="text-ui-xs font-medium text-foreground-subtle">
        {intl.formatMessage({ id: "settings.backupRestore.restore.dryRunTitle" })}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-ui-xs">
          <thead>
            <tr className="border-b border-border text-foreground-subtle">
              {(["module", "willAdd", "willSkip", "willOverwrite", "note"] as const).map(
                (col, idx) => (
                  <th
                    key={col}
                    className={cn(
                      "py-1.5 font-medium",
                      idx < 4 && "pr-3",
                      idx >= 1 && idx <= 3 && "text-right",
                    )}
                  >
                    {intl.formatMessage({ id: `settings.backupRestore.restore.table.${col}` })}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {report.modules.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-2 text-foreground-subtle">
                  {intl.formatMessage({ id: "settings.backupRestore.restore.table.empty" })}
                </td>
              </tr>
            ) : (
              report.modules.map((row) => (
                <tr key={row.moduleId} className="border-b border-border/60 last:border-b-0">
                  <td className="py-1.5 pr-3 text-foreground">
                    {intl.formatMessage({
                      id: `settings.backupRestore.module.${row.moduleId}.label`,
                    })}
                  </td>
                  <td className="py-1.5 pr-3 text-right tabular-nums text-success-surface-foreground">
                    +{row.willAdd}
                  </td>
                  <td className="py-1.5 pr-3 text-right tabular-nums text-foreground-subtle">
                    {row.willSkip}
                  </td>
                  <td
                    className={cn(
                      "py-1.5 pr-3 text-right tabular-nums",
                      row.willOverwrite > 0 ? "text-warning" : "text-foreground-subtle",
                    )}
                  >
                    {row.willOverwrite}
                  </td>
                  <td className="py-1.5 text-foreground-subtle">
                    {row.includesApiKeys
                      ? intl.formatMessage(
                          { id: "settings.backupRestore.restore.apiKeySummary" },
                          {
                            add: row.apiKeyAddCount ?? 0,
                            skip: row.apiKeySkipCount ?? 0,
                            overwrite: row.apiKeyOverwriteCount ?? 0,
                          },
                        )
                      : (row.note ?? "")}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <WarningsNotice
        warnings={report.warnings}
        title={intl.formatMessage({ id: "settings.backupRestore.restore.warningsTitle" })}
        testId="backup-restore-dry-run-warnings"
      />
    </div>
  );
}

export function RestoreReceiptAlert({
  result,
  intl,
}: {
  result: DataPortabilityApplyResult;
  intl: IntlInstance;
}) {
  return (
    <Alert data-testid="backup-restore-receipt" className="border-border bg-surface">
      <CheckCircle2 className="size-4 text-success-surface-foreground" />
      <AlertTitle>
        {intl.formatMessage({ id: "settings.backupRestore.restore.receiptTitle" })}
      </AlertTitle>
      <AlertDescription className="space-y-2">
        <div className="text-ui-xs">
          <span className="font-medium">
            {intl.formatMessage({ id: "settings.backupRestore.restore.receiptSnapshotLabel" })}
          </span>{" "}
          <span data-testid="backup-restore-receipt-snapshot-dir" className="break-all font-mono">
            {result.snapshotDir}
          </span>
        </div>
        <div
          data-testid={
            result.restartRecommended ? "backup-restore-receipt-restart-hint" : undefined
          }
          className={cn(
            "text-ui-xs",
            result.restartRecommended ? "font-medium text-warning" : "text-foreground-subtle",
          )}
        >
          {intl.formatMessage({
            id: result.restartRecommended
              ? "settings.backupRestore.restore.receiptRestartHint"
              : "settings.backupRestore.restore.receiptNoChanges",
          })}
        </div>
        <WarningsNotice
          warnings={result.warnings}
          title={intl.formatMessage({ id: "settings.backupRestore.restore.warningsTitle" })}
          testId="backup-restore-receipt-warnings"
        />
      </AlertDescription>
    </Alert>
  );
}
