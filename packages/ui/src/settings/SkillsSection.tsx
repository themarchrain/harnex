/* eslint-disable max-lines -- 技能管理面板需共享筛选、安装与开关交互状态，集中维护更便于一致性 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Info,
  Lock,
  Plus,
  Trash2,
  UploadCloud,
  WandSparkles,
  X,
} from "lucide-react";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { Button } from "@/components/ui/button.js";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog.js";
import { Switch } from "@/components/ui/switch.js";
import type {
  CleanedStaleSkill,
  ZCodeProvider,
  SkillDiagnostic,
  SkillDiagnosticCode,
  SkillSummary,
  SkillsCapability,
  RemoteTarget,
} from "@zcode/shared";
import type { IServiceAccessor } from "@zcode/services";
import { ZCODE_AGENT_PROVIDER } from "@zcode/shared";
import type { CreateTaskRequest } from "@/app-shell/types.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { toast } from "@/components/ui/toast.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useConfigWorkspaceServicesResolution as useWorkspaceServicesResolution } from "@/workspace-config-catalog/index.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { buildSkillMentionMarkdown } from "@/mentions/mentionMarkdown.js";
import { filterSkillsForProvider } from "@/lib/skillSourceFilter.js";
import { invalidateDeferredDraftSessionForSkillChange } from "@/lib/zcodeDraftSkillInvalidation.js";
import { PluginStoreAvatar } from "@/settings/PluginStoreAvatar.js";
import { SettingsResourceHeaderActions } from "@/settings/SettingsResourceHeaderActions.js";
import { SettingsResourceGroupHeader } from "@/settings/SettingsResourceGroup.js";
import { SettingsBreadcrumbReporter } from "@/settings/SettingsHeaderBreadcrumb.js";
import {
  PluginInstallEmptyState,
  PluginLoadingState,
  PluginSearchEmptyState,
} from "@/settings/PluginInstallEmptyState.js";
import {
  resolvePluginDisplayName,
  resolveUniquePluginListingByName,
} from "@/settings/pluginStoreListing.js";
import {
  buildSkillDirectoryGroups,
  computeGroupMasterState,
  countActiveOtherExternalSkills,
  countActiveSkills,
  describeCleanedStaleSkills,
  groupScopedSkillsBySource,
  matchesSkillQuery,
  selectPluginsForScope,
  selectSkillsForScope,
  type GroupMasterState,
  type SkillDirectoryGroup,
} from "@/settings/pluginCapabilityProjection.js";
import {
  formatRemoteSyncTargetLabel,
  shouldShowRemoteSyncActions,
  useSettingsDataSyncEntry,
} from "@/data-sync/index.js";
import { refreshSharedSkillStoreForWorkspace } from "@/lib/skillStoreRefresh.js";
import { buildSourceSettingsProjectionKey } from "@/settings/settingsSourceWorkspace.js";
import { usePluginManagementStore } from "@/store/pluginManagementStore.js";

function getWorkspaceBasename(workspacePath: string | null): string {
  if (!workspacePath) return "";
  return workspacePath.split(/[\\/]/u).filter(Boolean).at(-1) ?? workspacePath;
}

function formatSkillPublishedAt(timestamp: number | undefined): string | null {
  if (timestamp === undefined) {
    return null;
  }
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toISOString();
}

function SkillDetailField({
  label,
  value,
  mono = false,
  className = "",
}: {
  label: string;
  value: string | null | undefined;
  mono?: boolean;
  className?: string;
}) {
  if (!value) {
    return null;
  }
  return (
    <div className={`min-w-0 ${className}`}>
      <div className="text-ui-base font-medium text-foreground">{label}</div>
      <div
        className={[
          "mt-1 break-words text-ui-base text-foreground-subtle",
          mono ? "break-all font-mono" : "",
        ].join(" ")}
      >
        {value}
      </div>
    </div>
  );
}

function SkillPathDetailField({
  label,
  path,
  openLabel,
  onOpen,
}: {
  label: string;
  path: string;
  openLabel: string;
  onOpen: () => void;
}) {
  return (
    <div className="min-w-0 col-span-2">
      <div className="text-ui-base font-medium text-foreground">{label}</div>
      <div className="mt-1">
        <Button
          type="button"
          variant="link"
          size="sm"
          aria-label={openLabel}
          title={openLabel}
          className="inline-flex h-auto max-w-full items-baseline gap-1.5 whitespace-normal break-all px-0 py-0 text-left align-baseline font-mono text-ui-base font-normal text-foreground-subtle underline-offset-2 hover:text-foreground hover:underline"
          onClick={onOpen}
        >
          <span>{path}</span>
          <ExternalLink className="relative top-px size-3 shrink-0" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}

function GroupMasterSwitch({
  state,
  title,
  groupKey,
  onToggle,
}: {
  state: GroupMasterState;
  title: string;
  groupKey: string;
  onToggle: () => void;
}) {
  const checked = state.checked;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked === "mixed" ? "mixed" : checked ? "true" : "false"}
      aria-label={title}
      title={title}
      disabled={state.disabled}
      data-skill-group-master={groupKey}
      onClick={(event) => {
        event.stopPropagation();
        if (!state.disabled) onToggle();
      }}
      className={[
        "relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full p-px transition-colors outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused/30",
        state.disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
        checked === true
          ? "bg-primary"
          : checked === "mixed"
            ? "bg-primary/50"
            : "bg-primary/30",
      ].join(" ")}
    >
      <span
        className={[
          "pointer-events-none block size-4 rounded-full bg-primary-foreground ring-0 transition-transform",
          checked === true
            ? "translate-x-[14px]"
            : checked === "mixed"
              ? "translate-x-[7px]"
              : "translate-x-0",
        ].join(" ")}
        aria-hidden="true"
      />
    </button>
  );
}

interface SkillsSectionProps {
  workspacePath?: string | null;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  remoteTarget?: RemoteTarget;
  isWebRemoteControl?: boolean;
  scopeFilter: "user" | "workspace";
  searchQuery: string;
  onVisibleCountChange?: (count: number) => void;
  onCreateTask?: (request?: CreateTaskRequest) => void;
  onDetailOpenChange?: (open: boolean) => void;
  onOpenPluginStore?: () => void;
  showMarketplaceBreadcrumb?: boolean;
  reportDetailBreadcrumb?: boolean;
  /** Scope 选中在线远端设备的「用户」时为该设备；同步按钮只在此时显示。 */
  dataSyncSourceServerId?: string | null;
  unscopedServices?: IServiceAccessor;
  cacheAuthorityKey?: string;
}

export function SkillsSection({
  workspacePath,
  workspaceIdentity,
  remoteSessionId,
  remoteTarget,
  isWebRemoteControl = false,
  scopeFilter,
  searchQuery,
  onVisibleCountChange,
  onCreateTask,
  onDetailOpenChange,
  onOpenPluginStore,
  showMarketplaceBreadcrumb = false,
  reportDetailBreadcrumb = false,
  dataSyncSourceServerId,
  unscopedServices,
  cacheAuthorityKey,
}: SkillsSectionProps) {
  const { intl, locale } = useZCodeIntl();
  const platform = usePlatform();
  const plugins = usePluginManagementStore((state) => state.plugins);
  const installedPlugins = usePluginManagementStore((state) => state.installedPlugins);
  const availablePlugins = usePluginManagementStore((state) => state.availablePlugins);
  const pluginListingById = useMemo(
    () => new Map(availablePlugins.map((plugin) => [plugin.id, plugin.listing])),
    [availablePlugins],
  );
  const pluginWorkspacePath = usePluginManagementStore((state) => state.workspacePath);
  const pluginWorkspaceIdentity = usePluginManagementStore((state) => state.workspaceIdentity);
  const pluginConfigScope = usePluginManagementStore((state) => state.configScope);
  const initializePlugins = usePluginManagementStore((state) => state.initialize);
  // useConfirmDialog 是纯 Zustand selector（不含 useState），放在这里不会影响 SkillsSection
  // 既有的「按 useState 调用次序」单测桩（见下方 selectedSkill 附近的注释）。
  const confirmDialog = useConfirmDialog();
  const activeWorkspacePath = workspacePath ?? null;
  const activeWorkspaceIdentity = workspaceIdentity;
  const targetServiceResolution = useWorkspaceServicesResolution(
    activeWorkspacePath,
    remoteSessionId,
    activeWorkspaceIdentity,
    remoteTarget,
    { unscopedServices, forceUnscoped: Boolean(cacheAuthorityKey || unscopedServices) },
  );
  // PluginsSection 已把 Scope target 传入，但 Skills 仍从当前 ServiceProvider
  // 取服务，导致跨远程 host 误路由。技能读写改用同一 target 解析结果。
  const { pluginManagementService, skillsService } = targetServiceResolution.services;
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [capability, setCapability] = useState<SkillsCapability | null>(null);
  const [loadedSkillTargetKey, setLoadedSkillTargetKey] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const query = searchQuery;
  const [selectedSkill, setSelectedSkill] = useState<SkillSummary | null>(null);
  useEffect(() => {
    onDetailOpenChange?.(selectedSkill !== null);
  }, [onDetailOpenChange, selectedSkill]);
  const [diagnostics, setDiagnostics] = useState<SkillDiagnostic[]>([]);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [cleanedStaleSkills, setCleanedStaleSkills] = useState<CleanedStaleSkill[]>([]);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const latestRequestIdRef = useRef(0);
  const activeSkillTargetKey = buildSourceSettingsProjectionKey(
    activeWorkspacePath,
    activeWorkspaceIdentity,
    cacheAuthorityKey,
  );
  const projectionMatchesTarget =
    !activeWorkspacePath || loadedSkillTargetKey === activeSkillTargetKey;

  useEffect(() => {
    if (!activeWorkspacePath || !targetServiceResolution.rpcReady) return;
    void initializePlugins({
      workspacePath: activeWorkspacePath,
      workspaceIdentity: activeWorkspaceIdentity,
      authorityKey: cacheAuthorityKey,
      configScope: scopeFilter,
      pluginService: pluginManagementService,
    });
  }, [
    activeWorkspaceIdentity,
    activeWorkspacePath,
    cacheAuthorityKey,
    initializePlugins,
    pluginManagementService,
    scopeFilter,
    targetServiceResolution.rpcReady,
  ]);

  const workspaceLabel = getWorkspaceBasename(activeWorkspacePath);
  const connectedRemoteSyncTarget =
    targetServiceResolution.rpcReady &&
    shouldShowRemoteSyncActions({ remoteSessionId, remoteTarget, isWebRemoteControl }) &&
    activeWorkspacePath
      ? remoteTarget
      : null;
  const remoteSkillSyncTargetLabel = connectedRemoteSyncTarget
    ? formatRemoteSyncTargetLabel(connectedRemoteSyncTarget, activeWorkspacePath ?? "")
    : "";
  const dataSync = useSettingsDataSyncEntry({
    category: "skills",
    sourceServerId: dataSyncSourceServerId,
    onPushFinished: async () => {
      await Promise.all([refresh(), refreshSharedSkillStoreForCurrentWorkspace()]);
    },
  });

  const renderScopeLabel = useCallback(
    (skill: SkillSummary): string => {
      switch (skill.scope) {
        case "workspace":
          // workspace 作用域显示 workspace 名，没有 workspace 时退回到通用文案。
          return (
            workspaceLabel ||
            intl.formatMessage({
              id: "settings.skills.scope.workspaceFallback",
            })
          );
        case "plugin":
          return skill.pluginName?.trim()
            ? resolvePluginDisplayName(
                {
                  name: skill.pluginName,
                  listing:
                    (skill.pluginId ? pluginListingById.get(skill.pluginId) : undefined) ??
                    resolveUniquePluginListingByName(availablePlugins, skill.pluginName),
                },
                locale,
              )
            : intl.formatMessage({ id: "settings.skills.scope.plugin" });
        case "user":
        default:
          return intl.formatMessage({ id: "settings.skills.scope.personal" });
      }
    },
    [availablePlugins, intl, locale, pluginListingById, workspaceLabel],
  );

  const renderDiagnosticCodeLabel = useCallback(
    (code: SkillDiagnosticCode): string =>
      intl.formatMessage({ id: `settings.skills.diagnostics.code.${code}` }),
    [intl],
  );

  const loadSkills = useCallback(
    async (showBlockingLoading: boolean, pruneStale = false) => {
      if (!targetServiceResolution.rpcReady) return;
      if (!activeWorkspacePath) {
        setSkills([]);
        setCapability(null);
        setDiagnostics([]);
        setError(null);
        setLoading(false);
        setLoadedSkillTargetKey("");
        return;
      }
      const requestTargetKey = buildSourceSettingsProjectionKey(
        activeWorkspacePath,
        activeWorkspaceIdentity,
        cacheAuthorityKey,
      );
      setLoading(showBlockingLoading);
      setError(null);
      const requestId = ++latestRequestIdRef.current;
      try {
        const result = await skillsService.list({
          workspacePath: activeWorkspacePath,
          workspaceIdentity: activeWorkspaceIdentity,
          provider: ZCODE_AGENT_PROVIDER,
          pruneStale,
          scopeFilter,
        });
        if (requestId !== latestRequestIdRef.current) {
          return;
        }
        setSkills(result.skills);
        setCapability(result.capability);
        setDiagnostics(result.diagnostics);
        if (pruneStale) {
          setCleanedStaleSkills(result.cleanedStaleSkills ?? []);
        }
        setLoadedSkillTargetKey(requestTargetKey);
        setLoading(false);
      } catch (loadError) {
        if (requestId !== latestRequestIdRef.current) {
          return;
        }
        setLoadedSkillTargetKey(requestTargetKey);
        setLoading(false);
        setError(loadError instanceof Error ? loadError.message : String(loadError));
      }
    },
    [
      activeWorkspaceIdentity,
      activeWorkspacePath,
      cacheAuthorityKey,
      scopeFilter,
      skillsService,
      targetServiceResolution.rpcReady,
    ],
  );

  useEffect(() => {
    if (!targetServiceResolution.rpcReady) {
      latestRequestIdRef.current += 1;
      setLoading(false);
      setError(null);
      return;
    }
    // 首屏或切换 Scope target 时必须显示阻塞 loading；手动刷新仍走后台刷新，
    // 避免有当前 target 数据时整块闪烁。
    setCleanedStaleSkills([]);
    void loadSkills(true);
  }, [activeWorkspacePath, loadSkills, targetServiceResolution.rpcReady]);

  const refresh = useCallback(async () => {
    await loadSkills(false, true);
  }, [loadSkills]);

  const refreshSharedSkillStoreForCurrentWorkspace = useCallback(async () => {
    await refreshSharedSkillStoreForWorkspace({
      workspacePath: activeWorkspacePath,
      workspaceIdentity: activeWorkspaceIdentity,
      skillsService,
    });
  }, [activeWorkspaceIdentity, activeWorkspacePath, skillsService]);

  const setEnabled = useCallback(
    async (skillId: string, enabled: boolean) => {
      if (!activeWorkspacePath) {
        return;
      }
      // 移除三方来源后，技能状态统一写入 ZCode Agent 上下文，避免旧 provider 前缀带来分桶漂移。
      const targetSkill = skills.find((skill) => skill.id === skillId);
      const effectiveProvider: ZCodeProvider = ZCODE_AGENT_PROVIDER;
      try {
        await skillsService.setEnabled({
          workspacePath: activeWorkspacePath,
          workspaceIdentity: activeWorkspaceIdentity,
          provider: effectiveProvider,
          scope: targetSkill?.scope,
          skillId,
          enabled,
        });
        await invalidateDeferredDraftSessionForSkillChange({
          workspacePath: activeWorkspacePath,
          workspaceIdentity: activeWorkspaceIdentity,
          reason: "settings-skill-enabled",
        });
        await Promise.all([loadSkills(false), refreshSharedSkillStoreForCurrentWorkspace()]);
      } catch (setEnabledError) {
        setError(
          setEnabledError instanceof Error ? setEnabledError.message : String(setEnabledError),
        );
      }
    },
    [
      activeWorkspaceIdentity,
      activeWorkspacePath,
      loadSkills,
      refreshSharedSkillStoreForCurrentWorkspace,
      skills,
      skillsService,
    ],
  );

  // 删除本地技能：plugin 作用域技能不可单独删除（由卸载插件管理），调用方已在 UI 层屏蔽其入口。
  // 复用应用根部已挂载的确认弹窗 store（useConfirmDialog），与子智能体删除流程保持一致。
  const handleDeleteSkill = useCallback(
    async (skill: SkillSummary) => {
      if (!activeWorkspacePath || skill.scope === "plugin") {
        return;
      }
      const confirmed = await confirmDialog({
        confirmVariant: "destructive",
        title: intl.formatMessage({ id: "settings.skills.delete.title" }),
        description: intl.formatMessage(
          { id: "settings.skills.delete.description" },
          { name: skill.name },
        ),
        confirmLabel: intl.formatMessage({ id: "common.delete" }),
      });
      if (!confirmed) {
        return;
      }
      try {
        await skillsService.deleteSkill({
          workspacePath: activeWorkspacePath,
          workspaceIdentity: activeWorkspaceIdentity,
          skillId: skill.id,
        });
        await invalidateDeferredDraftSessionForSkillChange({
          workspacePath: activeWorkspacePath,
          workspaceIdentity: activeWorkspaceIdentity,
          reason: "settings-skill-delete",
        });
        if (selectedSkill?.id === skill.id) {
          setSelectedSkill(null);
        }
        await loadSkills(false);
      } catch (deleteError) {
        setError(deleteError instanceof Error ? deleteError.message : String(deleteError));
      }
    },
    [
      activeWorkspaceIdentity,
      activeWorkspacePath,
      confirmDialog,
      intl,
      loadSkills,
      selectedSkill,
      skillsService,
    ],
  );

  const translateSource = useCallback(
    (id: string, values?: Record<string, string>) => intl.formatMessage({ id }, values),
    [intl],
  );

  const { directSkills, pluginSkills } = useMemo(() => {
    const allProviderSkills = filterSkillsForProvider(skills, ZCODE_AGENT_PROVIDER);
    const pluginStoreMatchesTarget =
      (pluginWorkspaceIdentity?.trim() || pluginWorkspacePath || "") ===
        (activeWorkspaceIdentity?.trim() || activeWorkspacePath || "") &&
      pluginConfigScope === scopeFilter;
    const scopedPlugins = pluginStoreMatchesTarget
      ? selectPluginsForScope(plugins, installedPlugins, scopeFilter)
      : [];
    const scopedPluginSkills = selectSkillsForScope(
      allProviderSkills,
      scopedPlugins,
      scopeFilter,
    ).filter((skill) => skill.scope === "plugin");
    const scopedDirectSkills = allProviderSkills.filter((skill) => {
      if (skill.scope === "plugin") return false;
      if (scopeFilter === "user") return skill.scope === "user";
      // 项目视图同时展示项目技能与全部全局技能，保持实际进入上下文的技能集合所见即所得。
      return skill.scope === "workspace" || skill.scope === "user";
    });
    return { directSkills: scopedDirectSkills, pluginSkills: scopedPluginSkills };
  }, [
    activeWorkspaceIdentity,
    activeWorkspacePath,
    installedPlugins,
    pluginWorkspaceIdentity,
    pluginWorkspacePath,
    pluginConfigScope,
    plugins,
    scopeFilter,
    skills,
  ]);

  const filteredDirectSkills = useMemo(
    () => directSkills.filter((skill) => matchesSkillQuery(skill, query)),
    [directSkills, query],
  );
  const filteredPluginSkills = useMemo(
    () => pluginSkills.filter((skill) => matchesSkillQuery(skill, query)),
    [pluginSkills, query],
  );
  const groupedPluginSkills = useMemo(
    () =>
      groupScopedSkillsBySource(filteredPluginSkills, "").filter(
        (group) => group.source === "plugin",
      ),
    [filteredPluginSkills],
  );
  const directoryGroups = useMemo(
    () =>
      buildSkillDirectoryGroups({
        skills: directSkills,
        scopeFilter,
        workspacePath: activeWorkspacePath,
        translate: translateSource,
      }),
    [activeWorkspacePath, directSkills, scopeFilter, translateSource],
  );
  const filteredSkillCount = filteredDirectSkills.length + filteredPluginSkills.length;
  const hasEmptySearchResult = Boolean(query.trim()) && filteredSkillCount === 0;
  const directInstalledSkillCount = directSkills.length;
  const hideInstalledGroup = Boolean(query.trim()) && filteredDirectSkills.length === 0;
  const pluginIconItemById = useMemo(
    () =>
      new Map(
        plugins.map((plugin) => [
          plugin.id,
          { name: plugin.name, listing: pluginListingById.get(plugin.id) },
        ]),
      ),
    [pluginListingById, plugins],
  );
  useEffect(() => {
    onVisibleCountChange?.(filteredSkillCount);
  }, [filteredSkillCount, onVisibleCountChange]);

  const isGroupExpanded = useCallback(
    (key: string, defaultOpen: boolean): boolean => {
      if (query.trim()) return true;
      return expandedGroups[key] ?? defaultOpen;
    },
    [expandedGroups, query],
  );
  const toggleGroupExpanded = useCallback((key: string, defaultOpen: boolean) => {
    setExpandedGroups((prev) => ({ ...prev, [key]: !(prev[key] ?? defaultOpen) }));
  }, []);

  const setGroupEnabled = useCallback(
    async (group: SkillDirectoryGroup, enabled: boolean) => {
      if (!activeWorkspacePath) {
        return;
      }
      const skillIds = group.skills
        .filter((skill) => !skill.overriddenBy)
        .map((skill) => skill.id);
      if (skillIds.length === 0) {
        return;
      }
      try {
        await skillsService.setBatchEnabled({
          workspacePath: activeWorkspacePath,
          workspaceIdentity: activeWorkspaceIdentity,
          provider: ZCODE_AGENT_PROVIDER,
          skillIds,
          enabled,
        });
        await invalidateDeferredDraftSessionForSkillChange({
          workspacePath: activeWorkspacePath,
          workspaceIdentity: activeWorkspaceIdentity,
          reason: "settings-skill-group-enabled",
        });
        await Promise.all([loadSkills(false), refreshSharedSkillStoreForCurrentWorkspace()]);
      } catch (batchError) {
        setError(batchError instanceof Error ? batchError.message : String(batchError));
      }
    },
    [
      activeWorkspaceIdentity,
      activeWorkspacePath,
      loadSkills,
      refreshSharedSkillStoreForCurrentWorkspace,
      skillsService,
    ],
  );
  const handleCreateSkill = () => {
    if (!activeWorkspacePath || !onCreateTask) {
      return;
    }
    const effectiveProvider: ZCodeProvider = ZCODE_AGENT_PROVIDER;
    const skillCreator = filterSkillsForProvider(skills, effectiveProvider).find(
      (skill) => skill.name === "skill-creator",
    );
    const markdown = buildSkillMentionMarkdown("skill-creator", skillCreator?.path);

    // v4 迁移删除旧 pendingComposerPrefill 后，这个入口仍手工操作 session
    // store，只剩返回聊天页的导航，skill-creator 文本没有进入新 Composer。统一委托
    // Root 的新任务入口，让草稿持久化、workspaceIdentity 隔离和 Composer 插入保持单一路径。
    onCreateTask({
      provider: effectiveProvider,
      initialPrompt: `${markdown} `,
      initialPromptMention: {
        id: `skill:${skillCreator?.id ?? "skill-creator"}`,
        category: "skills",
        label: "skill-creator",
        value: "skill-creator",
        markdown,
        ...(skillCreator?.description ? { description: skillCreator.description } : {}),
        ...(skillCreator
          ? {
              data: {
                path: skillCreator.path,
                scope: skillCreator.scope,
              },
            }
          : {}),
      },
    });
  };

  const detailSkill = selectedSkill
    ? (skills.find((skill) => skill.id === selectedSkill.id) ?? selectedSkill)
    : null;
  const selectedSkillPublishedAt = formatSkillPublishedAt(detailSkill?.metadata?.publishedAt);
  const openSkillFilePath = useCallback(
    async (path: string) => {
      const result = await platform.openInFileManager(path);
      if (!result.success) {
        toast(intl.formatMessage({ id: "appHeader.openInFileManagerFailed" }));
      }
    },
    [intl, platform],
  );

  // 诊断条数不等于加载失败的技能数；同一次扫描可以返回可用技能和多个目录级警告。
  // 按严重级别展示真实统计，避免把 warning 误报成“所有技能加载失败”。
  const diagnosticErrorCount = diagnostics.filter(
    (diagnostic) => diagnostic.severity === "error",
  ).length;
  const diagnosticWarningCount = diagnostics.length - diagnosticErrorCount;
  const diagnosticsSummary =
    diagnostics.length > 0
      ? intl.formatMessage(
          { id: "settings.skills.diagnostics.summary" },
          {
            errorCount: String(diagnosticErrorCount),
            warningCount: String(diagnosticWarningCount),
          },
        )
      : "";
  const renderSkillRow = (skill: SkillSummary) => {
    const pluginIconItem = skill.pluginId
      ? pluginIconItemById.get(skill.pluginId)
      : skill.pluginName
        ? {
            name: skill.pluginName,
            listing: resolveUniquePluginListingByName(availablePlugins, skill.pluginName),
          }
        : undefined;
    const overridden = Boolean(skill.overriddenBy);
    const overriddenPath =
      skill.overriddenBy?.displayPath ??
      skill.overriddenBy?.rootPath ??
      skill.overriddenBy?.label ??
      "";
    const overrideBadge = intl.formatMessage(
      { id: "settings.skills.skill.overriddenBadge" },
      { path: overriddenPath },
    );
    const overrideTitle = intl.formatMessage(
      { id: "settings.skills.skill.overriddenTitle" },
      { path: overriddenPath },
    );
    const overrideHint = intl.formatMessage(
      { id: "settings.skills.skill.overriddenHint" },
      { path: overriddenPath },
    );
    const deleteLabel = intl.formatMessage({ id: "common.delete" });
    const readonlyLabel = intl.formatMessage({ id: "settings.skills.skill.readonlyTooltip" });
    const switchTitle = overridden
      ? overrideTitle
      : skill.enabled
        ? intl.formatMessage({ id: "settings.skills.skill.switch.disable" })
        : intl.formatMessage({ id: "settings.skills.skill.switch.enable" });
    return (
      <div
        key={skill.id}
        data-skill-row={skill.id}
        data-skill-overridden={overridden ? "true" : undefined}
        className={[
          "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 transition-colors",
          overridden ? "bg-surface/50 opacity-60" : "hover:bg-hover",
        ].join(" ")}
      >
        {skill.scope === "plugin" && pluginIconItem ? (
          <PluginStoreAvatar item={pluginIconItem} className="size-9 bg-background" />
        ) : (
          <div
            className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-background text-foreground-subtle"
            aria-hidden="true"
          >
            <WandSparkles className="size-4" />
          </div>
        )}
        <div
          role="button"
          tabIndex={0}
          className="min-w-0 cursor-default rounded-md outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused focus-visible:ring-offset-2 focus-visible:ring-offset-card"
          onClick={() => setSelectedSkill(skill)}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              setSelectedSkill(skill);
            }
          }}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span
              className={[
                "truncate text-ui-base font-medium",
                overridden ? "text-foreground-subtle line-through" : "text-foreground",
              ].join(" ")}
            >
              {skill.name}
            </span>
            {overridden ? (
              <span
                data-skill-override-badge="true"
                className="shrink-0 rounded-md bg-background px-1.5 py-0.5 text-ui-xs text-foreground-subtle"
                title={overrideHint}
              >
                {overrideBadge}
              </span>
            ) : null}
          </div>
          <div className="mt-0.5 truncate text-ui-sm text-foreground-subtle">
            {skill.description ||
              intl.formatMessage({
                id: "settings.skills.noDescription",
              })}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {skill.scope === "plugin" ? null : (
            <>
              <span className="inline-flex" title={switchTitle}>
                <Switch
                  checked={overridden ? false : skill.enabled}
                  disabled={overridden}
                  aria-label={switchTitle}
                  data-skill-switch={skill.id}
                  onCheckedChange={(checked) => {
                    void setEnabled(skill.id, checked);
                  }}
                />
              </span>
              {skill.deletable === false ? (
                <span
                  data-skill-readonly="true"
                  className="flex size-7 shrink-0 items-center justify-center text-foreground-subtlest"
                  title={readonlyLabel}
                  aria-label={readonlyLabel}
                >
                  <Lock className="size-3.5" aria-hidden="true" />
                </span>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="shrink-0 text-foreground-subtle hover:bg-destructive/10 hover:text-destructive"
                  aria-label={deleteLabel}
                  title={deleteLabel}
                  data-skill-delete={skill.id}
                  onClick={() => void handleDeleteSkill(skill)}
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                </Button>
              )}
            </>
          )}
        </div>
      </div>
    );
  };

  // 分组头身同卡：列表区自带顶部分割线，底色用 card 与组头的 surface 轻微区分。
  const renderSkillRows = (groupSkills: SkillSummary[]) => (
    <div className="divide-y divide-border/50 border-t border-border bg-card">
      {groupSkills.map(renderSkillRow)}
    </div>
  );

  const renderDirectoryGroup = (group: SkillDirectoryGroup) => {
    const visibleSkills = group.skills.filter((skill) => matchesSkillQuery(skill, query));
    if (query.trim() && visibleSkills.length === 0) {
      return null;
    }
    const open = isGroupExpanded(group.key, true);
    const master = computeGroupMasterState(group);
    const masterTitle = translateSource(master.labelKey);
    const activeCount = countActiveSkills(group.skills);
    const defaultTag = intl.formatMessage({
      id: group.defaultEnabled
        ? "settings.skills.group.defaultEnabled"
        : "settings.skills.group.defaultDisabled",
    });
    return (
      <div
        key={group.key}
        data-skill-group={group.sourceId}
        data-skill-group-key={group.key}
        className="overflow-hidden rounded-xl border border-border bg-surface"
      >
        <div className="flex items-center justify-between gap-3 px-3 py-2">
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-2 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
            aria-expanded={open}
            data-skill-group-toggle={group.key}
            onClick={() => toggleGroupExpanded(group.key, true)}
          >
            {open ? (
              <ChevronDown className="size-3.5 shrink-0 text-foreground-subtle" aria-hidden="true" />
            ) : (
              <ChevronRight className="size-3.5 shrink-0 text-foreground-subtle" aria-hidden="true" />
            )}
            <span className="truncate text-ui-base font-medium text-foreground">
              {group.label}
            </span>
            {group.displayPath ? (
              <span className="truncate font-mono text-ui-sm text-foreground-subtle">
                {group.displayPath}
              </span>
            ) : null}
            <span className="shrink-0 rounded-md bg-background px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
              {defaultTag}
            </span>
          </button>
          <div className="flex shrink-0 items-center gap-2">
            <span className="text-ui-sm tabular-nums text-foreground-subtle">
              {activeCount} / {group.skills.length}
            </span>
            <GroupMasterSwitch
              state={master}
              title={masterTitle}
              groupKey={group.key}
              onToggle={() => void setGroupEnabled(group, master.checked !== true)}
            />
          </div>
        </div>
        {open ? renderSkillRows(visibleSkills) : null}
      </div>
    );
  };

  const renderMoreExternalGroups = () => {
    if (directoryGroups.otherGroups.length === 0) return null;
    const open = isGroupExpanded("more-external", false);
    const counts = countActiveOtherExternalSkills(directoryGroups.otherGroups);
    return (
      <div
        data-more-external-box="true"
        className="overflow-hidden rounded-xl border border-dashed border-border"
      >
        <div className="flex items-center justify-between gap-3 px-3 py-2">
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-2 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
            aria-expanded={open}
            data-more-external-toggle="true"
            onClick={() => toggleGroupExpanded("more-external", false)}
          >
            {open ? (
              <ChevronDown className="size-3.5 shrink-0 text-foreground-subtle" aria-hidden="true" />
            ) : (
              <ChevronRight className="size-3.5 shrink-0 text-foreground-subtle" aria-hidden="true" />
            )}
            <span className="truncate text-ui-base font-medium text-foreground">
              {intl.formatMessage(
                { id: "settings.skills.group.moreExternal" },
                { count: String(directoryGroups.otherGroups.length) },
              )}
            </span>
          </button>
          <div className="flex shrink-0 items-center gap-2">
            <span className="text-ui-sm tabular-nums text-foreground-subtle">
              {counts.active} / {counts.total}
            </span>
          </div>
        </div>
        {open ? (
          <div className="space-y-3 border-t border-dashed border-border p-2">
            {directoryGroups.otherGroups.map(renderDirectoryGroup)}
          </div>
        ) : null}
      </div>
    );
  };

  const renderPluginGroup = (group: (typeof groupedPluginSkills)[number]) => {
    const open = isGroupExpanded(group.id, true);
    const title = resolvePluginDisplayName(
      {
        name: group.label,
        listing:
          (group.pluginId ? pluginListingById.get(group.pluginId) : undefined) ??
          resolveUniquePluginListingByName(availablePlugins, group.label),
      },
      locale,
    );
    return (
      <section
        key={group.id}
        data-plugin-skill-group={group.id}
        className="overflow-hidden rounded-xl border border-border bg-surface"
      >
        <div className="px-3 py-2">
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
            aria-expanded={open}
            data-skill-group-toggle={group.id}
            onClick={() => toggleGroupExpanded(group.id, true)}
          >
            {open ? (
              <ChevronDown className="size-3.5 shrink-0 text-foreground-subtle" aria-hidden="true" />
            ) : (
              <ChevronRight className="size-3.5 shrink-0 text-foreground-subtle" aria-hidden="true" />
            )}
            <span className="min-w-0 flex-1 truncate text-ui-base font-medium text-foreground">
              {title}
            </span>
            <span className="shrink-0 text-ui-sm tabular-nums text-foreground-subtle">
              {group.skills.length}
            </span>
          </button>
        </div>
        {open ? renderSkillRows(group.skills) : null}
      </section>
    );
  };

  // 诊断与失效清理共用一条可折叠提示：带诊断时是琥珀色，只有清理时退回中性样式，
  // 避免顶部上下叠两块横幅。
  const renderSkillNotice = () => {
    const hasDiagnostics = targetServiceResolution.rpcReady && diagnostics.length > 0;
    const hasCleanedSkills = targetServiceResolution.rpcReady && cleanedStaleSkills.length > 0;
    if (!hasDiagnostics && !hasCleanedSkills) return null;
    const cleanedItems = describeCleanedStaleSkills(cleanedStaleSkills, {
      workspacePath: activeWorkspacePath,
    });
    const cleanedTitle = intl.formatMessage(
      { id: "settings.skills.staleCleanup.title" },
      { count: String(cleanedStaleSkills.length) },
    );
    const dismissLabel = intl.formatMessage({ id: "settings.skills.staleCleanup.dismiss" });
    const summary = [
      hasDiagnostics ? diagnosticsSummary : "",
      hasCleanedSkills ? cleanedTitle : "",
    ]
      .filter(Boolean)
      .join(" · ");
    const renderDismissButton = () => (
      <button
        type="button"
        data-stale-cleanup-dismiss="true"
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-foreground-subtle hover:bg-hover hover:text-foreground"
        aria-label={dismissLabel}
        title={dismissLabel}
        onClick={() => {
          setCleanedStaleSkills([]);
          if (diagnostics.length === 0) {
            setNoticeOpen(false);
          }
        }}
      >
        <X className="size-3.5" aria-hidden="true" />
      </button>
    );
    const renderCleanedChips = (expanded: boolean) => (
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        {cleanedItems.map((item) => (
          <span
            key={item.path}
            data-stale-skill-chip={item.name}
            title={item.path}
            className="inline-flex cursor-help items-center gap-1.5 rounded-md border border-border bg-card px-2 py-0.5 font-mono text-ui-sm text-foreground"
          >
            <span>{item.name}</span>
            <span className="text-foreground-subtlest">
              {expanded ? item.shortPath : item.sourceDir}
            </span>
          </span>
        ))}
      </span>
    );
    return (
      <div
        role={hasCleanedSkills ? "status" : undefined}
        data-stale-cleanup-banner={hasCleanedSkills ? "true" : undefined}
        data-skill-diagnostics-notice={hasDiagnostics ? "true" : undefined}
        className={[
          "overflow-hidden rounded-lg border text-ui-base text-foreground",
          hasDiagnostics ? "border-amber-500/40 bg-amber-500/10" : "border-border bg-surface",
        ].join(" ")}
      >
        <div className="flex items-center">
          <button
            type="button"
            data-skill-notice-toggle="true"
            className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
            onClick={() => setNoticeOpen((prev) => !prev)}
            aria-expanded={noticeOpen}
            aria-label={
              hasCleanedSkills
                ? undefined
                : noticeOpen
                  ? intl.formatMessage({
                      id: "settings.skills.diagnostics.collapse",
                    })
                  : intl.formatMessage({
                      id: "settings.skills.diagnostics.expand",
                    })
            }
          >
            {noticeOpen ? (
              <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
            )}
            {hasDiagnostics ? (
              <AlertTriangle className="size-3.5 shrink-0 text-amber-500" aria-hidden="true" />
            ) : (
              <Info className="size-3.5 shrink-0 text-foreground-subtle" aria-hidden="true" />
            )}
            <span
              className={
                hasCleanedSkills ? "shrink-0 font-medium" : "flex-1 truncate font-medium"
              }
            >
              {summary}
            </span>
            {hasCleanedSkills && !noticeOpen ? renderCleanedChips(false) : null}
          </button>
          {hasCleanedSkills && !hasDiagnostics && !noticeOpen ? (
            <div className="pr-1.5">{renderDismissButton()}</div>
          ) : null}
        </div>
        {noticeOpen ? (
          <div
            className={[
              "space-y-2 border-t px-3 py-2",
              hasDiagnostics ? "border-amber-500/30" : "border-border",
            ].join(" ")}
          >
            {hasCleanedSkills ? (
              <div data-stale-cleanup-detail="true" className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{cleanedTitle}</span>
                  {renderDismissButton()}
                </div>
                {renderCleanedChips(true)}
              </div>
            ) : null}
            {hasDiagnostics ? (
              <div data-skill-diagnostics-detail="true" className="space-y-1">
                {hasCleanedSkills ? (
                  <div className="border-t border-amber-500/30 pt-2 text-ui-sm font-medium">
                    {intl.formatMessage({ id: "settings.skills.diagnostics.detailTitle" })}
                  </div>
                ) : null}
                <ul className="space-y-1">
                  {diagnostics.map((diagnostic, index) => (
                    <li
                      key={`${diagnostic.code}-${diagnostic.path ?? "no-path"}-${index}`}
                      className="min-w-0"
                    >
                      <div className="flex flex-wrap items-baseline gap-x-2">
                        <span
                          className={
                            diagnostic.severity === "error"
                              ? "shrink-0 text-ui-xs font-semibold uppercase tracking-wide text-destructive"
                              : "shrink-0 text-ui-xs font-semibold uppercase tracking-wide text-amber-500"
                          }
                        >
                          {diagnostic.severity}
                        </span>
                        <span className="font-medium text-foreground">
                          {renderDiagnosticCodeLabel(diagnostic.code)}
                        </span>
                        {diagnostic.skillName ? (
                          <span className="text-foreground-subtle">· {diagnostic.skillName}</span>
                        ) : null}
                      </div>
                      <div className="mt-0.5 break-words text-foreground-subtle">
                        {diagnostic.message}
                      </div>
                      {diagnostic.path ? (
                        <div className="mt-0.5 break-all font-mono text-ui-xs text-foreground-subtle">
                          {diagnostic.path}
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  const skillHeaderActions = (
    <SettingsResourceHeaderActions
      onRefresh={() => Promise.all([refresh(), refreshSharedSkillStoreForCurrentWorkspace()])}
      onNew={handleCreateSkill}
      refreshing={loading}
      newActionId="settings.skills.create.open"
    />
  );
  const remoteSyncAction = dataSync.visible ? (
    <ControlHintTooltip title={intl.formatMessage({ id: "settings.skills.remoteSync.open" })}>
      <Button
        type="button"
        variant="outline"
        size="icon-lg"
        data-testid="data-sync-entry-skills"
        disabled={dataSync.disabled}
        aria-label={intl.formatMessage({
          id: "settings.skills.remoteSync.open",
        })}
        onClick={dataSync.open}
      >
        <UploadCloud className="size-3.5" aria-hidden="true" />
      </Button>
    </ControlHintTooltip>
  ) : null;

  return (
    <div className="space-y-4">
      {/* Bug 原因：独立 Skills 分区的详情是弹窗，不属于页面级导航；只有插件容器需要上报详情层级。 */}
      {reportDetailBreadcrumb && detailSkill ? (
        <SettingsBreadcrumbReporter
          items={
            showMarketplaceBreadcrumb
              ? [
                  {
                    label: intl.formatMessage({ id: "settings.plugins.title" }),
                    onSelect: () => setSelectedSkill(null),
                  },
                  { label: detailSkill.name },
                ]
              : [{ label: detailSkill.name }]
          }
          onSectionSelect={
            showMarketplaceBreadcrumb && onOpenPluginStore
              ? onOpenPluginStore
              : () => setSelectedSkill(null)
          }
        />
      ) : null}
      {remoteSyncAction ? <div className="flex justify-end">{remoteSyncAction}</div> : null}

      {connectedRemoteSyncTarget ? (
        <div className="rounded-lg border border-border bg-card px-3 py-2 text-ui-base text-foreground-subtle">
          {intl.formatMessage(
            { id: "settings.skills.remoteContext" },
            { target: remoteSkillSyncTargetLabel },
          )}
        </div>
      ) : null}

      {renderSkillNotice()}

      {targetServiceResolution.rpcReady && !capability?.userScopeAvailable ? (
        <div className="rounded-lg border border-border bg-card px-3 py-2 text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "settings.skills.userScopeDesktopOnly" })}
        </div>
      ) : null}

      {targetServiceResolution.rpcReady && error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-base text-destructive">
          {error}
        </div>
      ) : null}

      {!targetServiceResolution.rpcReady ? (
        <PluginLoadingState label={intl.formatMessage({ id: "common.connecting" })} />
      ) : loading || !projectionMatchesTarget ? (
        <PluginLoadingState label={intl.formatMessage({ id: "common.loading" })} />
      ) : hasEmptySearchResult ? (
        <PluginSearchEmptyState
          label={intl.formatMessage({
            id: "settings.plugin.skills.searchEmpty",
          })}
        />
      ) : (
        <div className="space-y-6">
          <section className={hideInstalledGroup ? "hidden" : "space-y-4"}>
            <div data-skills-plugin-direct-actions="true">
              <SettingsResourceGroupHeader
                actions={skillHeaderActions}
                count={filteredDirectSkills.length}
                title={intl.formatMessage({
                  id: "settings.plugin.skills.installed",
                })}
              />
              <p className="mt-1 text-ui-sm text-foreground-subtle">
                {intl.formatMessage({
                  id: "settings.skills.installed.description",
                })}
              </p>
            </div>
            {directInstalledSkillCount > 0 ? (
              <div className="space-y-3">
                {directoryGroups.projectGroups.map(renderDirectoryGroup)}
                {directoryGroups.primaryGroups.map(renderDirectoryGroup)}
                {renderMoreExternalGroups()}
              </div>
            ) : !query.trim() ? (
              <PluginInstallEmptyState
                title={intl.formatMessage({
                  id: "settings.plugin.skills.emptyInstalledTitle",
                })}
                description={intl.formatMessage({
                  id: "settings.plugin.skills.emptyInstalledDescription",
                })}
                actions={
                  <Button type="button" variant="default" size="lg" onClick={handleCreateSkill}>
                    <Plus data-icon="inline-start" aria-hidden="true" />
                    {intl.formatMessage({
                      id: "settings.plugin.skills.newSkill",
                    })}
                  </Button>
                }
              />
            ) : null}
          </section>
          {groupedPluginSkills.length > 0 ? (
            <section
              data-plugin-skills-section="true"
              className="space-y-4 border-t border-border pt-4"
            >
              <div>
                <SettingsResourceGroupHeader
                  count={groupedPluginSkills.reduce(
                    (total, group) => total + group.skills.length,
                    0,
                  )}
                  title={intl.formatMessage({
                    id: "settings.skills.plugin.sectionTitle",
                  })}
                />
                <p className="mt-1 text-ui-sm text-foreground-subtle">
                  {intl.formatMessage({
                    id: "settings.skills.plugin.sectionDescription",
                  })}
                </p>
              </div>
              <div className="space-y-3">
                {groupedPluginSkills.map(renderPluginGroup)}
              </div>
            </section>
          ) : null}
        </div>
      )}
      <Dialog
        open={selectedSkill !== null}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedSkill(null);
          }
        }}
      >
        <DialogContent className="max-h-[min(80vh,640px)] max-w-xl overflow-hidden p-0">
          {detailSkill ? (
            <div className="flex min-h-0 flex-col">
              <DialogHeader className="border-b border-popover-border px-4 pt-4 pb-3">
                <DialogTitle className="truncate pr-8 text-ui-lg">{detailSkill.name}</DialogTitle>
              </DialogHeader>
              <div className="min-h-0 space-y-4 overflow-auto px-4 py-5">
                <div className="grid gap-1.5">
                  <div className="text-ui-base font-medium text-foreground">
                    {intl.formatMessage({
                      id: "settings.skills.detail.description",
                    })}
                  </div>
                  <div className="max-h-40 overflow-auto whitespace-pre-wrap text-ui-base/relaxed text-foreground-subtle">
                    {detailSkill.description ||
                      intl.formatMessage({
                        id: "settings.skills.noDescription",
                      })}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-x-6 gap-y-3">
                  <SkillDetailField
                    label={intl.formatMessage({
                      id: "settings.skills.detail.scope",
                    })}
                    value={renderScopeLabel(detailSkill)}
                  />
                  <SkillDetailField
                    label={intl.formatMessage({
                      id: "settings.skills.detail.status",
                    })}
                    value={
                      detailSkill.enabled
                        ? intl.formatMessage({
                            id: "settings.skills.detail.enabled",
                          })
                        : intl.formatMessage({
                            id: "settings.skills.detail.disabled",
                          })
                    }
                  />
                  <SkillDetailField
                    label={intl.formatMessage({
                      id: "settings.skills.detail.version",
                    })}
                    value={detailSkill.metadata?.version}
                    mono
                  />
                  <SkillDetailField
                    label={intl.formatMessage({
                      id: "settings.skills.detail.slug",
                    })}
                    value={detailSkill.metadata?.slug}
                    mono
                  />
                  <SkillDetailField
                    label={intl.formatMessage({
                      id: "settings.skills.detail.publishedAt",
                    })}
                    value={selectedSkillPublishedAt}
                    mono
                  />
                  <SkillDetailField
                    label={intl.formatMessage({
                      id: "settings.skills.detail.ownerId",
                    })}
                    value={detailSkill.metadata?.ownerId}
                    mono
                    className="col-span-2"
                  />
                  <SkillPathDetailField
                    label={intl.formatMessage({
                      id: "settings.skills.detail.path",
                    })}
                    path={detailSkill.path}
                    openLabel={intl.formatMessage({
                      id: "settings.skills.detail.openPath",
                    })}
                    onOpen={() => void openSkillFilePath(detailSkill.path)}
                  />
                </div>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
      {dataSync.dialog}
    </div>
  );
}
