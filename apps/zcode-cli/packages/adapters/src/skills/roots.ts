import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { SkillRoot, SkillSource } from "@zcode/contracts";
import {
  PROJECT_SKILL_SOURCE_ID,
  SKILL_SOURCE_DEFINITIONS,
  type SkillSourceDefinition,
} from "@zcode/shared";

const GIT_MARKER = ".git";
const HOME_PREFIX = "~/";
const PRIORITY_STEP = 10;
const SKILLS_DIR = "skills";
const AGENTS_DIR = ".agents";

export interface SkillRootResolutionOptions {
  homeDirectory?: string;
  additionalDirectories?: readonly string[];
  extraRoots?: string[];
  extraResolvedRoots?: SkillRoot[];
  /** 保留旧选项；关闭时跳过默认技能目录注册表。 */
  includeZcodeSkills?: boolean;
}

export async function resolveDefaultSkillRoots(
  workingDirectory: string,
  options: SkillRootResolutionOptions = {},
): Promise<SkillRoot[]> {
  const resolvedWorkingDirectory = resolve(workingDirectory);
  const roots: SkillRoot[] = [];
  const includeDefaults = options.includeZcodeSkills ?? true;
  const home = resolve(options.homeDirectory ?? homedir());
  let priority = 0;
  const nextPriority = () => {
    priority += PRIORITY_STEP;
    return priority;
  };

  if (includeDefaults) {
    const projectDirectories = await resolveProjectSkillDirectories(resolvedWorkingDirectory);
    for (const directory of projectDirectories) {
      // 项目根目录纯净卫生：每层只识别 `.agents/skills`，绝不读取 `.zcode/skills` / `.harnex/skills`。
      roots.push(
        root(
          join(directory, AGENTS_DIR, SKILLS_DIR),
          "project",
          "agents",
          nextPriority(),
          PROJECT_SKILL_SOURCE_ID,
          true,
        ),
      );
    }
  }

  for (const directory of new Set(
    (options.additionalDirectories ?? []).map((path) => resolve(path)),
  )) {
    if (directory === resolvedWorkingDirectory) continue;
    roots.push(
      ...projectRootsForBase(directory, nextPriority).map((item) => ({
        ...item,
        namespace: basename(directory),
      })),
    );
  }

  for (const extraRoot of options.extraRoots ?? []) {
    roots.push(
      root(
        resolveConfiguredRoot(extraRoot, resolvedWorkingDirectory),
        "project",
        "zcode",
        nextPriority(),
      ),
    );
  }

  if (includeDefaults) {
    for (const definition of SKILL_SOURCE_DEFINITIONS) {
      if (definition.scope !== "user") continue;
      const path = join(home, ...definition.segments);
      // 其他外部工具目录只收集磁盘上实际存在的目录；主目录固定参与优先级排序。
      if (definition.tier === "other-external" && !(await pathExists(path))) continue;
      roots.push(
        root(
          path,
          "user",
          sourceForDefinition(definition),
          nextPriority(),
          definition.id,
          definition.defaultEnabled,
        ),
      );
    }
  }

  roots.push(...(options.extraResolvedRoots ?? []));

  return roots;
}

function projectRootsForBase(baseDirectory: string, nextPriority: () => number): SkillRoot[] {
  return [
    root(
      join(baseDirectory, AGENTS_DIR, SKILLS_DIR),
      "project",
      "agents",
      nextPriority(),
      PROJECT_SKILL_SOURCE_ID,
      true,
    ),
  ];
}

function sourceForDefinition(definition: SkillSourceDefinition): SkillSource {
  return definition.id === "harnex-home" ? "zcode" : "agents";
}

async function resolveProjectSkillDirectories(workingDirectory: string): Promise<string[]> {
  const worktreeRoot = await findWorktreeRoot(workingDirectory);
  if (!worktreeRoot) return [workingDirectory];

  const directories: string[] = [];
  let current = workingDirectory;
  while (true) {
    directories.push(current);
    if (current === worktreeRoot || current === dirname(current)) break;
    current = dirname(current);
  }
  return directories;
}

/** 从工作目录向上找最近的 `.git`；项目 skill 根只扫到这一层。 */
export async function findWorktreeRoot(workingDirectory: string): Promise<string | null> {
  let current = workingDirectory;
  while (true) {
    if (await pathExists(join(current, GIT_MARKER))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function root(
  path: string,
  scope: SkillRoot["scope"],
  source: SkillSource,
  priority: number,
  sourceId?: string,
  defaultEnabled?: boolean,
): SkillRoot {
  return {
    path: resolve(path),
    scope,
    source,
    priority,
    ...(sourceId ? { sourceId } : {}),
    ...(defaultEnabled !== undefined ? { defaultEnabled } : {}),
  };
}

function resolveConfiguredRoot(path: string, workingDirectory: string): string {
  const expanded = path.startsWith(HOME_PREFIX)
    ? join(homedir(), path.slice(HOME_PREFIX.length))
    : path;
  return isAbsolute(expanded) ? expanded : resolve(workingDirectory, expanded);
}
