import {
  resolveManagedPluginDisplay,
  type StorePluginItem,
} from "@/settings/pluginStoreListing.js";
import type {
  CleanedStaleSkill,
  SkillSummary,
  ZCodeCommand,
  ZCodeInstalledPluginSummary,
  ZCodePluginInfo,
  ZCodePluginScope,
} from "@zcode/shared";
import {
  PROJECT_SKILL_SOURCE_ID,
  SKILL_SOURCE_BY_ID,
  SKILL_SOURCE_DEFINITIONS,
  compareDocumentPluginPriority,
  isDeletableSkillSource,
  isDefaultEnabledSkillSource,
  isPluginCommand,
  isUserCommand,
} from "@zcode/shared";
import { pluginSearchMatches } from "@/settings/pluginSearch.js";

function canonicalPluginName(value: string): string {
  return value.trim().toLocaleLowerCase();
}

export function needsMcpAttention(resource: {
  authorization?: { authorizationUrl?: string };
}): boolean {
  return Boolean(resource.authorization?.authorizationUrl);
}

export function selectBuiltInPlugins(
  plugins: readonly ZCodePluginInfo[],
  installedPlugins: readonly ZCodeInstalledPluginSummary[],
): ZCodePluginInfo[] {
  const installedIds = new Set(installedPlugins.map((plugin) => plugin.id));
  return plugins.filter((plugin) => plugin.source === "official" && !installedIds.has(plugin.id));
}

export interface PluginSettingsGroups {
  installed: ZCodePluginInfo[];
  builtIn: ZCodePluginInfo[];
}

/**
 * 设置页只展示已物化的插件；Agent 为保留目标 Host 配置而返回的 missing 投影不能
 * 进入 Installed / Built-in，否则会出现“已安装分组 + 未安装状态”的矛盾行。
 */
export function partitionPluginsForSettings(
  plugins: readonly ZCodePluginInfo[],
  builtInPluginIds: ReadonlySet<string>,
): PluginSettingsGroups {
  const materializedPlugins = plugins.filter((plugin) => plugin.packageStatus !== "missing");
  return {
    installed: materializedPlugins.filter((plugin) => !builtInPluginIds.has(plugin.id)),
    builtIn: materializedPlugins
      .filter((plugin) => builtInPluginIds.has(plugin.id))
      .toSorted((left, right) => compareDocumentPluginPriority(left.id, right.id)),
  };
}

export function filterPluginsByQuery(
  plugins: readonly ZCodePluginInfo[],
  query: string,
  itemsById?: ReadonlyMap<string, StorePluginItem>,
  locale = "en-US",
): ZCodePluginInfo[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  if (!normalizedQuery) return [...plugins];
  return plugins.filter((plugin) => {
    const candidate = itemsById?.get(plugin.id);
    const item = candidate?.id === plugin.id ? candidate : undefined;
    const display = resolveManagedPluginDisplay(plugin, item, locale);
    return pluginSearchMatches(
      normalizedQuery,
      [plugin.name, plugin.id, plugin.marketplace, display.name, display.description],
      [
        plugin.name,
        item?.listing?.displayName,
        ...Object.values(item?.listing?.displayNameI18n ?? {}),
      ],
    );
  });
}

export function selectPluginsForScope(
  plugins: readonly ZCodePluginInfo[],
  _installedPlugins: readonly ZCodeInstalledPluginSummary[],
  _scope: ZCodePluginScope,
): ZCodePluginInfo[] {
  // User / Workspace 已经由 plugins/list(configScope) 返回各自的配置投影。
  // 这里不能再按 enabledSource/rootSource 做“归属”过滤，否则 Workspace 会丢掉继承 User
  // 的 Host inventory，User 也会被当前 Workspace override 污染后的来源字段误删。
  return [...plugins];
}

export function selectSkillsForScope(
  skills: readonly SkillSummary[],
  scopedPlugins: readonly Pick<ZCodePluginInfo, "id" | "name" | "enabled">[],
  scope: ZCodePluginScope,
): SkillSummary[] {
  const enabledPlugins = scopedPlugins.filter((plugin) => plugin.enabled);
  const scopedPluginIds = new Set(enabledPlugins.map((plugin) => plugin.id));
  const scopedPluginIdsByName = new Map<string, string[]>();
  for (const plugin of enabledPlugins) {
    const name = canonicalPluginName(plugin.name);
    scopedPluginIdsByName.set(name, [...(scopedPluginIdsByName.get(name) ?? []), plugin.id]);
  }
  return skills.filter((skill) => {
    if (skill.scope !== "plugin") {
      return skill.scope === scope;
    }
    if (skill.pluginId) return scopedPluginIds.has(skill.pluginId);
    const matchingIds = skill.pluginName
      ? scopedPluginIdsByName.get(canonicalPluginName(skill.pluginName))
      : undefined;
    // 旧协议没有 pluginId 时，仅在名称唯一的兼容场景下回退，避免跨 marketplace 合并。
    return matchingIds?.length === 1;
  });
}

export function selectCommandsForScope(
  commands: readonly ZCodeCommand[],
  scopedPlugins: readonly Pick<ZCodePluginInfo, "id" | "name" | "enabled">[],
  scope: ZCodePluginScope,
): ZCodeCommand[] {
  const enabledPlugins = scopedPlugins.filter((plugin) => plugin.enabled);
  const scopedPluginIds = new Set(enabledPlugins.map((plugin) => plugin.id));
  const scopedPluginIdsByName = new Map<string, string[]>();
  for (const plugin of enabledPlugins) {
    const name = canonicalPluginName(plugin.name);
    scopedPluginIdsByName.set(name, [...(scopedPluginIdsByName.get(name) ?? []), plugin.id]);
  }
  return commands.filter((command) => {
    if (isUserCommand(command)) {
      return command.location.scope === (scope === "user" ? "user" : "project");
    }
    if (!isPluginCommand(command)) return false;
    const marketplace = command.pluginMarketplace?.trim() ?? "";
    const pluginId = `${command.pluginName.trim()}@${marketplace}`;
    if (marketplace) return scopedPluginIds.has(pluginId);
    const matchingIds = scopedPluginIdsByName.get(canonicalPluginName(command.pluginName));
    return matchingIds?.length === 1;
  });
}

export interface SkillSourceGroup {
  id: string;
  label: string;
  pluginId?: string;
  skills: SkillSummary[];
  source: "direct" | "plugin";
}

export function groupScopedSkillsBySource(
  skills: readonly SkillSummary[],
  directLabel: string,
): SkillSourceGroup[] {
  const direct: SkillSummary[] = [];
  const pluginGroups = new Map<string, SkillSourceGroup>();
  for (const skill of skills) {
    if (skill.scope !== "plugin") {
      direct.push(skill);
      continue;
    }
    const pluginName = skill.pluginName?.trim();
    if (!pluginName) continue;
    const pluginId = skill.pluginId?.trim();
    const id = pluginId || canonicalPluginName(pluginName);
    const group = pluginGroups.get(id) ?? {
      id: `plugin:${id}`,
      label: pluginName,
      ...(pluginId ? { pluginId } : {}),
      skills: [],
      source: "plugin" as const,
    };
    group.skills.push(skill);
    pluginGroups.set(id, group);
  }
  return [
    ...(direct.length > 0
      ? [
          {
            id: "direct",
            label: directLabel,
            skills: direct,
            source: "direct" as const,
          },
        ]
      : []),
    ...Array.from(pluginGroups.values()).sort((left, right) =>
      left.label.localeCompare(right.label),
    ),
  ];
}

const PRIMARY_USER_SOURCE_IDS = [
  "harnex-home",
  "agents-home",
  "codex-home",
  "claude-home",
];

const SOURCE_LABEL_KEYS: Record<string, string> = {
  [PROJECT_SKILL_SOURCE_ID]: "settings.skills.source.project",
  "harnex-home": "settings.skills.source.harnex-home",
  "agents-home": "settings.skills.source.agents-home",
  "codex-home": "settings.skills.source.codex-home",
  "claude-home": "settings.skills.source.claude-home",
};

export interface SkillDirectoryGroup {
  key: string;
  sourceId: string;
  tier: "project" | "primary" | "other-external";
  label: string;
  displayPath: string;
  defaultEnabled: boolean;
  deletable: boolean;
  skills: SkillSummary[];
}

export interface GroupMasterState {
  checked: boolean | "mixed";
  disabled: boolean;
  labelKey: string;
  controllableCount: number;
}

export type SkillSourceTranslate = (
  id: string,
  values?: Record<string, string>,
) => string;

function normalizePath(path: string): string {
  return path.replaceAll("\\", "/");
}

function workspaceBasename(workspacePath: string | null | undefined): string {
  if (!workspacePath) return "";
  return normalizePath(workspacePath).split("/").filter(Boolean).at(-1) ?? workspacePath;
}

function resolveSkillSourceId(skill: SkillSummary): string {
  if (skill.sourceId) return skill.sourceId;
  if (skill.scope === "workspace") return PROJECT_SKILL_SOURCE_ID;
  const candidatePath = normalizePath(skill.sourcePath ?? skill.path ?? "");
  for (const definition of SKILL_SOURCE_DEFINITIONS) {
    if (definition.scope !== "user") continue;
    const segment = `/${definition.segments.join("/")}/`;
    if (candidatePath.includes(segment)) return definition.id;
  }
  return "unknown";
}

function labelForSource(
  sourceId: string,
  fallback: string | undefined,
  translate: SkillSourceTranslate,
): string {
  const key = SOURCE_LABEL_KEYS[sourceId];
  if (key) return translate(key);
  const definition = SKILL_SOURCE_BY_ID[sourceId];
  return fallback || definition?.label || sourceId;
}

function groupKeyForSkill(sourceId: string, skill: SkillSummary): string {
  if (sourceId === PROJECT_SKILL_SOURCE_ID) {
    return `${sourceId}:${normalizePath(skill.rootPath ?? "")}`;
  }
  return sourceId;
}

export function buildSkillDirectoryGroups(params: {
  skills: readonly SkillSummary[];
  scopeFilter: "user" | "workspace";
  workspacePath?: string | null;
  translate: SkillSourceTranslate;
}): {
  projectGroups: SkillDirectoryGroup[];
  primaryGroups: SkillDirectoryGroup[];
  otherGroups: SkillDirectoryGroup[];
} {
  const { skills, scopeFilter, workspacePath, translate } = params;
  const grouped = new Map<string, SkillSummary[]>();
  for (const skill of skills) {
    if (skill.scope === "plugin") continue;
    if (scopeFilter === "user" && skill.scope !== "user") continue;
    const sourceId = resolveSkillSourceId(skill);
    const key = groupKeyForSkill(sourceId, skill);
    const entries = grouped.get(key) ?? [];
    entries.push(skill);
    grouped.set(key, entries);
  }

  const buildGroup = (
    key: string,
    sourceId: string,
    tier: SkillDirectoryGroup["tier"],
    groupSkills: SkillSummary[],
  ): SkillDirectoryGroup => {
    const sample = groupSkills[0];
    const definition = SKILL_SOURCE_BY_ID[sourceId];
    const defaultDisplayPath =
      tier === "project"
        ? workspaceBasename(workspacePath)
          ? `${workspaceBasename(workspacePath)}/.agents/skills`
          : ".agents/skills"
        : (definition?.displayPath ?? "");
    return {
      key,
      sourceId,
      tier,
      label: labelForSource(sourceId, sample?.sourceLabel ?? definition?.label, translate),
      displayPath: sample?.displayPath ?? defaultDisplayPath,
      defaultEnabled: sample?.defaultEnabled ?? isDefaultEnabledSkillSource(sourceId),
      deletable: sample?.deletable ?? isDeletableSkillSource(sourceId),
      skills: groupSkills,
    };
  };

  // 只保留扫描到技能的目录：未安装或已删空的目录不渲染空分组，交由空态卡片统一说明。
  const projectGroups: SkillDirectoryGroup[] = [];
  if (scopeFilter === "workspace") {
    const projectKeys = [...grouped.keys()]
      .filter((key) => key.startsWith(`${PROJECT_SKILL_SOURCE_ID}:`))
      .sort((left, right) => right.length - left.length);
    for (const key of projectKeys) {
      projectGroups.push(
        buildGroup(key, PROJECT_SKILL_SOURCE_ID, "project", grouped.get(key) ?? []),
      );
    }
  }

  const primaryGroups: SkillDirectoryGroup[] = [];
  for (const sourceId of PRIMARY_USER_SOURCE_IDS) {
    const groupSkills = grouped.get(sourceId);
    if (!groupSkills) continue;
    primaryGroups.push(buildGroup(sourceId, sourceId, "primary", groupSkills));
  }

  const otherGroups: SkillDirectoryGroup[] = [];
  const seenOther = new Set<string>();
  for (const definition of SKILL_SOURCE_DEFINITIONS) {
    if (definition.tier !== "other-external") continue;
    const groupSkills = grouped.get(definition.id);
    if (!groupSkills || groupSkills.length === 0) continue;
    seenOther.add(definition.id);
    otherGroups.push(buildGroup(definition.id, definition.id, "other-external", groupSkills));
  }
  for (const [key, groupSkills] of grouped) {
    if (seenOther.has(key) || key.startsWith(`${PROJECT_SKILL_SOURCE_ID}:`)) continue;
    if (PRIMARY_USER_SOURCE_IDS.includes(key)) continue;
    if (groupSkills.length === 0) continue;
    otherGroups.push(buildGroup(key, key, "other-external", groupSkills));
  }

  return { projectGroups, primaryGroups, otherGroups };
}

export function computeGroupMasterState(group: SkillDirectoryGroup): GroupMasterState {
  const controllable = group.skills.filter((skill) => !skill.overriddenBy);
  if (controllable.length === 0) {
    return {
      checked: false,
      disabled: true,
      labelKey: "settings.skills.group.toggle.allOverridden",
      controllableCount: 0,
    };
  }
  const enabledCount = controllable.filter((skill) => skill.enabled).length;
  if (enabledCount === 0) {
    return {
      checked: false,
      disabled: false,
      labelKey: "settings.skills.group.toggle.enableAll",
      controllableCount: controllable.length,
    };
  }
  if (enabledCount === controllable.length) {
    return {
      checked: true,
      disabled: false,
      labelKey: "settings.skills.group.toggle.disableAll",
      controllableCount: controllable.length,
    };
  }
  return {
    checked: "mixed",
    disabled: false,
    labelKey: "settings.skills.group.toggle.enableAllPartial",
    controllableCount: controllable.length,
  };
}

export function matchesSkillQuery(skill: SkillSummary, query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  return [skill.name, skill.description, skill.sourceLabel, skill.pluginName].some(
    (value) => value?.toLowerCase().includes(normalized),
  );
}

export function countActiveSkills(skills: readonly SkillSummary[]): number {
  return skills.filter((skill) => !skill.overriddenBy && skill.enabled).length;
}

export function countActiveOtherExternalSkills(groups: readonly SkillDirectoryGroup[]): {
  active: number;
  total: number;
} {
  const all = groups.flatMap((group) => group.skills);
  return {
    active: countActiveSkills(all),
    total: all.length,
  };
}

export interface CleanedStaleSkillDisplay {
  name: string;
  path: string;
  /** 收起态展示的来源目录，例如 ~/.claude。 */
  sourceDir: string;
  /** 展开态展示的短路径，例如 ~/.claude/skills/claude-review。 */
  shortPath: string;
}

function normalizePathForCompare(path: string): string {
  const normalized = normalizePath(path);
  return /^[A-Za-z]:\//u.test(normalized)
    ? `${normalized.charAt(0).toLowerCase()}${normalized.slice(1)}`
    : normalized;
}

function trimTrailingSeparators(path: string): string {
  const normalized = normalizePath(path);
  if (/^[A-Za-z]:\/?$/u.test(normalized)) {
    return `${normalized.slice(0, 2)}/`;
  }
  return normalized.length > 1 ? normalized.replace(/\/+$/u, "") : normalized;
}

/** 失效路径是 realpath，优先按当前工作区折叠项目目录，再命中注册表的用户目录改用 ~ 前缀展示。 */
export function describeCleanedStaleSkills(
  items: readonly CleanedStaleSkill[],
  context: { workspacePath?: string | null } = {},
): CleanedStaleSkillDisplay[] {
  const workspaceRoot = context.workspacePath
    ? trimTrailingSeparators(context.workspacePath)
    : "";
  const workspaceCompareRoot = workspaceRoot ? normalizePathForCompare(workspaceRoot) : "";
  const workspaceComparePrefix = workspaceCompareRoot
    ? workspaceCompareRoot.endsWith("/")
      ? workspaceCompareRoot
      : `${workspaceCompareRoot}/`
    : "";
  const workspaceBasename = workspaceRoot.split("/").filter(Boolean).at(-1) ?? "";
  const displayProjectName = /^[A-Za-z]:$/u.test(workspaceBasename) ? "" : workspaceBasename;
  return items.map((item) => {
    const normalizedItemPath = trimTrailingSeparators(normalizePath(item.path));
    const compareItemPath = normalizePathForCompare(normalizedItemPath);
    if (
      workspaceRoot &&
      (compareItemPath === workspaceCompareRoot ||
        compareItemPath.startsWith(workspaceComparePrefix))
    ) {
      const relativeSegments = normalizedItemPath
        .slice(workspaceRoot.length)
        .replace(/^\/+/u, "")
        .split("/")
        .filter(Boolean);
      const relativeDirectory = relativeSegments.slice(0, -1).join("/");
      const projectPrefix = displayProjectName ? `${displayProjectName}/` : "";
      if (
        relativeDirectory === ".agents/skills" ||
        relativeDirectory.startsWith(".agents/skills/")
      ) {
        return {
          name: item.name,
          path: item.path,
          sourceDir: `${projectPrefix}.agents/skills`,
          shortPath: `${projectPrefix}${relativeDirectory}`,
        };
      }
      return {
        name: item.name,
        path: item.path,
        sourceDir: displayProjectName || "…",
        shortPath: relativeDirectory ? `${projectPrefix}${relativeDirectory}` : displayProjectName,
      };
    }
    const segments = normalizedItemPath.split("/").filter(Boolean);
    const directory = `/${segments.slice(0, -1).join("/")}`;
    const definition = SKILL_SOURCE_DEFINITIONS.find(
      (candidate) =>
        candidate.scope === "user" && directory.includes(`/${candidate.segments.join("/")}/`),
    );
    if (!definition) {
      return {
        name: item.name,
        path: item.path,
        sourceDir: `…/${segments.at(-3) ?? ""}`,
        shortPath: `…/${segments.slice(-3, -1).join("/")}`,
      };
    }
    const root = definition.segments.join("/");
    const start = directory.indexOf(`/${root}/`);
    return {
      name: item.name,
      path: item.path,
      sourceDir: definition.displayPath.slice(0, definition.displayPath.lastIndexOf("/")),
      shortPath: `${definition.displayPath}${directory.slice(start + root.length + 1)}`,
    };
  });
}
