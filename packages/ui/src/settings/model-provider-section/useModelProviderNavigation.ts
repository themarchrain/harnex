import { useEffect, useMemo } from "react";
import type { ProviderSettingsFormProvider } from "@/lib/providerSettingsFormTypes.js";
import { getProviderFormLabel } from "@/lib/providerSettingsFormTypes.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type {
  ModelProviderNavGroup,
  ModelProviderNavItem,
} from "@/settings/model-provider-section/constants.js";
import { createCustomProviderNodeKey } from "@/settings/model-provider-section/utils.js";
import {
  sortModelProvidersForDisplay,
  type ProviderOrderView,
} from "@/lib/modelProviderOrdering.js";

export function useModelProviderNavigation({
  modelProviders,
  displayOrder,
  selectedNodeKey,
  setSelectedNodeKey,
  intl,
}: {
  modelProviders: ProviderSettingsFormProvider[];
  displayOrder?: ProviderOrderView;
  selectedNodeKey: string | null;
  setSelectedNodeKey: (key: string | null) => void;
  intl: ReturnType<typeof useZCodeIntl>["intl"];
}) {
  const visibleProviders = useMemo(() => {
    const listProviders = modelProviders.filter(
      (provider) => provider.config.group === "standard-personal",
    );
    return sortModelProvidersForDisplay(listProviders, displayOrder);
  }, [displayOrder, modelProviders]);

  const navigationGroups = useMemo<ModelProviderNavGroup[]>(
    () => [
      {
        id: "preset",
        title: intl.formatMessage({ id: "settingsSync.category.providers" }),
        items: visibleProviders.map(
          (provider): ModelProviderNavItem => ({
            key: createCustomProviderNodeKey(provider.providerId),
            type: "preset",
            presetId: provider.providerId,
            label: getProviderFormLabel(provider),
            provider,
            statusActive: provider.executable === true,
          }),
        ),
      },
    ],
    [intl, visibleProviders],
  );

  const navigationItems = useMemo(
    () => navigationGroups.flatMap((group) => group.items),
    [navigationGroups],
  );

  const itemByKey = useMemo(
    () => new Map(navigationItems.map((item) => [item.key, item])),
    [navigationItems],
  );

  const selectedNavItem = selectedNodeKey ? (itemByKey.get(selectedNodeKey) ?? null) : null;

  useEffect(() => {
    if (selectedNodeKey && itemByKey.has(selectedNodeKey)) {
      return;
    }
    setSelectedNodeKey(navigationItems[0]?.key ?? null);
  }, [itemByKey, navigationItems, selectedNodeKey, setSelectedNodeKey]);

  return {
    navigationGroups,
    navigationItems,
    selectedNavItem,
    navigationUnavailable: false,
  };
}
