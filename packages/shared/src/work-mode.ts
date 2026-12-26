import {
  DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS,
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
} from "./plugin-marketplaces.js";
import { isUserFacingPlugin } from "./plugin-store-visibility.js";

export type WorkModeId = string;

export const DEFAULT_WORK_MODE_ID: WorkModeId = "coding";

export const WORK_MODE_ID_CODING: WorkModeId = "coding";
export const WORK_MODE_ID_OFFICE: WorkModeId = "office";

function officialPluginId(name: string): string {
  return `${name}@${ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID}`;
}

export const CODING_MODE_DEFAULT_DISABLED_OFFICIAL_PLUGIN_IDS: ReadonlySet<string> = new Set([
  officialPluginId("documents"),
  officialPluginId("pdf"),
  officialPluginId("presentations"),
  officialPluginId("spreadsheets"),
  officialPluginId("zcode-site"),
  officialPluginId("image-search"),
]);

export interface WorkModeDefinition {
  id: WorkModeId;
  labelKey: string;
  descriptionKey: string;
  defaultDisabledBuiltinPluginIds: readonly string[];
}

export const WORK_MODE_DEFINITIONS: readonly WorkModeDefinition[] = [
  {
    id: WORK_MODE_ID_CODING,
    labelKey: "settings.interfaceMode.coding",
    descriptionKey: "settings.interfaceMode.codingDescription",
    defaultDisabledBuiltinPluginIds: [...CODING_MODE_DEFAULT_DISABLED_OFFICIAL_PLUGIN_IDS],
  },
  {
    id: WORK_MODE_ID_OFFICE,
    labelKey: "settings.interfaceMode.office",
    descriptionKey: "settings.interfaceMode.officeDescription",
    defaultDisabledBuiltinPluginIds: [],
  },
];

export const WORK_MODE_REGISTRY: Readonly<Record<string, WorkModeDefinition>> = Object.fromEntries(
  WORK_MODE_DEFINITIONS.map((definition) => [definition.id, definition]),
);

export function listWorkModes(): readonly WorkModeDefinition[] {
  return WORK_MODE_DEFINITIONS;
}

export function getWorkModeDefinition(workMode: WorkModeId): WorkModeDefinition | undefined {
  return WORK_MODE_REGISTRY[normalizeWorkModeId(workMode)];
}

export function normalizeWorkModeId(value: unknown): WorkModeId {
  if (typeof value !== "string") return DEFAULT_WORK_MODE_ID;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return DEFAULT_WORK_MODE_ID;
  if (normalized === "general" || normalized === "concise") return WORK_MODE_ID_OFFICE;
  return normalized;
}

export function resolveDefaultBuiltinPluginEnabledForMode(
  workMode: WorkModeId,
  pluginId: string,
  defaultEnabledPlugins: ReadonlySet<string> = DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS,
): boolean {
  if (!defaultEnabledPlugins.has(pluginId)) return false;
  const definition = getWorkModeDefinition(normalizeWorkModeId(workMode));
  return !(definition?.defaultDisabledBuiltinPluginIds.includes(pluginId) ?? false);
}

export interface ResolveBuiltinPluginEnabledInput {
  pluginId: string;
  workMode?: WorkModeId;
  enabledPlugins?: Readonly<Record<string, boolean>>;
  modeEnabledPlugins?: Readonly<Record<string, Readonly<Record<string, boolean>>>>;
  workspaceEnabledPlugins?: Readonly<Record<string, boolean>>;
  defaultEnabledPlugins?: ReadonlySet<string>;
}

export function resolveBuiltinPluginEnabled(input: ResolveBuiltinPluginEnabledInput): boolean {
  const defaultEnabled =
    input.defaultEnabledPlugins ?? DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS;
  const workspaceOverride = hasOwnBoolean(input.workspaceEnabledPlugins, input.pluginId);
  if (workspaceOverride !== undefined) return workspaceOverride;

  if (!isUserFacingPlugin(input.pluginId)) {
    const explicit = hasOwnBoolean(input.enabledPlugins, input.pluginId);
    return explicit ?? defaultEnabled.has(input.pluginId);
  }

  const workMode = normalizeWorkModeId(input.workMode);
  const modeOverride = hasOwnBoolean(
    input.modeEnabledPlugins?.[workMode],
    input.pluginId,
  );
  if (modeOverride !== undefined) return modeOverride;

  const legacyOverride = hasOwnBoolean(input.enabledPlugins, input.pluginId);
  if (legacyOverride !== undefined) return legacyOverride;

  return resolveDefaultBuiltinPluginEnabledForMode(workMode, input.pluginId, defaultEnabled);
}

export interface ResolvePluginEnabledInput extends ResolveBuiltinPluginEnabledInput {
  source: "official" | "inline" | "cache" | string;
  defaultEnabled?: boolean;
}

export function resolvePluginEnabled(input: ResolvePluginEnabledInput): boolean {
  if (input.source === "official") {
    return resolveBuiltinPluginEnabled(input);
  }
  const explicit = hasOwnBoolean(input.enabledPlugins, input.pluginId);
  if (explicit !== undefined) return explicit;
  if (input.defaultEnabled !== undefined) return input.defaultEnabled;
  if (input.source === "inline") return true;
  return input.defaultEnabledPlugins?.has(input.pluginId) ?? false;
}

function hasOwnBoolean(
  record: Readonly<Record<string, boolean>> | undefined,
  key: string,
): boolean | undefined {
  if (!record || !Object.prototype.hasOwnProperty.call(record, key)) return undefined;
  const value = record[key];
  return typeof value === "boolean" ? value : undefined;
}
