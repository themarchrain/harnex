import { chmod, mkdtemp, rm, mkdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createNodeSkillAdapter } from "../src/skills/index.js";

describe("NodeSkillAdapter", () => {
  it.each(["plugin", "zcode"] as const)(
    "limits nested Skill discovery only for plugin roots (%s)",
    async (source) => {
      const root = await mkdtemp(join(tmpdir(), "zcode-skill-root-boundary-"));
      try {
        await writeSkill(root, "parent", "Parent skill");
        await mkdir(join(root, "child"));
        await writeSkill(join(root, "child"), "child", "Child skill");
        const result = await createNodeSkillAdapter().discoverSkills({
          roots: [{ path: root, priority: 0, scope: "user", source }],
          workingDirectory: root,
        });
        expect(result.skills.map((skill) => skill.name).sort()).toEqual(
          source === "plugin" ? ["parent"] : ["child", "parent"],
        );
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it("discovers project skills from SKILL.md metadata", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-skills-"));
    const skillDir = join(dir, ".agents", "skills", "demo-skill");

    try {
      await mkdir(skillDir, { recursive: true });
      await writeFile(
        join(skillDir, "SKILL.md"),
        [
          "---",
          "name: demo-skill",
          "description: Use this for demo workflows",
          "---",
          "",
          "# Demo",
        ].join("\n"),
      );

      const adapter = createNodeSkillAdapter({ homeDirectory: join(dir, "home") });
      const outcome = await adapter.discoverSkills({ workingDirectory: dir });

      expect(outcome.skills.map((skill) => skill.name)).toEqual(["demo-skill"]);
      expect(outcome.skills[0]?.description).toBe("Use this for demo workflows");
      expect(outcome.diagnostics).toEqual([]);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("filters out skills disabled via config (enable:false path)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-skills-"));
    const keptDir = join(dir, ".agents", "skills", "kept-skill");
    const disabledDir = join(dir, ".agents", "skills", "disabled-skill");

    try {
      await mkdir(keptDir, { recursive: true });
      await mkdir(disabledDir, { recursive: true });
      await writeSkill(keptDir, "kept-skill", "Stays available");
      await writeSkill(disabledDir, "disabled-skill", "Should be filtered");

      const adapter = createNodeSkillAdapter({
        homeDirectory: join(dir, "home"),
        disabledPaths: [join(disabledDir, "SKILL.md")],
      });
      const outcome = await adapter.discoverSkills({ workingDirectory: dir });

      // 仅保留未被禁用的 skill；load 复用 discover 也应拒绝被禁用项
      expect(outcome.skills.map((skill) => skill.name)).toEqual(["kept-skill"]);
      await expect(
        adapter.loadSkill({ name: "disabled-skill", workingDirectory: dir }),
      ).rejects.toThrow(/Skill not found/);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("loads skill body without frontmatter", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-skills-"));
    const skillDir = join(dir, ".agents", "skills", "agent-skill");

    try {
      await mkdir(skillDir, { recursive: true });
      await writeFile(
        join(skillDir, "SKILL.md"),
        [
          "---",
          "name: agent-skill",
          "description: Agent-compatible skill",
          "---",
          "",
          "# Agent Skill",
          "",
          "Follow this workflow.",
        ].join("\n"),
      );

      const adapter = createNodeSkillAdapter({ homeDirectory: join(dir, "home") });
      const loaded = await adapter.loadSkill({ name: "agent-skill", workingDirectory: dir });

      expect(loaded.content).toContain("# Agent Skill");
      expect(loaded.content).not.toContain("description:");
      expect(loaded.baseDirectory).toBe(skillDir);
      expect(loaded.truncated).toBe(false);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("discovers user skills imported as directory symlinks", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-skills-"));
    const sourceSkill = join(dir, "external-skills", "linked-skill");
    const userSkillRoot = join(dir, "home", ".harnex", "skills");
    const linkedSkill = join(userSkillRoot, "linked-skill");

    try {
      await mkdir(sourceSkill, { recursive: true });
      await mkdir(userSkillRoot, { recursive: true });
      await writeSkill(sourceSkill, "linked-skill", "Imported via symlink");
      await symlink(sourceSkill, linkedSkill, process.platform === "win32" ? "junction" : "dir");

      const adapter = createNodeSkillAdapter({ homeDirectory: join(dir, "home") });
      const outcome = await adapter.discoverSkills({ workingDirectory: dir });
      const loaded = await adapter.loadSkill({ name: "linked-skill", workingDirectory: dir });

      expect(outcome.skills.map((skill) => skill.name)).toEqual(["linked-skill"]);
      expect(outcome.skills[0]?.description).toBe("Imported via symlink");
      expect(outcome.skills[0]?.path).toBe(join(linkedSkill, "SKILL.md"));
      expect(outcome.diagnostics).toEqual([]);
      expect(loaded.content).toContain("# Body");
      expect(loaded.baseDirectory).toBe(linkedSkill);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("filters disabled skills when the scanned skill is a symlink to the configured path", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-skills-"));
    const sourceSkill = join(dir, "cloud-skills", "linked-disabled-skill");
    const userSkillRoot = join(dir, "home", ".harnex", "skills");
    const linkedSkill = join(userSkillRoot, "linked-disabled-skill");

    try {
      await mkdir(sourceSkill, { recursive: true });
      await mkdir(userSkillRoot, { recursive: true });
      await writeSkill(sourceSkill, "linked-disabled-skill", "Disabled by real path");
      await symlink(sourceSkill, linkedSkill, process.platform === "win32" ? "junction" : "dir");

      const adapter = createNodeSkillAdapter({
        homeDirectory: join(dir, "home"),
        disabledPaths: [join(sourceSkill, "SKILL.md")],
      });
      const outcome = await adapter.discoverSkills({ workingDirectory: dir });

      expect(outcome.skills).toEqual([]);
      await expect(
        adapter.loadSkill({ name: "linked-disabled-skill", workingDirectory: dir }),
      ).rejects.toThrow(/Skill not found/);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("loads skills without frontmatter by folder name", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-skills-"));
    const skillDir = join(dir, ".agents", "skills", "plain-skill");

    try {
      await mkdir(skillDir, { recursive: true });
      await writeFile(join(skillDir, "SKILL.md"), "# Plain Skill\nFollow this workflow.");

      const adapter = createNodeSkillAdapter({ homeDirectory: join(dir, "home") });
      const outcome = await adapter.discoverSkills({ workingDirectory: dir });
      const loaded = await adapter.loadSkill({ name: "plain-skill", workingDirectory: dir });

      expect(outcome.skills.map((skill) => skill.name)).toEqual(["plain-skill"]);
      expect(outcome.skills[0]?.description).toBe("");
      expect(outcome.skills[0]?.frontmatterKeys).toEqual([]);
      expect(outcome.diagnostics).toEqual([]);
      expect(loaded.content).toContain("# Plain Skill");
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("prefers project skills over user skills with the same name", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-skills-"));
    const projectSkill = join(dir, ".agents", "skills", "same-skill");
    const userSkill = join(dir, "home", ".harnex", "skills", "same-skill");

    try {
      await mkdir(projectSkill, { recursive: true });
      await mkdir(userSkill, { recursive: true });
      await writeSkill(projectSkill, "same-skill", "Project description");
      await writeSkill(userSkill, "same-skill", "User description");

      const adapter = createNodeSkillAdapter({ homeDirectory: join(dir, "home") });
      const outcome = await adapter.discoverSkills({ workingDirectory: dir });
      const loaded = await adapter.loadSkill({ name: "same-skill", workingDirectory: dir });

      expect(outcome.skills.map((skill) => skill.description)).toEqual([
        "Project description",
      ]);
      expect(loaded.metadata.description).toBe("Project description");
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("discovers project skills from ancestors up to the worktree root", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-skills-"));
    const nestedDirectory = join(dir, "packages", "core");
    const rootSkill = join(dir, ".agents", "skills", "root-skill");

    try {
      await mkdir(join(dir, ".git"), { recursive: true });
      await mkdir(nestedDirectory, { recursive: true });
      await mkdir(rootSkill, { recursive: true });
      await writeSkill(rootSkill, "root-skill", "Root-level agent skill");

      const adapter = createNodeSkillAdapter({ homeDirectory: join(dir, "home") });
      const outcome = await adapter.discoverSkills({ workingDirectory: nestedDirectory });

      expect(outcome.skills.map((skill) => skill.name)).toEqual(["root-skill"]);
      expect(outcome.skills[0]?.rootPath).toBe(join(dir, ".agents", "skills"));
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("keeps the nearest skill when the same name exists in ancestor roots", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-skills-"));
    const nestedDirectory = join(dir, "packages", "core");
    const ancestorSkill = join(dir, ".agents", "skills", "same-skill");
    const nearestSkill = join(nestedDirectory, ".agents", "skills", "same-skill");

    try {
      await mkdir(join(dir, ".git"), { recursive: true });
      await mkdir(nestedDirectory, { recursive: true });
      await mkdir(ancestorSkill, { recursive: true });
      await mkdir(nearestSkill, { recursive: true });
      await writeSkill(ancestorSkill, "same-skill", "Ancestor description");
      await writeSkill(nearestSkill, "same-skill", "Nearest description");

      const adapter = createNodeSkillAdapter({ homeDirectory: join(dir, "home") });
      const outcome = await adapter.discoverSkills({ workingDirectory: nestedDirectory });

      expect(outcome.skills.map((skill) => skill.description)).toEqual([
        "Nearest description",
      ]);
      expect(outcome.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain(
        "skill_duplicate_name",
      );
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("discovers skills under .agents/skills", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-skills-"));
    const skillDir = join(dir, ".agents", "skills", "agents-dir-skill");

    try {
      await mkdir(skillDir, { recursive: true });
      await writeSkill(skillDir, "agents-dir-skill", "Lives under .agents/skills");

      const adapter = createNodeSkillAdapter({ homeDirectory: join(dir, "home") });
      const outcome = await adapter.discoverSkills({ workingDirectory: dir });

      expect(outcome.skills.map((skill) => skill.name)).toEqual(["agents-dir-skill"]);
      expect(outcome.skills[0]?.source).toBe("agents");
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("loads plugin skills by fully qualified plugin alias", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-plugin-skills-"));
    const pluginRoot = join(dir, "superpowers");
    const manifestDir = join(pluginRoot, ".claude-plugin");
    const skillRoot = join(pluginRoot, "skills");
    const skillDir = join(skillRoot, "test-driven-development");
    const roots = [
      {
        path: skillRoot,
        scope: "system" as const,
        source: "plugin" as const,
        priority: 0,
      },
    ];

    try {
      await mkdir(manifestDir, { recursive: true });
      await mkdir(skillDir, { recursive: true });
      await writeFile(
        join(manifestDir, "plugin.json"),
        JSON.stringify({ name: "superpowers", version: "5.1.0" }),
      );
      await writeSkill(skillDir, "test-driven-development", "Superpowers TDD");

      const adapter = createNodeSkillAdapter({ homeDirectory: join(dir, "home") });
      const outcome = await adapter.discoverSkills({ roots, workingDirectory: dir });
      const skill = outcome.skills[0];

      expect(skill).toMatchObject({
        name: "test-driven-development",
        pluginName: "superpowers",
        qualifiedName: "superpowers:test-driven-development",
      });
      await expect(
        adapter.loadSkill({
          name: "superpowers:test-driven-development",
          roots,
          workingDirectory: dir,
        }),
      ).resolves.toMatchObject({
        metadata: {
          name: "test-driven-development",
          qualifiedName: "superpowers:test-driven-development",
        },
      });
      await expect(
        adapter.loadSkill({
          name: "test-driven-development",
          roots,
          workingDirectory: dir,
        }),
      ).resolves.toMatchObject({
        metadata: {
          name: "test-driven-development",
        },
      });
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("parses multiline descriptions from .agents/skills frontmatter", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-skills-"));
    const foldedSkillDir = join(dir, ".agents", "skills", "folded-skill");
    const literalSkillDir = join(dir, ".agents", "skills", "literal-skill");

    try {
      await mkdir(foldedSkillDir, { recursive: true });
      await mkdir(literalSkillDir, { recursive: true });
      await writeFile(
        join(foldedSkillDir, "SKILL.md"),
        [
          "---",
          "name: folded-skill",
          "description: >",
          "  First trigger sentence.",
          "  Second trigger sentence.",
          "---",
          "",
          "# Body",
        ].join("\n"),
      );
      await writeFile(
        join(literalSkillDir, "SKILL.md"),
        [
          "---",
          "name: literal-skill",
          "description: |",
          "  First trigger sentence.",
          "  Second trigger sentence.",
          "---",
          "",
          "# Body",
        ].join("\n"),
      );

      const adapter = createNodeSkillAdapter({ homeDirectory: join(dir, "home") });
      const outcome = await adapter.discoverSkills({ workingDirectory: dir });
      const byName = new Map(outcome.skills.map((skill) => [skill.name, skill]));

      expect(byName.get("folded-skill")?.description).toBe(
        "First trigger sentence. Second trigger sentence.",
      );
      expect(byName.get("literal-skill")?.description).toBe(
        "First trigger sentence.\nSecond trigger sentence.",
      );
      expect(outcome.diagnostics).toEqual([]);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("ignores legacy .zcode/skills and .harnex/skills in project roots", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-skills-"));
    const legacyZcodeSkill = join(dir, ".zcode", "skills", "legacy-zcode");
    const legacyHarnexSkill = join(dir, ".harnex", "skills", "legacy-harnex");
    const agentsSkill = join(dir, ".agents", "skills", "dup");
    const agentsOnlySkill = join(dir, ".agents", "skills", "agents-only");

    try {
      await mkdir(legacyZcodeSkill, { recursive: true });
      await mkdir(legacyHarnexSkill, { recursive: true });
      await mkdir(agentsSkill, { recursive: true });
      await mkdir(agentsOnlySkill, { recursive: true });
      await writeSkill(legacyZcodeSkill, "legacy-zcode", "From .zcode");
      await writeSkill(legacyHarnexSkill, "legacy-harnex", "From .harnex");
      await writeSkill(agentsSkill, "dup", "From .agents");
      await writeSkill(agentsOnlySkill, "agents-only", "Agents only");

      const adapter = createNodeSkillAdapter({ homeDirectory: join(dir, "home") });
      const outcome = await adapter.discoverSkills({ workingDirectory: dir });
      const loaded = await adapter.loadSkill({ name: "dup", workingDirectory: dir });

      expect(outcome.skills.map((skill) => skill.name).toSorted()).toEqual([
        "agents-only",
        "dup",
      ]);
      expect(loaded.metadata.description).toBe("From .agents");
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("orders fixed user sources and opts external directories in via path overrides", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-skills-priority-"));
    const home = join(dir, "home");
    const projectRoot = join(dir, ".agents", "skills");
    const harnexRoot = join(home, ".harnex", "skills");
    const agentsRoot = join(home, ".agents", "skills");
    const codexRoot = join(home, ".codex", "skills");
    const claudeRoot = join(home, ".claude", "skills");
    const opencodeRoot = join(home, ".config", "opencode", "skills");

    try {
      await writeSkill(join(projectRoot, "shared"), "shared", "Project");
      await writeSkill(join(harnexRoot, "shared"), "shared", "Harnex");
      await writeSkill(join(harnexRoot, "harnex-only"), "harnex-only", "Harnex only");
      await writeSkill(join(agentsRoot, "shared"), "shared", "Agents");
      await writeSkill(join(agentsRoot, "agents-only"), "agents-only", "Agents only");
      await writeSkill(join(codexRoot, "codex-skill"), "codex-skill", "Codex");
      await writeSkill(join(claudeRoot, "claude-skill"), "claude-skill", "Claude");
      await writeSkill(join(opencodeRoot, "open-skill"), "open-skill", "OpenCode");

      const adapter = createNodeSkillAdapter({ homeDirectory: home });
      const defaults = await adapter.discoverSkills({ workingDirectory: dir });
      expect(defaults.skills.map((skill) => skill.name).toSorted()).toEqual([
        "agents-only",
        "harnex-only",
        "shared",
      ]);
      expect(
        defaults.skills.find((skill) => skill.name === "shared")?.description,
      ).toBe("Project");

      const enabled = createNodeSkillAdapter({
        homeDirectory: home,
        skillOverrides: {
          [join(codexRoot, "codex-skill", "SKILL.md")]: true,
          [join(claudeRoot, "claude-skill", "SKILL.md")]: { enable: true },
          [join(opencodeRoot, "open-skill", "SKILL.md")]: true,
        },
      });
      const outcome = await enabled.discoverSkills({ workingDirectory: dir });
      expect(outcome.skills.map((skill) => skill.name).toSorted()).toEqual([
        "agents-only",
        "claude-skill",
        "codex-skill",
        "harnex-only",
        "open-skill",
        "shared",
      ]);

      const projectDisabled = createNodeSkillAdapter({
        homeDirectory: home,
        skillOverrides: {
          [join(projectRoot, "shared", "SKILL.md")]: false,
        },
      });
      const unlocked = await projectDisabled.discoverSkills({ workingDirectory: dir });
      expect(
        unlocked.skills.find((skill) => skill.name === "shared")?.description,
      ).toBe("Harnex");
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  // Bugfix 回归（差一层目录）：技能根自身含 SKILL.md 时根自身就是一个技能（插件 manifest
  // skills 数组项语义），此前只扫一层子目录导致这类根扫描结果恒为空。
  it("discovers a skill whose SKILL.md sits directly in the skill root", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-skills-root-own-"));
    const rootOwnSkill = join(dir, "bundle", "engineering", "tdd");
    const nestedSkill = join(dir, "bundle", "nested-skill");

    try {
      await mkdir(rootOwnSkill, { recursive: true });
      await mkdir(nestedSkill, { recursive: true });
      await writeSkill(rootOwnSkill, "tdd", "Root-own skill");
      await writeSkill(nestedSkill, "nested-skill", "Nested skill");

      const outcome = await createNodeSkillAdapter().discoverSkills({
        roots: [
          { path: join(dir, "bundle"), priority: 0, scope: "user", source: "plugin" },
          { path: rootOwnSkill, priority: 1, scope: "user", source: "plugin" },
        ],
        workingDirectory: dir,
      });

      // 同一个 SKILL.md 经「根自身」与「父目录一层扫描」命中时按路径去重，只出一个。
      expect(outcome.skills.map((skill) => skill.name).sort()).toEqual(["nested-skill", "tdd"]);
      expect(outcome.totalDiscovered).toBe(2);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("returns no skills and no diagnostics for an empty skill root", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-skills-empty-root-"));
    const emptyRoot = join(dir, "empty");

    try {
      await mkdir(emptyRoot, { recursive: true });
      const outcome = await createNodeSkillAdapter().discoverSkills({
        roots: [{ path: emptyRoot, priority: 0, scope: "user", source: "plugin" }],
        workingDirectory: dir,
      });

      expect(outcome.skills).toEqual([]);
      expect(outcome.diagnostics).toEqual([]);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  // Bugfix 回归（评审跟进）：共享 scan helper 曾把所有错误吞成空数组，导致权限错误
  // （EACCES 等）退化为静默空、skill_scan_failed 诊断永不触发。helper 契约改为
  // 只吞 ENOENT/ENOTDIR（目录缺失是常态），其余错误抛给调用方发诊断。
  // Windows 上 chmod 000 不能剥夺目录读权限，跳过。
  it.skipIf(process.platform === "win32")(
    "reports a scan diagnostic when the skill root is unreadable",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "zcode-skills-eacces-"));
      const lockedRoot = join(dir, "locked");
      const skillDir = join(lockedRoot, "hidden-skill");

      try {
        await mkdir(skillDir, { recursive: true });
        await writeSkill(skillDir, "hidden-skill", "Should stay hidden");
        await chmod(lockedRoot, 0o000);

        const outcome = await createNodeSkillAdapter().discoverSkills({
          roots: [{ path: lockedRoot, priority: 0, scope: "user", source: "plugin" }],
          workingDirectory: dir,
        });

        expect(outcome.skills).toEqual([]);
        expect(outcome.diagnostics).toEqual([
          expect.objectContaining({
            code: "skill_scan_failed",
            path: lockedRoot,
            severity: "warning",
          }),
        ]);
      } finally {
        await chmod(lockedRoot, 0o755).catch(() => {});
        await rm(dir, { force: true, recursive: true });
      }
    },
  );

  it("ignores node_modules and dot directories directly under a skill root", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-skills-"));
    const skillsRoot = join(dir, ".agents", "skills");
    const realDir = join(skillsRoot, "real-skill");
    // Bugfix（ZCT-2070384010482601984）：agent 端与桌面端共享排除策略，
    // node_modules / 点目录不应被当作技能目录，两端判定保持一致。
    const nodeModulesDir = join(skillsRoot, "node_modules", "dep-skill");
    const dotDir = join(skillsRoot, ".cursor");

    try {
      await mkdir(realDir, { recursive: true });
      await mkdir(nodeModulesDir, { recursive: true });
      await mkdir(dotDir, { recursive: true });
      await writeSkill(realDir, "real-skill", "Real skill");
      await writeSkill(nodeModulesDir, "dep-skill", "Should be ignored");
      await writeSkill(dotDir, "cursor-skill", "Should be ignored");

      const adapter = createNodeSkillAdapter({ homeDirectory: join(dir, "home") });
      const outcome = await adapter.discoverSkills({ workingDirectory: dir });

      expect(outcome.skills.map((skill) => skill.name)).toEqual(["real-skill"]);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  // Bugfix 回归：description 超过 1024 字符时旧逻辑直接丢弃整个 skill，
  // 导致第三方/社区长描述 skill 无法发现和调用。改为截断至 1024 字符并降级为 warning 诊断。
  it("truncates overly long descriptions instead of dropping the skill", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-skills-long-desc-"));
    const longDir = join(dir, ".agents", "skills", "long-desc-skill");
    const exactDir = join(dir, ".agents", "skills", "exact-desc-skill");
    const exactDescription = "e".repeat(1024);
    const longDescription = `${"a".repeat(1024)}EXTRA_TAIL`;

    try {
      await mkdir(longDir, { recursive: true });
      await mkdir(exactDir, { recursive: true });
      await writeSkill(longDir, "long-desc-skill", longDescription);
      await writeSkill(exactDir, "exact-desc-skill", exactDescription);

      const adapter = createNodeSkillAdapter({ homeDirectory: join(dir, "home") });
      const outcome = await adapter.discoverSkills({ workingDirectory: dir });
      const byName = new Map(outcome.skills.map((skill) => [skill.name, skill]));

      expect(outcome.skills.map((skill) => skill.name)).toEqual([
        "exact-desc-skill",
        "long-desc-skill",
      ]);
      expect(byName.get("exact-desc-skill")?.description).toBe(exactDescription);
      expect(byName.get("long-desc-skill")?.description).toBe("a".repeat(1024));
      expect(outcome.diagnostics).toEqual([
        expect.objectContaining({
          code: "skill_description_too_long",
          severity: "warning",
          path: join(longDir, "SKILL.md"),
          skillName: "long-desc-skill",
        }),
      ]);

      const loaded = await adapter.loadSkill({ name: "long-desc-skill", workingDirectory: dir });
      expect(loaded.content).toContain("# Body");
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("does not split a UTF-16 surrogate pair when truncating a long description", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-skills-surrogate-desc-"));
    const skillDir = join(dir, ".agents", "skills", "emoji-boundary-skill");
    const prefix = "a".repeat(1023);
    const longDescription = `${prefix}😀tail`;

    try {
      await mkdir(skillDir, { recursive: true });
      await writeSkill(skillDir, "emoji-boundary-skill", longDescription);

      const adapter = createNodeSkillAdapter({ homeDirectory: join(dir, "home") });
      const outcome = await adapter.discoverSkills({ workingDirectory: dir });

      expect(outcome.skills).toHaveLength(1);
      expect(outcome.skills[0]?.description).toBe(prefix);
      expect(outcome.diagnostics).toEqual([
        expect.objectContaining({
          code: "skill_description_too_long",
          severity: "warning",
          skillName: "emoji-boundary-skill",
        }),
      ]);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});

async function writeSkill(dir: string, name: string, description: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "SKILL.md"),
    ["---", `name: ${name}`, `description: ${description}`, "---", "", "# Body"].join("\n"),
  );
}

describe("附加目录技能", () => {
  it("保留同名能力，以目录限定名加载，并且不读取附加目录祖先", async () => {
    const root = await mkdtemp(join(tmpdir(), "zcode-additional-skills-"));
    try {
      const main = join(root, "frontend"),
        extra = join(root, "backend");
      for (const dir of [main, extra, root]) {
        const skill = join(dir, ".agents", "skills", "review");
        await mkdir(skill, { recursive: true });
        await writeFile(
          join(skill, "SKILL.md"),
          `---\nname: review\ndescription: review\n---\n${dir}`,
        );
      }
      const adapter = createNodeSkillAdapter({
        homeDirectory: join(root, "home"),
        additionalDirectories: [extra, extra, main],
      });
      const result = await adapter.discoverSkills({ workingDirectory: main });
      expect(result.skills).toHaveLength(2);
      expect(result.skills.map((s) => s.qualifiedName)).toContain("backend/review");
      const loaded = await adapter.loadSkill({ workingDirectory: main, name: "backend/review" });
      expect(loaded.content).toBe(extra);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
