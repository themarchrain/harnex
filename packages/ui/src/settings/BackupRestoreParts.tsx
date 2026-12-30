import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Download,
  KeyRound,
  LoaderCircle,
  Lock,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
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
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { Input } from "@/components/ui/input.js";
import { cn } from "@/components/lib/utils.js";
import type { IntlInstance } from "@/i18n/IntlProvider.js";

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

export function formatPortabilityError(intl: IntlInstance, error: unknown): string {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;
  const keyMap: Record<string, string> = {
    [BACKUP_PASSWORD_REQUIRED]: "settings.backupRestore.error.passwordRequired",
    [BACKUP_INVALID_PASSWORD]: "settings.backupRestore.error.invalidPassword",
    [BACKUP_INVALID_ARCHIVE]: "settings.backupRestore.error.invalidArchive",
    [DATA_PORTABILITY_UNSAFE_PATH]: "settings.backupRestore.error.unsafePath",
  };
  const matched = typeof code === "string" ? keyMap[code] : undefined;
  if (matched) return intl.formatMessage({ id: matched });
  return intl.formatMessage(
    { id: "settings.backupRestore.error.generic" },
    { message: error instanceof Error ? error.message : String(error) },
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
  return (
    <label
      htmlFor={props.id}
      className={cn(
        "flex items-start gap-3 rounded-lg border border-border bg-surface px-3 py-2.5 transition-colors",
        props.disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer hover:bg-hover",
      )}
    >
      <Checkbox
        id={props.id}
        data-testid={props.testId}
        checked={props.checked}
        disabled={props.disabled}
        onCheckedChange={(next) => props.onCheckedChange(next === true)}
        className="mt-0.5"
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 text-ui-base font-medium text-foreground">
          <span>
            {props.intl.formatMessage({
              id: `settings.backupRestore.module.${props.moduleId}.label`,
            })}
          </span>
          {props.countText ? <Badge variant="secondary">{props.countText}</Badge> : null}
          {!props.countText && props.unavailableLabel ? (
            <Badge variant="outline">{props.unavailableLabel}</Badge>
          ) : null}
        </div>
        <div className="mt-0.5 text-ui-xs text-foreground-subtle">
          {props.intl.formatMessage({
            id: `settings.backupRestore.module.${props.moduleId}.description`,
          })}
        </div>
      </div>
    </label>
  );
}

export function ApiKeySubRow(props: {
  id: string;
  testId: string;
  checked: boolean;
  disabled: boolean;
  badgeText?: string;
  count: number | null;
  descriptionId: string;
  onCheckedChange: (checked: boolean) => void;
  intl: IntlInstance;
}) {
  return (
    <label
      htmlFor={props.id}
      className={cn(
        "ml-7 flex items-start gap-3 rounded-lg border border-warning/35 bg-warning/10 px-3 py-2.5 transition-opacity",
        props.disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
      )}
    >
      <Checkbox
        id={props.id}
        data-testid={props.testId}
        checked={props.checked}
        disabled={props.disabled}
        onCheckedChange={(next) => props.onCheckedChange(next === true)}
        className="mt-0.5"
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 text-ui-base font-medium text-warning">
          <KeyRound className="size-3.5" />
          <span>
            {props.intl.formatMessage({ id: "settings.backupRestore.module.includeApiKeys.label" })}
          </span>
          {props.badgeText ? (
            <Badge variant="outline" className="border-warning/40 text-warning">
              {props.badgeText}
            </Badge>
          ) : null}
          {props.count !== null ? (
            <Badge variant="secondary">
              {props.intl.formatMessage(
                { id: "settings.backupRestore.module.includeApiKeys.count" },
                { count: props.count },
              )}
            </Badge>
          ) : null}
        </div>
        <div className="mt-0.5 text-ui-xs text-foreground-subtle">
          {props.intl.formatMessage({ id: props.descriptionId })}
        </div>
      </div>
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
      className="space-y-3 rounded-lg border border-warning/40 bg-warning/10 p-3.5"
    >
      <div className="flex items-center gap-2 text-ui-base font-medium text-warning">
        <Lock className="size-4 shrink-0" />
        <span>{props.intl.formatMessage({ id: props.titleId })}</span>
      </div>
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
            <LoaderCircle className="size-3.5 animate-spin" />
          ) : (
            <KeyRound className="size-3.5" />
          )}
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

interface ExportCardProps {
  summary: DataPortabilityLocalSummary | null;
  summaryLoading: boolean;
  summaryError: string | null;
  selection: DataPortabilityModuleSelection;
  password: string;
  confirmPassword: string;
  passwordValid: boolean;
  exporting: boolean;
  canExport: boolean;
  exportError: string | null;
  exportResult: BackupExportResult | null;
  onRefreshSummary: () => void;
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
    passwordValid,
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
  const sensitive = selection.includeApiKeys;
  return (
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
            onClick={onRefreshSummary}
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
                  badgeText={intl.formatMessage({
                    id: "settings.backupRestore.module.includeApiKeys.badge",
                  })}
                  count={summary ? summary.apiKeyCount : null}
                  descriptionId="settings.backupRestore.module.includeApiKeys.description"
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
            className="space-y-3 rounded-lg border border-warning/40 bg-warning/10 p-3.5"
          >
            <div className="flex items-center gap-2 text-ui-base font-medium text-warning">
              <Lock className="size-4" />
              <span>
                {intl.formatMessage({ id: "settings.backupRestore.export.passwordBoxTitle" })}
              </span>
            </div>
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
                passwordValid ? "text-success-surface-foreground" : "text-destructive",
              )}
            >
              {intl.formatMessage({
                id: passwordValid
                  ? "settings.backupRestore.export.passwordValid"
                  : "settings.backupRestore.export.passwordInvalid",
              })}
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
            className={cn(sensitive && "border-warning/40 bg-warning/10 text-warning")}
          >
            {sensitive ? <Lock className="size-3" /> : <Archive className="size-3" />}
            {intl.formatMessage({
              id: sensitive
                ? "settings.backupRestore.export.formatEncrypted"
                : "settings.backupRestore.export.formatPlain",
            })}
          </Badge>
          <Button
            type="button"
            data-testid="backup-export-submit"
            disabled={!canExport}
            onClick={onExport}
          >
            {exporting ? (
              <LoaderCircle className="size-3.5 animate-spin" />
            ) : (
              <Download className="size-3.5" />
            )}
            {intl.formatMessage({
              id: exporting
                ? "settings.backupRestore.export.exporting"
                : sensitive
                  ? "settings.backupRestore.export.submitEncrypted"
                  : "settings.backupRestore.export.submitPlain",
            })}
          </Button>
        </div>
      </CardContent>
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
    <div
      data-testid="backup-restore-dry-run"
      className="space-y-3 rounded-lg border border-primary/35 bg-primary/10 p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-ui-base font-semibold text-foreground">
          {intl.formatMessage({ id: "settings.backupRestore.restore.dryRunTitle" })}
        </div>
        <Badge variant="outline">
          {intl.formatMessage({
            id:
              report.strategy === "merge"
                ? "settings.backupRestore.restore.strategyTagMerge"
                : "settings.backupRestore.restore.strategyTagOverwrite",
          })}
        </Badge>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-ui-xs">
          <thead>
            <tr className="border-b border-border text-foreground-subtle">
              {(["module", "willAdd", "willSkip", "willOverwrite", "note"] as const).map(
                (col, idx) => (
                  <th key={col} className={cn("py-1.5 font-medium", idx < 4 && "pr-3")}>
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
                <tr key={row.moduleId} className="border-b border-border/60">
                  <td className="py-1.5 pr-3 font-medium text-foreground">
                    {intl.formatMessage({
                      id: `settings.backupRestore.module.${row.moduleId}.label`,
                    })}
                  </td>
                  <td className="py-1.5 pr-3 tabular-nums text-success-surface-foreground">
                    +{row.willAdd}
                  </td>
                  <td className="py-1.5 pr-3 tabular-nums text-foreground-subtle">
                    {row.willSkip}
                  </td>
                  <td
                    className={cn(
                      "py-1.5 pr-3 tabular-nums",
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
      {report.warnings.length > 0 ? (
        <div className="space-y-1 rounded-md border border-warning/35 bg-warning/10 p-2.5 text-ui-xs text-warning">
          <div className="font-medium">
            {intl.formatMessage({ id: "settings.backupRestore.restore.warningsTitle" })}
          </div>
          <ul className="list-inside list-disc space-y-0.5">
            {report.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}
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
          <span data-testid="backup-restore-receipt-snapshot-dir" className="font-mono break-all">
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
        {result.warnings.length > 0 ? (
          <ul className="list-inside list-disc space-y-0.5 text-ui-xs text-warning">
            {result.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
