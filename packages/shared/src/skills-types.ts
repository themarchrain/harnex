export type SkillScope = "workspace" | "user" | "plugin";

export interface SkillMetadata {
  slug?: string;
  version?: string;
  ownerId?: string;
  publishedAt?: number;
}

export interface SkillOverrideOrigin {
  sourceId: string;
  label: string;
  rootPath: string;
  displayPath?: string;
}

export interface SkillSummary {
  id: string;
  name: string;
  description: string;
  body: string;
  path: string;
  /**
   * 发现阶段命中的原始 SKILL.md 路径（未经 realpath 解析）。
   * 软链导入的技能里 `path` 是 realpath 后的目标文件，`sourcePath` 才指向 `~/.harnex/skills/<name>` 下的链接本体，
   * 删除时必须用它才能只删链接、不动目标。普通技能与 `path` 相同。
   */
  sourcePath?: string;
  scope: SkillScope;
  enabled: boolean;
  /** 目录来源注册表 ID；非用户/项目目录技能（如插件技能）可缺省。 */
  sourceId?: string;
  /** 目录来源展示名（例如 OpenCode、Codex CLI）。 */
  sourceLabel?: string;
  /** 技能所属目录根绝对路径。 */
  rootPath?: string;
  /** 目录展示路径（如 `~/.codex/skills`）。 */
  displayPath?: string;
  /** 该目录默认启用状态（用户/项目目录技能）。 */
  defaultEnabled?: boolean;
  /** 是否允许删除该目录下的技能（外部工具目录为 false）。 */
  deletable?: boolean;
  /** 被更高优先级同名已启用技能覆盖时的来源信息。 */
  overriddenBy?: SkillOverrideOrigin;
  /** plugin scope 时为来源插件名；其它 scope 留空。 */
  pluginName?: string;
  /** plugin scope 时为来源插件完整 ID（name@marketplace）；旧 payload 可缺省。 */
  pluginId?: string;
  metadata?: SkillMetadata;
}

export interface SkillsCapability {
  userScopeAvailable: boolean;
  userScopeReason?: "desktop_only";
}

export type SkillDiagnosticSeverity = "warning" | "error";

/** 与 zcode-cli `SkillDiagnosticCode` 同步。变动时一并改 apps/zcode-cli/packages/contracts/src/skills/index.ts。 */
export type SkillDiagnosticCode =
  | "skill_root_not_found"
  | "skill_scan_failed"
  | "skill_read_failed"
  | "skill_missing_frontmatter"
  | "skill_invalid_frontmatter"
  | "skill_missing_name"
  | "skill_invalid_name"
  | "skill_missing_description"
  | "skill_description_too_long"
  | "skill_unknown_frontmatter"
  | "skill_duplicate_name"
  | "skill_too_large"
  | "skill_not_found";

export interface SkillDiagnostic {
  code: SkillDiagnosticCode;
  severity: SkillDiagnosticSeverity;
  message: string;
  path?: string;
  skillName?: string;
}

export interface CleanedStaleSkill {
  name: string;
  path: string;
}

export interface SkillsListResult {
  skills: SkillSummary[];
  capability: SkillsCapability;
  diagnostics: SkillDiagnostic[];
  /** 本次刷新从显式启用配置中清理掉的失效路径（仅曾启用过的项）。 */
  cleanedStaleSkills?: CleanedStaleSkill[];
}

export interface SkillsPromptContext {
  prompt: string;
  activatedSkillNames: string[];
}

export type SkillSourceScope = "project" | "user";
export type SkillSourceTier = "project" | "primary" | "other-external";

export interface SkillSourceDefinition {
  readonly id: string;
  readonly scope: SkillSourceScope;
  readonly tier: SkillSourceTier;
  readonly label: string;
  readonly displayPath: string;
  readonly segments: readonly string[];
  readonly defaultEnabled: boolean;
  readonly deletable: boolean;
}

/**
 * 固定优先级顺序（数组顺序即优先级从高到低）：
 * 项目 `.agents/skills` > `~/.harnex/skills` > `~/.agents/skills` > `~/.codex/skills`
 * > `~/.claude/skills` > 其余外部工具全局目录（按名称稳定排序）。
 */
export const SKILL_SOURCE_DEFINITIONS: readonly SkillSourceDefinition[] = [
  {
    id: "project-agents",
    scope: "project",
    tier: "project",
    label: "Project skills",
    displayPath: ".agents/skills",
    segments: [".agents", "skills"],
    defaultEnabled: true,
    deletable: true,
  },
  {
    id: "harnex-home",
    scope: "user",
    tier: "primary",
    label: "Harnex",
    displayPath: "~/.harnex/skills",
    segments: [".harnex", "skills"],
    defaultEnabled: true,
    deletable: true,
  },
  {
    id: "agents-home",
    scope: "user",
    tier: "primary",
    label: "Agents",
    displayPath: "~/.agents/skills",
    segments: [".agents", "skills"],
    defaultEnabled: true,
    deletable: true,
  },
  {
    id: "codex-home",
    scope: "user",
    tier: "primary",
    label: "Codex CLI",
    displayPath: "~/.codex/skills",
    segments: [".codex", "skills"],
    defaultEnabled: false,
    deletable: false,
  },
  {
    id: "claude-home",
    scope: "user",
    tier: "primary",
    label: "Claude Code",
    displayPath: "~/.claude/skills",
    segments: [".claude", "skills"],
    defaultEnabled: false,
    deletable: false,
  },
  {
    id: "augment",
    scope: "user",
    tier: "other-external",
    label: "Augment",
    displayPath: "~/.augment/skills",
    segments: [".augment", "skills"],
    defaultEnabled: false,
    deletable: false,
  },
  {
    id: "codebuddy",
    scope: "user",
    tier: "other-external",
    label: "CodeBuddy",
    displayPath: "~/.codebuddy/skills",
    segments: [".codebuddy", "skills"],
    defaultEnabled: false,
    deletable: false,
  },
  {
    id: "continue",
    scope: "user",
    tier: "other-external",
    label: "Continue",
    displayPath: "~/.continue/skills",
    segments: [".continue", "skills"],
    defaultEnabled: false,
    deletable: false,
  },
  {
    id: "goose",
    scope: "user",
    tier: "other-external",
    label: "Goose",
    displayPath: "~/.config/goose/skills",
    segments: [".config", "goose", "skills"],
    defaultEnabled: false,
    deletable: false,
  },
  {
    id: "kiro-cli",
    scope: "user",
    tier: "other-external",
    label: "Kiro CLI",
    displayPath: "~/.kiro/skills",
    segments: [".kiro", "skills"],
    defaultEnabled: false,
    deletable: false,
  },
  {
    id: "open-claw",
    scope: "user",
    tier: "other-external",
    label: "OpenClaw",
    displayPath: "~/.openclaw/skills",
    segments: [".openclaw", "skills"],
    defaultEnabled: false,
    deletable: false,
  },
  {
    id: "open-code",
    scope: "user",
    tier: "other-external",
    label: "OpenCode",
    displayPath: "~/.config/opencode/skills",
    segments: [".config", "opencode", "skills"],
    defaultEnabled: false,
    deletable: false,
  },
  {
    id: "qoder",
    scope: "user",
    tier: "other-external",
    label: "Qoder",
    displayPath: "~/.qoder/skills",
    segments: [".qoder", "skills"],
    defaultEnabled: false,
    deletable: false,
  },
  {
    id: "qoder-cn",
    scope: "user",
    tier: "other-external",
    label: "Qoder CN",
    displayPath: "~/.qoder-cn/skills",
    segments: [".qoder-cn", "skills"],
    defaultEnabled: false,
    deletable: false,
  },
  {
    id: "qwen-code",
    scope: "user",
    tier: "other-external",
    label: "Qwen Code",
    displayPath: "~/.qwen/skills",
    segments: [".qwen", "skills"],
    defaultEnabled: false,
    deletable: false,
  },
  {
    id: "roo",
    scope: "user",
    tier: "other-external",
    label: "Roo",
    displayPath: "~/.roo/skills",
    segments: [".roo", "skills"],
    defaultEnabled: false,
    deletable: false,
  },
  {
    id: "trae",
    scope: "user",
    tier: "other-external",
    label: "Trae",
    displayPath: "~/.trae/skills",
    segments: [".trae", "skills"],
    defaultEnabled: false,
    deletable: false,
  },
  {
    id: "trae-cn",
    scope: "user",
    tier: "other-external",
    label: "Trae CN",
    displayPath: "~/.trae-cn/skills",
    segments: [".trae-cn", "skills"],
    defaultEnabled: false,
    deletable: false,
  },
  {
    id: "windsurf",
    scope: "user",
    tier: "other-external",
    label: "Windsurf",
    displayPath: "~/.codeium/windsurf/skills",
    segments: [".codeium", "windsurf", "skills"],
    defaultEnabled: false,
    deletable: false,
  },
];

export const PROJECT_SKILL_SOURCE_ID = "project-agents";

export const SKILL_SOURCE_BY_ID: Readonly<Record<string, SkillSourceDefinition>> = Object.fromEntries(
  SKILL_SOURCE_DEFINITIONS.map((definition) => [definition.id, definition]),
);

export function isDefaultEnabledSkillSource(id: string | undefined): boolean {
  if (!id) return true;
  return SKILL_SOURCE_BY_ID[id]?.defaultEnabled ?? true;
}

export function isDeletableSkillSource(id: string | undefined): boolean {
  if (!id) return true;
  return SKILL_SOURCE_BY_ID[id]?.deletable ?? true;
}

/** 配置中的技能路径统一使用正斜杠，与 CLI 现有 skillOverrides key 对齐。 */
export function normalizeSkillConfigPath(path: string): string {
  return path.replaceAll("\\", "/");
}

/** 兼容布尔值与旧 `{ enable }` 对象两种覆盖值形态。 */
export function normalizeSkillOverrideValue(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { enable?: unknown }).enable === "boolean"
  ) {
    return (value as { enable: boolean }).enable;
  }
  return undefined;
}
