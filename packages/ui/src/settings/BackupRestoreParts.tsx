import { CheckCircle2, KeyRound, Lock } from "lucide-react";
import {
  BACKUP_INVALID_ARCHIVE,
  BACKUP_INVALID_PASSWORD,
  BACKUP_PASSWORD_REQUIRED,
  DATA_PORTABILITY_MODULE_IDS,
  DATA_PORTABILITY_UNSAFE_PATH,
  type BackupArchiveManifest,
  type DataPortabilityApplyResult,
  type DataPortabilityDryRunReport,
  type DataPortabilityLocalSummary,
  type DataPortabilityModuleId,
  type DataPortabilityModuleSelection,
} from "@zcode/shared";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert.js";
import { Badge } from "@/components/ui/badge.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { Input } from "@/components/ui/input.js";
import { cn } from "@/components/lib/utils.js";
import type { IntlInstance } from "@/i18n/IntlProvider.js";

export const MIN_PASSWORD_LENGTH = 8;

export const DEFAULT_EXPORT_SELECTION: DataPortabilityModuleSelection = {
  sessions: true,
  settings: true,
  providers: true,
  includeApiKeys: false,
  agentAssets: true,
  memories: true,
};

export const EMPTY_SELECTION: DataPortabilityModuleSelection = {
  sessions: false,
  settings: false,
  providers: false,
  includeApiKeys: false,
  agentAssets: false,
  memories: false,
};

export const getFileName = (filePath: string): string => filePath.split(/[/\\]/u).pop() || filePath;

export const hasAnyModule = (selection: DataPortabilityModuleSelection): boolean =>
  DATA_PORTABILITY_MODULE_IDS.some((id) => selection[id]);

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

export function buildDefaultFileName(encrypted: boolean): string {
  const now = new Date();
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
  return `harnex-backup-${stamp}.${encrypted ? "harnex-backup" : "zip"}`;
}

export function formatPortabilityError(intl: IntlInstance, error: unknown): string {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;
  switch (code) {
    case BACKUP_PASSWORD_REQUIRED:
      return intl.formatMessage({ id: "settings.backupRestore.error.passwordRequired" });
    case BACKUP_INVALID_PASSWORD:
      return intl.formatMessage({ id: "settings.backupRestore.error.invalidPassword" });
    case BACKUP_INVALID_ARCHIVE:
      return intl.formatMessage({ id: "settings.backupRestore.error.invalidArchive" });
    case DATA_PORTABILITY_UNSAFE_PATH:
      return intl.formatMessage({ id: "settings.backupRestore.error.unsafePath" });
    default:
      return intl.formatMessage(
        { id: "settings.backupRestore.error.generic" },
        { message: error instanceof Error ? error.message : String(error) },
      );
  }
}

export function formatModuleCount(
  intl: IntlInstance,
  moduleId: DataPortabilityModuleId,
  summary: DataPortabilityLocalSummary | null,
): string | null {
  if (!summary) return null;
  switch (moduleId) {
    case "sessions":
      return intl.formatMessage(
        { id: "settings.backupRestore.module.sessions.count" },
        { projects: summary.projectCount, sessions: summary.sessionCount },
      );
    case "settings":
      return intl.formatMessage(
        { id: "settings.backupRestore.module.settings.count" },
        { fields: summary.settingsFieldCount },
      );
    case "providers":
      return intl.formatMessage(
        { id: "settings.backupRestore.module.providers.count" },
        { providers: summary.providerCount },
      );
    case "agentAssets":
      return intl.formatMessage(
        { id: "settings.backupRestore.module.agentAssets.count" },
        { count: summary.agentAssetCount },
      );
    case "memories":
      return intl.formatMessage(
        { id: "settings.backupRestore.module.memories.count" },
        { workspaces: summary.memoryWorkspaceCount },
      );
  }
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

export function ModuleCheckboxRow({
  id,
  testId,
  moduleId,
  checked,
  disabled,
  countText,
  unavailableLabel,
  onCheckedChange,
  intl,
}: {
  id: string;
  testId: string;
  moduleId: DataPortabilityModuleId;
  checked: boolean;
  disabled: boolean;
  countText: string | null;
  unavailableLabel?: string;
  onCheckedChange: (checked: boolean) => void;
  intl: IntlInstance;
}) {
  return (
    <label
      htmlFor={id}
      className={cn(
        "flex items-start gap-3 rounded-lg border border-border bg-surface px-3 py-2.5 transition-colors",
        disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer hover:bg-hover",
      )}
    >
      <Checkbox
        id={id}
        data-testid={testId}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(next) => onCheckedChange(next === true)}
        className="mt-0.5"
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 text-ui-base font-medium text-foreground">
          <span>
            {intl.formatMessage({ id: `settings.backupRestore.module.${moduleId}.label` })}
          </span>
          {countText ? <Badge variant="secondary">{countText}</Badge> : null}
          {!countText && unavailableLabel ? (
            <Badge variant="outline">{unavailableLabel}</Badge>
          ) : null}
        </div>
        <div className="mt-0.5 text-ui-xs text-foreground-subtle">
          {intl.formatMessage({ id: `settings.backupRestore.module.${moduleId}.description` })}
        </div>
      </div>
    </label>
  );
}

export function ApiKeySubRow({
  id,
  testId,
  checked,
  disabled,
  badgeText,
  count,
  descriptionId,
  onCheckedChange,
  intl,
}: {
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
      htmlFor={id}
      className={cn(
        "ml-7 flex items-start gap-3 rounded-lg border border-warning/35 bg-warning/10 px-3 py-2.5 transition-opacity",
        disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
      )}
    >
      <Checkbox
        id={id}
        data-testid={testId}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(next) => onCheckedChange(next === true)}
        className="mt-0.5"
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 text-ui-base font-medium text-warning">
          <KeyRound className="size-3.5" />
          <span>
            {intl.formatMessage({ id: "settings.backupRestore.module.includeApiKeys.label" })}
          </span>
          {badgeText ? (
            <Badge variant="outline" className="border-warning/40 text-warning">
              {badgeText}
            </Badge>
          ) : null}
          {count !== null ? (
            <Badge variant="secondary">
              {intl.formatMessage(
                { id: "settings.backupRestore.module.includeApiKeys.count" },
                { count },
              )}
            </Badge>
          ) : null}
        </div>
        <div className="mt-0.5 text-ui-xs text-foreground-subtle">
          {intl.formatMessage({ id: descriptionId })}
        </div>
      </div>
    </label>
  );
}

export function ExportPasswordBox({
  password,
  confirmPassword,
  valid,
  disabled,
  onPasswordChange,
  onConfirmChange,
  intl,
}: {
  password: string;
  confirmPassword: string;
  valid: boolean;
  disabled: boolean;
  onPasswordChange: (value: string) => void;
  onConfirmChange: (value: string) => void;
  intl: IntlInstance;
}) {
  return (
    <div
      data-testid="backup-export-password-box"
      className="space-y-3 rounded-lg border border-warning/40 bg-warning/10 p-3.5"
    >
      <div className="flex items-center gap-2 text-ui-base font-medium text-warning">
        <Lock className="size-4" />
        <span>{intl.formatMessage({ id: "settings.backupRestore.export.passwordBoxTitle" })}</span>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <label
            htmlFor="backup-export-password-input"
            className="block text-ui-xs text-foreground-subtle"
          >
            {intl.formatMessage({ id: "settings.backupRestore.export.passwordLabel" })}
          </label>
          <Input
            id="backup-export-password-input"
            data-testid="backup-export-password"
            type="password"
            autoComplete="new-password"
            value={password}
            disabled={disabled}
            placeholder={intl.formatMessage({
              id: "settings.backupRestore.export.passwordPlaceholder",
            })}
            onChange={(event) => onPasswordChange(event.currentTarget.value)}
          />
        </div>
        <div className="space-y-1">
          <label
            htmlFor="backup-export-password-confirm-input"
            className="block text-ui-xs text-foreground-subtle"
          >
            {intl.formatMessage({ id: "settings.backupRestore.export.passwordConfirmLabel" })}
          </label>
          <Input
            id="backup-export-password-confirm-input"
            data-testid="backup-export-password-confirm"
            type="password"
            autoComplete="new-password"
            value={confirmPassword}
            disabled={disabled}
            placeholder={intl.formatMessage({
              id: "settings.backupRestore.export.passwordConfirmPlaceholder",
            })}
            onChange={(event) => onConfirmChange(event.currentTarget.value)}
          />
        </div>
      </div>
      <p
        data-testid="backup-export-password-hint"
        className={cn("text-ui-xs", valid ? "text-success-surface-foreground" : "text-destructive")}
      >
        {intl.formatMessage({
          id: valid
            ? "settings.backupRestore.export.passwordValid"
            : "settings.backupRestore.export.passwordInvalid",
        })}
      </p>
    </div>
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
              <th className="py-1.5 pr-3 font-medium">
                {intl.formatMessage({ id: "settings.backupRestore.restore.table.module" })}
              </th>
              <th className="py-1.5 pr-3 font-medium">
                {intl.formatMessage({ id: "settings.backupRestore.restore.table.willAdd" })}
              </th>
              <th className="py-1.5 pr-3 font-medium">
                {intl.formatMessage({ id: "settings.backupRestore.restore.table.willSkip" })}
              </th>
              <th className="py-1.5 pr-3 font-medium">
                {intl.formatMessage({ id: "settings.backupRestore.restore.table.willOverwrite" })}
              </th>
              <th className="py-1.5 font-medium">
                {intl.formatMessage({ id: "settings.backupRestore.restore.table.note" })}
              </th>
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
        {result.restartRecommended ? (
          <div
            data-testid="backup-restore-receipt-restart-hint"
            className="text-ui-xs font-medium text-warning"
          >
            {intl.formatMessage({ id: "settings.backupRestore.restore.receiptRestartHint" })}
          </div>
        ) : (
          <div className="text-ui-xs text-foreground-subtle">
            {intl.formatMessage({ id: "settings.backupRestore.restore.receiptNoChanges" })}
          </div>
        )}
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
