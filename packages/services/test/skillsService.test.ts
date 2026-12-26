import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SkillSummary } from "@zcode/shared";
import { createSkillsService } from "../src/skills/skillsService.js";

interface Fixture {
  root: string;
  home: string;
  workspace: string;
  configPath: string;
}

let fixture: Fixture;
const workspaces: string[] = [];

async function writeSkill(directory: string, name: string, description = `${name} description`) {
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\nbody of ${name}\n`,
  );
}

async function readConfig(configPath: string): Promise<Record<string, unknown>> {
  try {
    return JSON.parse(await readFile(configPath, "utf-8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function byName(skills: SkillSummary[], name: string): SkillSummary[] {
  return skills.filter((skill) => skill.name === name);
}

function service() {
  return createSkillsService({ isDesktopRuntime: true, homeDirectory: fixture.home });
}

beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "harnex-skills-service-"));
  const home = join(root, "home");
  const workspace = join(root, "workspace");
  await mkdir(join(workspace, ".git"), { recursive: true });
  await mkdir(join(home, ".harnex", "cli"), { recursive: true });
  await writeSkill(join(home, ".harnex", "skills", "shared"), "shared", "Harnex shared");
  await writeSkill(join(home, ".harnex", "skills", "harnex-only"), "harnex-only");
  await writeSkill(join(home, ".agents", "skills", "shared"), "shared", "Agents shared");
  await writeSkill(join(home, ".agents", "skills", "agents-only"), "agents-only");
  await writeSkill(join(home, ".codex", "skills", "codex-skill"), "codex-skill");
  await writeSkill(join(home, ".claude", "skills", "claude-skill"), "claude-skill");
  await writeSkill(join(home, ".config", "opencode", "skills", "open-skill"), "open-skill");
  await writeSkill(join(workspace, ".agents", "skills", "shared"), "shared", "Project shared");
  await writeSkill(join(workspace, ".agents", "skills", "project-only"), "project-only");
  // 项目根目录旧目录不再读取。
  await writeSkill(join(workspace, ".zcode", "skills", "legacy-zcode"), "legacy-zcode");
  await writeSkill(join(workspace, ".harnex", "skills", "legacy-harnex"), "legacy-harnex");
  fixture = {
    root,
    home,
    workspace,
    configPath: join(home, ".harnex", "cli", "config.json"),
  };
  workspaces.push(root);
});

afterEach(async () => {
  while (workspaces.length > 0) {
    const root = workspaces.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("skillsService source priority and overrides", () => {
  it("reads only project .agents/skills, orders fixed sources, and marks lower-priority duplicates", async () => {
    const result = await service().list({ workspacePath: fixture.workspace });
    const names = result.skills.map((skill) => skill.name);
    expect(names).not.toContain("legacy-zcode");
    expect(names).not.toContain("legacy-harnex");
    expect(names.toSorted()).toEqual([
      "agents-only",
      "claude-skill",
      "codex-skill",
      "harnex-only",
      "open-skill",
      "project-only",
      "shared",
      "shared",
      "shared",
    ]);

    const shared = byName(result.skills, "shared");
    const project = shared.find((skill) => skill.sourceId === "project-agents");
    const harnex = shared.find((skill) => skill.sourceId === "harnex-home");
    const agents = shared.find((skill) => skill.sourceId === "agents-home");
    expect(project).toMatchObject({
      enabled: true,
      defaultEnabled: true,
      deletable: true,
      rootPath: join(fixture.workspace, ".agents", "skills"),
      sourceLabel: "Project skills",
    });
    expect(project?.overriddenBy).toBeUndefined();
    expect(harnex).toMatchObject({
      enabled: false,
      defaultEnabled: true,
      overriddenBy: {
        sourceId: "project-agents",
        rootPath: join(fixture.workspace, ".agents", "skills"),
      },
    });
    expect(agents).toMatchObject({
      enabled: false,
      overriddenBy: { sourceId: "project-agents" },
    });

    const codex = result.skills.find((skill) => skill.sourceId === "codex-home");
    expect(codex).toMatchObject({
      enabled: false,
      defaultEnabled: false,
      deletable: false,
      displayPath: "~/.codex/skills",
      sourceLabel: "Codex CLI",
    });
    const open = result.skills.find((skill) => skill.sourceId === "open-code");
    expect(open).toMatchObject({
      enabled: false,
      defaultEnabled: false,
      deletable: false,
      displayPath: "~/.config/opencode/skills",
    });
    expect(result.skills.find((skill) => skill.sourceId === "agents-home" && skill.name === "agents-only")).toMatchObject({
      enabled: true,
      defaultEnabled: true,
      deletable: true,
    });
  });

  it("unlocks lower-priority same-name skill when higher-priority skill is disabled", async () => {
    const svc = service();
    const before = await svc.list({ workspacePath: fixture.workspace });
    const projectShared = before.skills.find(
      (skill) => skill.name === "shared" && skill.sourceId === "project-agents",
    );
    expect(projectShared).toBeDefined();

    await svc.setEnabled({
      workspacePath: fixture.workspace,
      skillId: projectShared!.id,
      enabled: false,
    });
    const after = await svc.list({ workspacePath: fixture.workspace });
    const harnex = after.skills.find(
      (skill) => skill.name === "shared" && skill.sourceId === "harnex-home",
    );
    const agents = after.skills.find(
      (skill) => skill.name === "shared" && skill.sourceId === "agents-home",
    );
    expect(harnex).toMatchObject({ enabled: true });
    expect(harnex?.overriddenBy).toBeUndefined();
    expect(agents).toMatchObject({
      enabled: false,
      overriddenBy: { sourceId: "harnex-home" },
    });
    const config = await readConfig(fixture.configPath);
    expect(config.skillOverrides).toEqual({
      [projectShared!.path.replaceAll("\\", "/")]: false,
    });
  });

  it("resolves same-name overrides within user directories for the user view", async () => {
    const svc = service();
    const userView = await svc.list({ workspacePath: fixture.workspace, scopeFilter: "user" });
    const harnex = byName(userView.skills, "shared").find(
      (skill) => skill.sourceId === "harnex-home",
    );
    const agents = byName(userView.skills, "shared").find(
      (skill) => skill.sourceId === "agents-home",
    );
    // 项目同名技能不在用户视图展示，因此不锁住用户级配置。
    expect(harnex).toMatchObject({ enabled: true });
    expect(harnex?.overriddenBy).toBeUndefined();
    expect(agents).toMatchObject({
      enabled: false,
      overriddenBy: {
        sourceId: "harnex-home",
        rootPath: join(fixture.home, ".harnex", "skills"),
      },
    });

    // 项目视图仍按项目高于用户的顺序覆盖。
    const projectView = await svc.list({
      workspacePath: fixture.workspace,
      scopeFilter: "workspace",
    });
    expect(
      byName(projectView.skills, "shared").find((skill) => skill.sourceId === "harnex-home"),
    ).toMatchObject({
      enabled: false,
      overriddenBy: { sourceId: "project-agents" },
    });

    // 用户视图里可独立关闭 ~/.harnex 的同名技能，随后 ~/.agents 的同名项在用户范围内接管。
    await svc.setEnabled({
      workspacePath: fixture.workspace,
      scope: "user",
      skillId: harnex!.id,
      enabled: false,
    });
    const after = await svc.list({ workspacePath: fixture.workspace, scopeFilter: "user" });
    const agentsAfter = byName(after.skills, "shared").find(
      (skill) => skill.sourceId === "agents-home",
    );
    expect(agentsAfter).toMatchObject({ enabled: true });
    expect(agentsAfter?.overriddenBy).toBeUndefined();
    expect((await readConfig(fixture.configPath)).skillOverrides).toEqual({
      [harnex!.path.replaceAll("\\", "/")]: false,
    });
  });

  it("enables external skills purely by path without copying or symlinking and removes redundant overrides", async () => {
    const svc = service();
    const before = await svc.list({ workspacePath: fixture.workspace });
    const codex = before.skills.find((skill) => skill.name === "codex-skill");
    expect(codex).toBeDefined();
    const codexPath = codex!.path.replaceAll("\\", "/");
    const beforeDirs = await readdir(join(fixture.home, ".harnex", "skills"));

    await svc.setEnabled({
      workspacePath: fixture.workspace,
      skillId: codex!.id,
      enabled: true,
    });

    const config = await readConfig(fixture.configPath);
    expect(config.skillOverrides).toEqual({ [codexPath]: true });
    expect(await readdir(join(fixture.home, ".harnex", "skills"))).toEqual(beforeDirs);
    const stat = await access(join(fixture.home, ".codex", "skills", "codex-skill", "SKILL.md"));
    expect(stat).toBeUndefined();

    const enabledList = await svc.list({ workspacePath: fixture.workspace });
    expect(enabledList.skills.find((skill) => skill.name === "codex-skill")).toMatchObject({
      enabled: true,
    });

    await svc.setEnabled({
      workspacePath: fixture.workspace,
      skillId: codex!.id,
      enabled: false,
    });
    const cleared = await readConfig(fixture.configPath);
    expect(cleared.skillOverrides).toBeUndefined();
    expect((await svc.list({ workspacePath: fixture.workspace })).skills.find((skill) => skill.name === "codex-skill")).toMatchObject({
      enabled: false,
    });
  });

  it("writes batch toggles once and skips overridden skills", async () => {
    const svc = service();
    const listed = await svc.list({ workspacePath: fixture.workspace });
    const codex = listed.skills.find((skill) => skill.name === "codex-skill")!;
    const claude = listed.skills.find((skill) => skill.name === "claude-skill")!;
    const agentsShared = listed.skills.find(
      (skill) => skill.name === "shared" && skill.sourceId === "agents-home",
    )!;
    const agentsOnly = listed.skills.find((skill) => skill.name === "agents-only")!;

    await svc.setBatchEnabled({
      workspacePath: fixture.workspace,
      skillIds: [codex.id, claude.id],
      enabled: true,
    });
    expect((await readConfig(fixture.configPath)).skillOverrides).toEqual({
      [codex.path.replaceAll("\\", "/")]: true,
      [claude.path.replaceAll("\\", "/")]: true,
    });

    await svc.setBatchEnabled({
      workspacePath: fixture.workspace,
      skillIds: [agentsShared.id, agentsOnly.id],
      enabled: false,
    });
    const config = await readConfig(fixture.configPath);
    expect(config.skillOverrides).toEqual({
      [codex.path.replaceAll("\\", "/")]: true,
      [claude.path.replaceAll("\\", "/")]: true,
      [agentsOnly.path.replaceAll("\\", "/")]: false,
    });
    expect(
      Object.keys(config.skillOverrides as Record<string, unknown>).some((key) =>
        key.includes("/.agents/skills/shared/"),
      ),
    ).toBe(false);

    await svc.setBatchEnabled({
      workspacePath: fixture.workspace,
      skillIds: [codex.id, claude.id],
      enabled: false,
    });
    expect((await readConfig(fixture.configPath)).skillOverrides).toEqual({
      [agentsOnly.path.replaceAll("\\", "/")]: false,
    });
  });

  it("rejects deleting external skills and allows deleting project skills", async () => {
    const svc = service();
    const listed = await svc.list({ workspacePath: fixture.workspace });
    const open = listed.skills.find((skill) => skill.name === "open-skill")!;
    await expect(
      svc.deleteSkill({ workspacePath: fixture.workspace, skillId: open.id }),
    ).rejects.toThrow(/外部工具目录|受保护/);
    await expect(access(open.path)).resolves.toBeUndefined();

    const projectOnly = listed.skills.find((skill) => skill.name === "project-only")!;
    await svc.deleteSkill({ workspacePath: fixture.workspace, skillId: projectOnly.id });
    await expect(access(projectOnly.path)).rejects.toThrow();
  });

  it("prunes stale true overrides on list and exposes cleanedStaleSkills", async () => {
    const svc = service();
    const listed = await svc.list({ workspacePath: fixture.workspace });
    const codex = listed.skills.find((skill) => skill.name === "codex-skill")!;
    const open = listed.skills.find((skill) => skill.name === "open-skill")!;

    await svc.setEnabled({ workspacePath: fixture.workspace, skillId: codex.id, enabled: true });
    await svc.setEnabled({ workspacePath: fixture.workspace, skillId: open.id, enabled: true });
    const beforeDelete = await readConfig(fixture.configPath);
    expect(beforeDelete.skillOverrides).toEqual({
      [codex.path.replaceAll("\\", "/")]: true,
      [open.path.replaceAll("\\", "/")]: true,
    });

    await rm(join(fixture.home, ".codex", "skills", "codex-skill"), { recursive: true });
    await rm(join(fixture.home, ".config", "opencode", "skills", "open-skill"), { recursive: true });
    // 未启用的 claude-skill 目录直接删除，不应产生清理提示。
    await rm(join(fixture.home, ".claude", "skills", "claude-skill"), { recursive: true });

    const result = await svc.list({ workspacePath: fixture.workspace, pruneStale: true });
    expect(result.cleanedStaleSkills).toEqual([
      { name: "codex-skill", path: codex.path.replaceAll("\\", "/") },
      { name: "open-skill", path: open.path.replaceAll("\\", "/") },
    ]);
    expect(result.skills.some((skill) => skill.name === "codex-skill")).toBe(false);
    expect(result.skills.some((skill) => skill.name === "open-skill")).toBe(false);
    expect((await readConfig(fixture.configPath)).skillOverrides).toBeUndefined();

    const again = await svc.list({ workspacePath: fixture.workspace, pruneStale: true });
    expect(again.cleanedStaleSkills).toBeUndefined();
  });

  it("never injects stale or overridden skills into prompt context", async () => {
    const svc = service();
    const listed = await svc.list({ workspacePath: fixture.workspace });
    const codex = listed.skills.find((skill) => skill.name === "codex-skill")!;
    await svc.setEnabled({ workspacePath: fixture.workspace, skillId: codex.id, enabled: true });
    await rm(join(fixture.home, ".codex", "skills", "codex-skill"), { recursive: true });

    const context = await svc.buildPromptContext({
      workspacePath: fixture.workspace,
      prompt: "$codex-skill $shared",
    });
    expect(context.activatedSkillNames).toEqual(["shared"]);
    expect(context.prompt).toContain("body of shared");
    expect(context.prompt).not.toContain("body of codex-skill");
    expect(context.prompt).not.toContain("Harnex shared");
    expect(context.prompt).not.toContain("Agents shared");
    // 构建上下文时也只加载磁盘上真实可读的技能；死路径不会作为提示词内容混入。
    expect(context.prompt.match(/<activated_skill /g)).toHaveLength(1);
  });
});
