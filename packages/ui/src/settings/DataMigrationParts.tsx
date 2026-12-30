import {
  DATA_PORTABILITY_MODULE_IDS,
  type DataPortabilityConflictStrategy,
  type DataPortabilityModuleDryRunRow,
  type DataPortabilityModuleId,
  type DataPortabilityModuleSelection,
  type ZCodeSourceScanResult,
} from "@zcode/shared";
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
import { Button } from "@/components/ui/button.js";
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from "@/components/ui/card.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import type { IntlInstance } from "@/i18n/IntlProvider.js";

export const DEFAULT_SELECTION: DataPortabilityModuleSelection = {
  sessions: true,
  settings: true,
  providers: true,
  includeApiKeys: false,
  agentAssets: true,
  memories: true,
};

export const CONFLICT_STRATEGIES: readonly DataPortabilityConflictStrategy[] = [
  "merge",
  "overwrite",
];

export function readErrorCode(error: unknown): string | null {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : null;
  }
  return null;
}

export function readErrorMessageDetail(error: unknown): string {
  if (error instanceof Error) return error.message.trim();
  if (typeof error === "object" && error !== null && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return message.trim();
  }
  return "";
}

export function readErrorMessage(error: unknown): string {
  return readErrorMessageDetail(error) || String(error);
}

export function formatModuleBadge(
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

export function formatRowNote(intl: IntlInstance, row: DataPortabilityModuleDryRunRow): string {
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

export function MigrationWarningsNotice({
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

export function MigrationRowsTable({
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
            <th className="py-1.5 pr-3 text-right font-medium">
              {intl.formatMessage({ id: "settings.dataMigration.dryRun.column.willAdd" })}
            </th>
            <th className="py-1.5 pr-3 text-right font-medium">
              {intl.formatMessage({ id: "settings.dataMigration.dryRun.column.willSkip" })}
            </th>
            <th className="py-1.5 pr-3 text-right font-medium">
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
              <td className="py-1.5 pr-3 text-foreground">
                {intl.formatMessage({ id: `settings.dataMigration.module.${row.moduleId}.label` })}
              </td>
              <td className="py-1.5 pr-3 text-right tabular-nums text-success-surface-foreground">
                +{row.willAdd}
              </td>
              <td className="py-1.5 pr-3 text-right tabular-nums text-foreground-subtle">
                {row.willSkip}
              </td>
              <td className="py-1.5 pr-3 text-right tabular-nums text-foreground-subtle">
                {row.willOverwrite}
              </td>
              <td className="py-1.5 text-foreground-subtle">{formatRowNote(intl, row)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function MigrationModuleList({
  intl,
  selection,
  summary,
  disabled,
  onUpdateSelection,
}: {
  intl: IntlInstance;
  selection: DataPortabilityModuleSelection;
  summary: ZCodeSourceScanResult["summary"];
  disabled: boolean;
  onUpdateSelection: (patch: Partial<DataPortabilityModuleSelection>) => void;
}) {
  return (
    <div className="border-t border-border">
      {DATA_PORTABILITY_MODULE_IDS.map((moduleId) => (
        <div key={moduleId} className="group/row">
          <label
            className={`flex items-center justify-between gap-3 border-b border-border py-2.5 group-last/row:border-b-0 ${
              disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer"
            }`}
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <Checkbox
                data-testid={`data-migration-module-${moduleId}`}
                checked={selection[moduleId]}
                disabled={disabled}
                onCheckedChange={(checked) => onUpdateSelection({ [moduleId]: checked === true })}
              />
              <span className="truncate text-ui-base text-foreground">
                {intl.formatMessage({ id: `settings.dataMigration.module.${moduleId}.label` })}
              </span>
            </span>
            <span
              data-testid={`data-migration-module-badge-${moduleId}`}
              className="shrink-0 whitespace-nowrap text-ui-xs tabular-nums text-foreground-subtle"
            >
              {formatModuleBadge(intl, moduleId, summary)}
            </span>
          </label>

          {moduleId === "providers" ? (
            <label
              className={`-mx-4 flex items-center justify-between gap-3 border-b border-border bg-surface/60 py-2.5 pl-10 pr-4 ${
                !selection.providers || disabled
                  ? "cursor-not-allowed opacity-50"
                  : "cursor-pointer"
              }`}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <Checkbox
                  data-testid="data-migration-include-api-keys"
                  checked={selection.includeApiKeys}
                  disabled={!selection.providers || disabled}
                  onCheckedChange={(checked) =>
                    onUpdateSelection({ includeApiKeys: checked === true })
                  }
                />
                <span className="truncate text-ui-base text-foreground">
                  {intl.formatMessage({
                    id: "settings.dataMigration.module.includeApiKeys.label",
                  })}
                </span>
              </span>
              <span
                data-testid="data-migration-api-keys-badge"
                className="shrink-0 whitespace-nowrap text-ui-xs tabular-nums text-foreground-subtle"
              >
                {intl.formatMessage(
                  { id: "settings.dataMigration.module.includeApiKeys.badge" },
                  { count: summary.apiKeyCount },
                )}
              </span>
            </label>
          ) : null}
        </div>
      ))}
    </div>
  );
}

export function ExternalMigrationCard({
  intl,
  onOpenWizard,
}: {
  intl: IntlInstance;
  onOpenWizard: () => void;
}) {
  return (
    <Card data-testid="data-migration-external-card">
      <CardHeader className="items-center">
        <CardTitle className="text-base font-semibold">
          {intl.formatMessage({ id: "settings.dataMigration.external.title" })}
        </CardTitle>
        <CardDescription>
          {intl.formatMessage({ id: "settings.dataMigration.external.description" })}
        </CardDescription>
        <CardAction className="self-center">
          <Button
            type="button"
            variant="outline"
            data-testid="data-migration-open-external-wizard-btn"
            onClick={onOpenWizard}
          >
            {intl.formatMessage({ id: "settings.dataMigration.external.openWizard" })}
          </Button>
        </CardAction>
      </CardHeader>
    </Card>
  );
}

export function KeychainConsentDialog({
  intl,
  open,
  onOpenChange,
  onCancel,
  onConfirm,
}: {
  intl: IntlInstance;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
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
            onClick={onCancel}
          >
            {intl.formatMessage({ id: "settings.dataMigration.keychainConsent.cancel" })}
          </AlertDialogCancel>
          <AlertDialogAction
            data-testid="data-migration-keychain-consent-confirm"
            onClick={(event) => {
              event.preventDefault();
              onConfirm();
            }}
          >
            {intl.formatMessage({ id: "settings.dataMigration.keychainConsent.confirm" })}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
