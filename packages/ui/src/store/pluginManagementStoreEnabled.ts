import type { IPluginManagementService } from "@zcode/services";
import {
  DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS,
  isUserFacingPlugin,
  normalizeWorkModeId,
  resolveBuiltinPluginEnabled,
  resolveDefaultBuiltinPluginEnabledForMode,
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
  type ZCodePluginInfo,
  type ZCodePluginScope,
} from "@zcode/shared";
import { logger } from "@/logger.js";
import {
  buildWorkspaceKey,
  loadInto,
  notifyPluginManagementChange,
} from "@/store/pluginManagementStoreLoading.js";
import type { PluginManagementState } from "@/store/pluginManagementStore.js";

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type ModeEnabledPlugins = Record<string, Record<string, boolean>>;

interface ProjectionInput {
  workMode: string;
  modeEnabledPlugins: ModeEnabledPlugins;
  enabledPlugins: Record<string, boolean>;
  configScope: ZCodePluginScope | null;
}

function isModeManagedBuiltin(plugin: ZCodePluginInfo): boolean {
  return plugin.source === "official" && isUserFacingPlugin(plugin.id);
}

function isOfficialUserFacingPluginId(pluginId: string): boolean {
  return (
    pluginId.endsWith(`@${ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID}`) &&
    isUserFacingPlugin(pluginId)
  );
}

function cloneModeEnabledPlugins(map: ModeEnabledPlugins): ModeEnabledPlugins {
  return Object.fromEntries(
    Object.entries(map).map(([mode, entries]) => [mode, { ...entries }]),
  );
}

function updateModeOverride(
  map: ModeEnabledPlugins,
  workMode: string,
  pluginId: string,
  enabled: boolean,
  defaultEnabled: boolean,
): ModeEnabledPlugins {
  const next = cloneModeEnabledPlugins(map);
  const overrides = { ...(next[workMode] ?? {}) };
  if (enabled === defaultEnabled) {
    delete overrides[pluginId];
  } else {
    overrides[pluginId] = enabled;
  }
  if (Object.keys(overrides).length > 0) {
    next[workMode] = overrides;
  } else {
    delete next[workMode];
  }
  return next;
}

function clearLegacyOfficialOverrides(
  enabledPlugins: Record<string, boolean>,
  pluginIds?: readonly string[],
): Record<string, boolean> {
  const next = { ...enabledPlugins };
  const targets = pluginIds ? new Set(pluginIds) : null;
  for (const pluginId of Object.keys(next)) {
    if (targets && !targets.has(pluginId)) continue;
    if (isOfficialUserFacingPluginId(pluginId)) delete next[pluginId];
  }
  return next;
}

function projectPluginForWorkMode(
  plugin: ZCodePluginInfo,
  input: ProjectionInput,
): ZCodePluginInfo {
  if (!isModeManagedBuiltin(plugin)) return plugin;
  if (input.configScope === "workspace" && plugin.enabledSource === "workspace") return plugin;
  const enabled = resolveBuiltinPluginEnabled({
    pluginId: plugin.id,
    workMode: input.workMode,
    enabledPlugins: input.enabledPlugins,
    modeEnabledPlugins: input.modeEnabledPlugins,
    defaultEnabledPlugins: DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS,
  });
  return plugin.enabled === enabled ? plugin : { ...plugin, enabled };
}

function projectPluginsForWorkMode(
  plugins: ZCodePluginInfo[],
  input: ProjectionInput,
): ZCodePluginInfo[] {
  return plugins.map((plugin) => projectPluginForWorkMode(plugin, input));
}

function projectPluginsForReset(
  plugins: ZCodePluginInfo[],
  input: Pick<ProjectionInput, "workMode" | "configScope">,
): ZCodePluginInfo[] {
  return plugins.map((plugin) => {
    if (!isModeManagedBuiltin(plugin)) return plugin;
    if (input.configScope === "workspace" && plugin.enabledSource === "workspace") return plugin;
    const enabled = resolveDefaultBuiltinPluginEnabledForMode(
      input.workMode,
      plugin.id,
      DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS,
    );
    return plugin.enabled === enabled ? plugin : { ...plugin, enabled };
  });
}

export function hasWorkModeBuiltinOverrides(
  state: Pick<PluginManagementState, "workMode" | "modeEnabledPlugins" | "enabledPlugins">,
): boolean {
  const workMode = normalizeWorkModeId(state.workMode);
  const modeOverrides = state.modeEnabledPlugins[workMode];
  if (modeOverrides && Object.keys(modeOverrides).length > 0) return true;
  return Object.keys(state.enabledPlugins).some(isOfficialUserFacingPluginId);
}

export function syncWorkModeProjection(
  set: (partial: Partial<PluginManagementState>) => void,
  get: () => PluginManagementState,
  workMode: string,
): void {
  const normalized = normalizeWorkModeId(workMode);
  const current = get();
  if (current.workMode === normalized) return;
  set({
    workMode: normalized,
    plugins: projectPluginsForWorkMode(current.plugins, {
      workMode: normalized,
      modeEnabledPlugins: current.modeEnabledPlugins,
      enabledPlugins: current.enabledPlugins,
      configScope: current.configScope,
    }),
  });
}

interface ModeOperationTracker {
  latestId: number;
}

let nextModeOperationId = 0;
const modeOperationsByStore = new WeakMap<() => PluginManagementState, ModeOperationTracker>();

function beginModeOperation(get: () => PluginManagementState): number {
  let tracker = modeOperationsByStore.get(get);
  if (!tracker) {
    tracker = { latestId: 0 };
    modeOperationsByStore.set(get, tracker);
  }
  const id = ++nextModeOperationId;
  tracker.latestId = id;
  return id;
}

function isLatestModeOperation(get: () => PluginManagementState, id: number): boolean {
  return modeOperationsByStore.get(get)?.latestId === id;
}

function contextMatches(
  get: () => PluginManagementState,
  context: {
    workspacePath: string;
    workspaceIdentity: string | null;
    authorityKey: string | null;
    configScope: ZCodePluginScope | null;
  },
): boolean {
  const current = get();
  return (
    current.workspacePath === context.workspacePath &&
    current.workspaceIdentity === context.workspaceIdentity &&
    current.authorityKey === context.authorityKey &&
    current.configScope === context.configScope
  );
}

export async function setWorkModeOptimistically(
  set: (partial: Partial<PluginManagementState>) => void,
  get: () => PluginManagementState,
  workMode: string,
  pluginService: IPluginManagementService,
): Promise<boolean> {
  const state = get();
  const normalized = normalizeWorkModeId(workMode);
  if (!state.workspacePath) return false;
  if (state.workMode === normalized) return true;
  const context = {
    workspacePath: state.workspacePath,
    workspaceIdentity: state.workspaceIdentity,
    authorityKey: state.authorityKey,
    configScope: state.configScope,
  };
  const previous = {
    workMode: state.workMode,
    modeEnabledPlugins: state.modeEnabledPlugins,
    enabledPlugins: state.enabledPlugins,
    plugins: state.plugins,
  };
  const operationId = beginModeOperation(get);
  set({
    workMode: normalized,
    plugins: projectPluginsForWorkMode(state.plugins, {
      workMode: normalized,
      modeEnabledPlugins: state.modeEnabledPlugins,
      enabledPlugins: state.enabledPlugins,
      configScope: state.configScope,
    }),
    error: null,
    lastFailedPluginId: null,
  });
  try {
    const result = await pluginService.setWorkMode({
      workspacePath: state.workspacePath,
      ...(state.workspaceIdentity ? { workspaceIdentity: state.workspaceIdentity } : {}),
      workMode: normalized,
    });
    if (!contextMatches(get, context) || !isLatestModeOperation(get, operationId)) {
      return true;
    }
    set({
      workMode: normalizeWorkModeId(result.workMode),
      modeEnabledPlugins: result.modeEnabledPlugins ?? get().modeEnabledPlugins,
    });
    return true;
  } catch (error) {
    logger.error("[plugins] setWorkMode failed", { workMode: normalized, error: toMessage(error) });
    if (!contextMatches(get, context) || !isLatestModeOperation(get, operationId)) {
      return true;
    }
    set({
      ...previous,
      error: toMessage(error),
      lastFailedPluginId: null,
    });
    return false;
  }
}

export async function resetWorkModeBuiltinPluginsOptimistically(
  set: (partial: Partial<PluginManagementState>) => void,
  get: () => PluginManagementState,
  pluginService: IPluginManagementService,
): Promise<boolean> {
  const state = get();
  if (!state.workspacePath) return false;
  const workMode = normalizeWorkModeId(state.workMode);
  const context = {
    workspacePath: state.workspacePath,
    workspaceIdentity: state.workspaceIdentity,
    authorityKey: state.authorityKey,
    configScope: state.configScope,
  };
  const previous = {
    workMode: state.workMode,
    modeEnabledPlugins: state.modeEnabledPlugins,
    enabledPlugins: state.enabledPlugins,
    plugins: state.plugins,
  };
  const nextModeEnabledPlugins = cloneModeEnabledPlugins(state.modeEnabledPlugins);
  delete nextModeEnabledPlugins[workMode];
  const nextEnabledPlugins = clearLegacyOfficialOverrides(state.enabledPlugins);
  const operationId = beginModeOperation(get);
  set({
    modeEnabledPlugins: nextModeEnabledPlugins,
    enabledPlugins: nextEnabledPlugins,
    plugins: projectPluginsForReset(state.plugins, {
      workMode,
      configScope: state.configScope,
    }),
    error: null,
    lastFailedPluginId: null,
  });
  try {
    const result = await pluginService.resetWorkModeBuiltinPlugins({
      workspacePath: state.workspacePath,
      ...(state.workspaceIdentity ? { workspaceIdentity: state.workspaceIdentity } : {}),
      workMode,
    });
    if (!contextMatches(get, context) || !isLatestModeOperation(get, operationId)) {
      return true;
    }
    set({
      workMode: normalizeWorkModeId(result.workMode),
      modeEnabledPlugins: result.modeEnabledPlugins,
      enabledPlugins: nextEnabledPlugins,
      plugins: projectPluginsForReset(previous.plugins, {
        workMode: normalizeWorkModeId(result.workMode),
        configScope: state.configScope,
      }),
    });
    return true;
  } catch (error) {
    logger.error("[plugins] resetWorkModeBuiltinPlugins failed", {
      workMode,
      error: toMessage(error),
    });
    if (!contextMatches(get, context) || !isLatestModeOperation(get, operationId)) {
      return true;
    }
    set({
      ...previous,
      error: toMessage(error),
      lastFailedPluginId: null,
    });
    return false;
  }
}

let nextToggleRequestId = 0;
const requestsByStore = new WeakMap<() => PluginManagementState, Map<string, number>>();

function buildToggleRequestKey(input: {
  workspacePath: string;
  workspaceIdentity: string | null;
  authorityKey: string | null;
  configScope: ZCodePluginScope | null;
  pluginId: string;
}): string {
  const workspaceKey = buildWorkspaceKey(
    input.workspacePath,
    input.workspaceIdentity,
    input.authorityKey,
  );
  return `${workspaceKey}\u0000${input.configScope ?? "effective"}\u0000${input.pluginId}`;
}

export async function setPluginEnabledOptimistically(
  set: (partial: Partial<PluginManagementState>) => void,
  get: () => PluginManagementState,
  pluginId: string,
  enabled: boolean,
  pluginService: IPluginManagementService,
  scope: ZCodePluginScope = "user",
): Promise<boolean> {
  const { workspacePath, workspaceIdentity, authorityKey, configScope } = get();
  if (!workspacePath) return false;
  let activeToggleRequests = requestsByStore.get(get);
  if (!activeToggleRequests) {
    activeToggleRequests = new Map();
    requestsByStore.set(get, activeToggleRequests);
  }

  const requestKey = buildToggleRequestKey({
    workspacePath,
    workspaceIdentity,
    authorityKey,
    configScope,
    pluginId,
  });
  const requestId = ++nextToggleRequestId;
  activeToggleRequests.set(requestKey, requestId);
  const isCurrentRequest = (): boolean => {
    const current = get();
    return (
      activeToggleRequests.get(requestKey) === requestId &&
      current.workspacePath === workspacePath &&
      current.workspaceIdentity === workspaceIdentity &&
      current.authorityKey === authorityKey &&
      current.configScope === configScope &&
      current.togglingPluginId === pluginId
    );
  };

  const previousPlugin = get().plugins.find((plugin) => plugin.id === pluginId);
  const builtinModePath =
    scope === "user" &&
    previousPlugin !== undefined &&
    previousPlugin.source === "official" &&
    isUserFacingPlugin(pluginId);
  const previousModeEnabledPlugins = get().modeEnabledPlugins;
  const previousEnabledPlugins = get().enabledPlugins;
  const activeWorkMode = normalizeWorkModeId(get().workMode);
  const nextModeEnabledPlugins = builtinModePath
    ? updateModeOverride(
        previousModeEnabledPlugins,
        activeWorkMode,
        pluginId,
        enabled,
        resolveDefaultBuiltinPluginEnabledForMode(
          activeWorkMode,
          pluginId,
          DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS,
        ),
      )
    : previousModeEnabledPlugins;
  const nextEnabledPlugins = builtinModePath
    ? clearLegacyOfficialOverrides(previousEnabledPlugins, [pluginId])
    : previousEnabledPlugins;
  // 启停 RPC 和后续列表刷新存在可感知延迟。先投影最终状态，让开关立刻响应；失败时
  // 在 catch 中恢复快照，避免用户把正常的异步写入误判成“点了没反应”。
  set({
    togglingPluginId: pluginId,
    error: null,
    lastFailedPluginId: null,
    ...(previousPlugin
      ? {
          plugins: get().plugins.map((plugin) =>
            plugin.id === pluginId ? { ...plugin, enabled, enabledSource: scope } : plugin,
          ),
        }
      : {}),
    ...(builtinModePath
      ? {
          modeEnabledPlugins: nextModeEnabledPlugins,
          enabledPlugins: nextEnabledPlugins,
        }
      : {}),
  });

  try {
    const result = await pluginService.setPluginEnabled({
      workspacePath,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
      pluginId,
      enabled,
      scope,
    });
    if (!isCurrentRequest()) {
      notifyPluginManagementChange({
        owner: get,
        workspacePath,
        workspaceIdentity,
        authorityKey,
        scope,
      });
      return false;
    }
    set({
      plugins: get().plugins.map((plugin) =>
        plugin.id === pluginId ? { ...plugin, ...result.plugin, enabled: result.enabled } : plugin,
      ),
    });
    // 内置插件用户视图只写 modeEnabledPlugins，本地已乐观同步完整状态；
    // 不再等待全量列表/市场刷新阻塞主线程。
    if (!builtinModePath) {
      await loadInto(set, get, {
        workspacePath,
        workspaceIdentity,
        authorityKey,
        configScope,
        pluginService,
        fresh: true,
      });
      notifyPluginManagementChange({
        owner: get,
        workspacePath,
        workspaceIdentity,
        authorityKey,
        scope,
      });
    }
    return isCurrentRequest();
  } catch (error) {
    // 启停失败时必须返回 false 并恢复 optimistic projection，避免
    // 调用方继续刷新其它能力，或让界面把失败的切换误报成成功。
    logger.error("[plugins] setEnabled failed", { pluginId, enabled, error: toMessage(error) });
    if (isCurrentRequest()) {
      set({
        error: toMessage(error),
        lastFailedPluginId: pluginId,
        ...(previousPlugin
          ? {
              plugins: get().plugins.map((plugin) =>
                plugin.id === pluginId ? previousPlugin : plugin,
              ),
            }
          : {}),
        ...(builtinModePath
          ? {
              modeEnabledPlugins: previousModeEnabledPlugins,
              enabledPlugins: previousEnabledPlugins,
            }
          : {}),
      });
    }
    return false;
  } finally {
    if (isCurrentRequest()) {
      set({ togglingPluginId: null });
    }
    if (activeToggleRequests.get(requestKey) === requestId) {
      activeToggleRequests.delete(requestKey);
    }
  }
}
