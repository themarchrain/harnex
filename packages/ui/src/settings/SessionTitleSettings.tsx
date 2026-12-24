import { useMemo, useState } from "react";
import { ZCODE_AGENT_PROVIDER, type AppSettings, type ModelSelection } from "@zcode/shared";
import {
  TID_SETTINGS_SESSION_TITLE_AUTO_GENERATE_SWITCH,
  TID_SETTINGS_SESSION_TITLE_MODEL_SELECT,
} from "@zcode/shared/test-ids";
import type { ModelSelectionView } from "@zcode/services";
import { ModelConfigSelect, type ModelSelectGroup } from "@/ModelConfigSelect.js";
import { Switch } from "@/components/ui/switch.js";
import { toast } from "@/components/ui/toast.js";
import { useModelSelectionServiceView } from "@/hooks/useModelSelectionView.js";
import { useSettings } from "@/hooks/useSettingService.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { buildRegistryModelSelectGroups } from "@/lib/modelSelectionGroups.js";
import { decodeCustomModelValue, encodeCustomModelValue } from "@/lib/zcodeCustomModelValue.js";
import { logger } from "@/logger.js";
import { SettingsRow } from "@/settings/SettingsPageParts.js";
import { formatProviderModelLabel } from "@/v4/composer/modelTriggerDisplay.js";

export const SESSION_TITLE_FOLLOW_MODEL_VALUE = "__session_title_follow_session_model__";

const UUID_PROVIDER_ID_PATTERN =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/i;

const MODEL_ITEM_NEVER_LOCKED = () => false;

export function isUuidLikeProviderId(value: string): boolean {
  return UUID_PROVIDER_ID_PATTERN.test(value.trim());
}

export function buildSessionTitleModelSelectGroups(
  view: ModelSelectionView,
  hiddenProviderLabel: string,
): ModelSelectGroup[] {
  return buildRegistryModelSelectGroups(ZCODE_AGENT_PROVIDER, view).map((group) => {
    const label = group.label.trim();
    if (label && !isUuidLikeProviderId(label)) {
      return group;
    }
    return { ...group, label: hiddenProviderLabel };
  });
}

export function resolveSessionTitleModelTriggerLabel(
  selection: ModelSelection | null | undefined,
  modelGroups: readonly ModelSelectGroup[],
  followLabel: string,
): string {
  if (!selection) return followLabel;
  const value = encodeCustomModelValue(selection.providerId, selection.modelId);
  const selectedGroup = modelGroups.find((group) =>
    group.items.some((item) => item.value === value),
  );
  const selectedItem = selectedGroup?.items.find((item) => item.value === value);
  const modelName = selectedItem?.name ?? selection.modelId;
  const groupLabel = selectedGroup?.label.trim();
  const providerName =
    groupLabel && groupLabel !== selection.providerId && !isUuidLikeProviderId(groupLabel)
      ? groupLabel
      : undefined;
  return formatProviderModelLabel(selection.providerId, providerName, modelName);
}

export function resolveSessionTitleModelSelectionPatch(
  value: string,
): Pick<AppSettings, "sessionTitleGenerationModelSelection"> | null {
  if (value === SESSION_TITLE_FOLLOW_MODEL_VALUE) {
    return { sessionTitleGenerationModelSelection: null };
  }
  const decoded = decodeCustomModelValue(value);
  if (!decoded?.modelName) return null;
  return {
    sessionTitleGenerationModelSelection: {
      providerId: decoded.providerId,
      modelId: decoded.modelName,
    },
  };
}

export function SessionTitleSettings() {
  const { intl } = useZCodeIntl();
  const services = useBaseWorkspaceServices();
  const { settings, loading, update } = useSettings({ services });
  const [saving, setSaving] = useState(false);
  const modelSelectionRead = useModelSelectionServiceView(services.modelSelectionService);
  const modelSelectionView =
    modelSelectionRead.state.status === "ready" ? modelSelectionRead.state.view : null;
  const hiddenProviderLabel = intl.formatMessage({
    id: "settings.sessionTitleCustomProvider",
  });
  const modelGroups = useMemo(
    () =>
      modelSelectionView
        ? buildSessionTitleModelSelectGroups(modelSelectionView, hiddenProviderLabel)
        : [],
    [hiddenProviderLabel, modelSelectionView],
  );
  const followLabel = intl.formatMessage({
    id: "settings.sessionTitleGenerationModelFollowSession",
  });
  const leadingItems = useMemo(
    () => [
      {
        key: SESSION_TITLE_FOLLOW_MODEL_VALUE,
        value: SESSION_TITLE_FOLLOW_MODEL_VALUE,
        name: followLabel,
      },
    ],
    [followLabel],
  );
  const titleEnabledLabel = intl.formatMessage({
    id: "settings.sessionTitleGeneration",
  });
  const titleModelLabel = intl.formatMessage({
    id: "settings.sessionTitleGenerationModel",
  });
  const selectedSelection = settings?.sessionTitleGenerationModelSelection ?? null;
  const modelValue = selectedSelection
    ? encodeCustomModelValue(selectedSelection.providerId, selectedSelection.modelId)
    : SESSION_TITLE_FOLLOW_MODEL_VALUE;
  const modelTriggerLabel = resolveSessionTitleModelTriggerLabel(
    selectedSelection,
    modelGroups,
    followLabel,
  );
  const disabled = loading || saving || !settings;

  const save = async (patch: Partial<AppSettings>) => {
    setSaving(true);
    try {
      await update(patch);
    } catch (error) {
      logger.warn("[settings] 保存会话标题设置失败", { error: String(error) });
      toast(intl.formatMessage({ id: "settings.sessionTitleGenerationSaveError" }));
    } finally {
      setSaving(false);
    }
  };

  const handleModelChange = (value: string) => {
    const patch = resolveSessionTitleModelSelectionPatch(value);
    if (!patch) return;
    void save(patch);
  };

  return (
    <>
      <SettingsRow
        searchId="settings.sessionTitleGeneration"
        controlLayout="wide"
        label={titleEnabledLabel}
        description={intl.formatMessage({
          id: "settings.sessionTitleGenerationDescription",
        })}
        control={
          <Switch
            data-testid={TID_SETTINGS_SESSION_TITLE_AUTO_GENERATE_SWITCH}
            aria-label={titleEnabledLabel}
            checked={settings?.sessionTitleGenerationEnabled !== false}
            disabled={disabled}
            onCheckedChange={(checked) => {
              void save({ sessionTitleGenerationEnabled: checked });
            }}
          />
        }
      />
      <SettingsRow
        searchId="settings.sessionTitleGenerationModel"
        controlLayout="wide"
        label={titleModelLabel}
        description={intl.formatMessage({
          id: "settings.sessionTitleGenerationModelDescription",
        })}
        control={
          <ModelConfigSelect
            modelGroups={modelGroups}
            normalizedValue={modelValue}
            triggerLabel={modelTriggerLabel}
            leadingItems={leadingItems}
            showManageModelsAction={false}
            lockReasonMessage=""
            isItemLocked={MODEL_ITEM_NEVER_LOCKED}
            onValueChange={handleModelChange}
            disabled={disabled}
            tooltipTitle={titleModelLabel}
            triggerTestId={TID_SETTINGS_SESSION_TITLE_MODEL_SELECT}
            contentSide="bottom"
            contentAlign="end"
            focusSelectorOnClose={null}
            labelVisibilityClassName="inline-flex min-w-0"
            triggerClassName="h-9 w-[260px] max-w-full min-w-0 justify-between rounded-lg border border-input-border bg-input bg-clip-border px-3 py-1.5 text-foreground hover:border-input-border-hover hover:bg-input focus-visible:border-input-border-focused focus-visible:bg-input-focused"
            triggerLabelClassName="inline-flex min-w-0 truncate text-left"
          />
        }
      />
    </>
  );
}
