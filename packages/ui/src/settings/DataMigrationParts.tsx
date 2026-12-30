import { KeyRound } from "lucide-react";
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
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card.js";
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

export function readErrorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim().length > 0 ? error.message : String(error);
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
    <div className="space-y-2">
      {DATA_PORTABILITY_MODULE_IDS.map((moduleId) => (
        <div key={moduleId} className="space-y-2">
          <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-surface px-3 py-2.5">
            <Checkbox
              data-testid={`data-migration-module-${moduleId}`}
              checked={selection[moduleId]}
              disabled={disabled}
              onCheckedChange={(checked) => onUpdateSelection({ [moduleId]: checked === true })}
              className="mt-0.5"
            />
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-ui-base font-medium text-foreground">
                  {intl.formatMessage({ id: `settings.dataMigration.module.${moduleId}.label` })}
                </span>
                <Badge variant="secondary" data-testid={`data-migration-module-badge-${moduleId}`}>
                  {formatModuleBadge(intl, moduleId, summary)}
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
                selection.providers ? "" : "opacity-50"
              }`}
            >
              <Checkbox
                data-testid="data-migration-include-api-keys"
                checked={selection.includeApiKeys}
                disabled={!selection.providers || disabled}
                onCheckedChange={(checked) =>
                  onUpdateSelection({ includeApiKeys: checked === true })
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
                      { count: summary.apiKeyCount },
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
            onClick={onOpenWizard}
          >
            {intl.formatMessage({ id: "settings.dataMigration.external.openWizard" })}
          </Button>
        </div>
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
