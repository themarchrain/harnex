// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CleanedStaleSkill,
  SkillDiagnostic,
  SkillSummary,
  SkillsListResult,
  ZCodePluginInfo,
} from "@zcode/shared";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { SkillsSection } from "@/settings/SkillsSection.js";
import { describeCleanedStaleSkills } from "@/settings/pluginCapabilityProjection.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  setEnabled: vi.fn(),
  setBatchEnabled: vi.fn(),
  deleteSkill: vi.fn(),
  plugins: [] as ZCodePluginInfo[],
  configScope: "user" as "user" | "workspace",
}));

vi.mock("@/workspace-config-catalog/index.js", () => {
  const skillsService = {
    list: mocks.list,
    setEnabled: mocks.setEnabled,
    setBatchEnabled: mocks.setBatchEnabled,
    deleteSkill: mocks.deleteSkill,
  };
  const settingsSyncService = {};
  const pluginManagementService = {};
  return {
    useConfigWorkspaceServicesResolution: () => ({
      rpcReady: true,
      services: { pluginManagementService, skillsService, settingsSyncService },
    }),
  };
});

vi.mock("@/store/pluginManagementStore.js", () => {
  const state = {
    workspacePath: "/workspace/demo",
    workspaceIdentity: "workspace-demo",
    get configScope() {
      return mocks.configScope;
    },
    initialize: () => {},
    get plugins() {
      return mocks.plugins;
    },
    installedPlugins: [],
    availablePlugins: [],
  };
  return {
    usePluginManagementStore: (selector: (current: typeof state) => unknown) => selector(state),
  };
});

vi.mock("@/hooks/usePlatform.js", () => ({
  usePlatform: () => ({
    openInFileManager: vi.fn(async () => ({ success: true })),
  }),
}));

vi.mock("@/hooks/useConfirmDialog.js", () => ({
  useConfirmDialog: () => vi.fn(async () => true),
}));

vi.mock("@/data-sync/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/data-sync/index.js")>();
  return {
    ...actual,
    useSettingsDataSyncEntry: () => ({
      visible: false,
      disabled: false,
      open: vi.fn(),
      dialog: null,
    }),
  };
});

vi.mock("@/lib/zcodeDraftSkillInvalidation.js", () => ({
  invalidateDeferredDraftSessionForSkillChange: vi.fn(async () => {}),
}));

vi.mock("@/lib/skillStoreRefresh.js", () => ({
  refreshSharedSkillStoreForWorkspace: vi.fn(async () => {}),
}));

function skill(overrides: Partial<SkillSummary> & Pick<SkillSummary, "id" | "name">): SkillSummary {
  return {
    description: `${overrides.name} description`,
    body: `${overrides.name} body`,
    path: `/tmp/${overrides.id}/SKILL.md`,
    scope: "user",
    enabled: true,
    ...overrides,
    id: overrides.id.includes(":") ? overrides.id : `glm:${overrides.id}`,
  };
}

function listResult(
  skills: SkillSummary[],
  options: { cleanedStaleSkills?: CleanedStaleSkill[]; diagnostics?: SkillDiagnostic[] } = {},
): SkillsListResult {
  return {
    skills,
    capability: { userScopeAvailable: true },
    diagnostics: options.diagnostics ?? [],
    ...(options.cleanedStaleSkills ? { cleanedStaleSkills: options.cleanedStaleSkills } : {}),
  };
}

const SAMPLE_SKILLS: SkillSummary[] = [
  skill({
    id: "harnex-only",
    name: "harnex-only",
    scope: "user",
    sourceId: "harnex-home",
    sourceLabel: "Harnex",
    rootPath: "/home/u/.harnex/skills",
    displayPath: "~/.harnex/skills",
    defaultEnabled: true,
    deletable: true,
  }),
  skill({
    id: "project-only",
    name: "project-only",
    scope: "workspace",
    sourceId: "project-agents",
    sourceLabel: "Project skills",
    rootPath: "/workspace/demo/.agents/skills",
    displayPath: "demo/.agents/skills",
    defaultEnabled: true,
    deletable: true,
  }),
  skill({
    id: "project-shared",
    name: "shared",
    scope: "workspace",
    sourceId: "project-agents",
    sourceLabel: "Project skills",
    rootPath: "/workspace/demo/.agents/skills",
    displayPath: "demo/.agents/skills",
    defaultEnabled: true,
    deletable: true,
  }),
  skill({
    id: "codex-shared",
    name: "shared",
    scope: "user",
    sourceId: "codex-home",
    sourceLabel: "Codex CLI",
    rootPath: "/home/u/.codex/skills",
    displayPath: "~/.codex/skills",
    defaultEnabled: false,
    deletable: false,
    enabled: false,
    // 本机用户视图里同名覆盖只在用户目录之间计算：高优先级来源是 ~/.harnex/skills，而不是项目技能。
    overriddenBy: {
      sourceId: "harnex-home",
      label: "Harnex",
      rootPath: "/home/u/.harnex/skills",
      displayPath: "~/.harnex/skills",
    },
  }),
  skill({
    id: "open-only",
    name: "open-skill",
    scope: "user",
    sourceId: "open-code",
    sourceLabel: "OpenCode",
    rootPath: "/home/u/.config/opencode/skills",
    displayPath: "~/.config/opencode/skills",
    defaultEnabled: false,
    deletable: false,
    enabled: false,
  }),
];

const CLEANED_SKILLS: CleanedStaleSkill[] = [
  { name: "claude-review", path: "/home/u/.claude/skills/claude-review/SKILL.md" },
  { name: "typescript-guard", path: "/home/u/.codex/skills/typescript-guard/SKILL.md" },
];

async function flush() {
  for (let index = 0; index < 8; index += 1) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function mount(options: {
  scopeFilter?: "user" | "workspace";
  searchQuery?: string;
} = {}) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  return {
    container,
    root,
    async render() {
      await act(async () => {
        root.render(
          <TooltipProvider>
            <ZCodeIntlProvider initialLocale="zh-CN">
              <SkillsSection
                workspacePath="/workspace/demo"
                workspaceIdentity="workspace-demo"
                scopeFilter={options.scopeFilter ?? "user"}
                searchQuery={options.searchQuery ?? ""}
                onCreateTask={vi.fn()}
              />
            </ZCodeIntlProvider>
          </TooltipProvider>,
        );
        await flush();
      });
      return container;
    },
  };
}

let mounted: { container: HTMLDivElement; root: Root } | null = null;

async function click(element: Element | null) {
  await act(async () => {
    (element as HTMLElement).click();
    await flush();
  });
}

async function waitForButtonEnabled(button: HTMLButtonElement, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (button.disabled && Date.now() < deadline) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
  expect(button.disabled).toBe(false);
}

function groupKeys(container: HTMLElement): (string | null)[] {
  return [...container.querySelectorAll("[data-skill-group-key]")].map((element) =>
    element.getAttribute("data-skill-group-key"),
  );
}

function expectUnifiedCard(card: Element, toggleSelector: string) {
  // 头身同卡：折叠按钮、总开关与技能行都在同一张圆角边框卡片里。
  expect(card.className).toContain("overflow-hidden");
  expect(card.className).toContain("rounded-xl");
  expect(card.className).toContain("border-border");
  expect(card.querySelector(toggleSelector)).not.toBeNull();
  expect(card.querySelector("[data-skill-row]")).not.toBeNull();
  expect(card.querySelector(".border-t.border-border.bg-card [data-skill-row]")).not.toBeNull();
}

beforeEach(() => {
  mocks.list.mockReset();
  mocks.setEnabled.mockReset();
  mocks.setBatchEnabled.mockReset();
  mocks.deleteSkill.mockReset();
  mocks.plugins = [];
  mocks.configScope = "user";
});

afterEach(async () => {
  if (mounted) {
    await act(async () => {
      mounted!.root.unmount();
    });
    mounted!.container.remove();
    mounted = null;
  }
  document.body.innerHTML = "";
});

describe("describeCleanedStaleSkills", () => {
  it("abbreviates registry directories and keeps the tail for unknown roots", () => {
    expect(
      describeCleanedStaleSkills([
        { name: "claude-review", path: "/private/tmp/home/.claude/skills/claude-review/SKILL.md" },
        {
          name: "open-sql-review",
          path: "/private/tmp/home/.config/opencode/skills/group/open-sql-review/SKILL.md",
        },
        { name: "legacy", path: "/opt/shared/tools/legacy/SKILL.md" },
      ]),
    ).toEqual([
      {
        name: "claude-review",
        path: "/private/tmp/home/.claude/skills/claude-review/SKILL.md",
        sourceDir: "~/.claude",
        shortPath: "~/.claude/skills/claude-review",
      },
      {
        name: "open-sql-review",
        path: "/private/tmp/home/.config/opencode/skills/group/open-sql-review/SKILL.md",
        sourceDir: "~/.config/opencode",
        shortPath: "~/.config/opencode/skills/group/open-sql-review",
      },
      {
        name: "legacy",
        path: "/opt/shared/tools/legacy/SKILL.md",
        sourceDir: "…/tools",
        shortPath: "…/tools/legacy",
      },
    ]);
  });

  it("prefers the current workspace directory over the user registry", () => {
    expect(
      describeCleanedStaleSkills(
        [
          {
            name: "project-review",
            path: "/Users/me/Project/.agents/skills/project-review/SKILL.md",
          },
          {
            name: "claude-review",
            path: "/Users/me/.claude/skills/claude-review/SKILL.md",
          },
        ],
        { workspacePath: "/Users/me/Project" },
      ),
    ).toEqual([
      {
        name: "project-review",
        path: "/Users/me/Project/.agents/skills/project-review/SKILL.md",
        sourceDir: "Project/.agents/skills",
        shortPath: "Project/.agents/skills/project-review",
      },
      {
        name: "claude-review",
        path: "/Users/me/.claude/skills/claude-review/SKILL.md",
        sourceDir: "~/.claude",
        shortPath: "~/.claude/skills/claude-review",
      },
    ]);
  });

  it("matches workspace paths with Windows drive casing and separators", () => {
    expect(
      describeCleanedStaleSkills(
        [
          {
            name: "win-skill",
            path: "c:\\Users\\Me\\Project\\.agents\\skills\\win-skill\\SKILL.md",
          },
        ],
        { workspacePath: "C:\\Users\\Me\\Project" },
      ),
    ).toEqual([
      {
        name: "win-skill",
        path: "c:\\Users\\Me\\Project\\.agents\\skills\\win-skill\\SKILL.md",
        sourceDir: "Project/.agents/skills",
        shortPath: "Project/.agents/skills/win-skill",
      },
    ]);
  });
});

describe("SkillsSection priority groups", () => {
  it("renders empty state without import action and with the updated zh-CN copy", async () => {
    mocks.list.mockResolvedValue(listResult([]));
    mounted = mount();
    const container = await mounted.render();

    expect(container.textContent).toContain("尚未安装技能");
    expect(container.textContent).toContain("新建技能，或从外部 Agent 启用已有技能。");
    expect(container.textContent).toContain(
      "管理 Harnex、项目及其他本地 Agent 的技能目录，按优先级从高到低生效。",
    );
    const installedDescription = container.querySelector(
      "[data-skills-plugin-direct-actions] p",
    );
    expect(installedDescription?.className).toContain("mt-1");
    expect(installedDescription?.className).toContain("text-ui-sm");
    expect(installedDescription?.className).toContain("text-foreground-subtle");
    expect(container.querySelector("[data-plugin-skills-section]")).toBeNull();
    expect(container.textContent).not.toContain("导入");
    expect(container.querySelector("[data-settings-import-action]")).toBeNull();
    // 右上角保留刷新与新建；空态保留新建技能按钮，不再渲染更多操作（外部导入）入口。
    expect(container.querySelector('button[aria-label="刷新"]')).not.toBeNull();
    expect(
      [...container.querySelectorAll("button")].some((button) =>
        (button.getAttribute("aria-label") ?? "").includes("更多"),
      ),
    ).toBe(false);
    expect(container.textContent).toContain("新建技能");
    expect(container.querySelector("[data-settings-import-action]")).toBeNull();
    // 目录全空时不渲染任何目录分组，由空态卡片统一说明。
    expect(groupKeys(container)).toEqual([]);
    expect(container.querySelector("[data-more-external-box]")).toBeNull();
  });

  it("renders unified priority cards and hides directories without skills", async () => {
    mocks.list.mockResolvedValue(listResult(SAMPLE_SKILLS));
    mounted = mount();
    const container = await mounted.render();

    // agents-home 与 claude-home 没有技能，不再渲染 0/0 空分组。
    expect(groupKeys(container)).toEqual(["harnex-home", "codex-home"]);
    expect(container.textContent).not.toContain("该目录暂无技能");
    expect(container.textContent).not.toContain("该组暂无技能");
    for (const card of container.querySelectorAll("[data-skill-group-key]")) {
      expectUnifiedCard(card, "[data-skill-group-toggle]");
      expect(card.querySelector("[data-skill-group-master]")).not.toBeNull();
      // 总开关自然靠右：标题按钮占满剩余宽度，右侧没有对齐占位。
      const toggle = card.querySelector("[data-skill-group-toggle]")!;
      expect(toggle.className).toContain("flex-1");
    }

    const overriddenRow = container.querySelector('[data-skill-row="glm:codex-shared"]');
    expect(overriddenRow?.getAttribute("data-skill-overridden")).toBe("true");
    expect(overriddenRow?.textContent).toContain("已被 ~/.harnex/skills 覆盖");
    expect(overriddenRow?.querySelector('[role="switch"]')).toHaveProperty("disabled", true);
    expect(overriddenRow?.querySelector("[data-skill-readonly]")).not.toBeNull();
    expect(overriddenRow?.querySelector("[data-skill-delete]")).toBeNull();
    // 用户视图按用户目录范围请求同名覆盖，避免被不在该视图展示的项目技能锁住。
    expect(mocks.list).toHaveBeenCalledWith(
      expect.objectContaining({ scopeFilter: "user" }),
    );

    const moreExternal = container.querySelector("[data-more-external-box]")!;
    expect(moreExternal.textContent).toContain("更多外部工具目录（1）");
    expect(moreExternal.textContent).not.toContain("默认折叠");
    const moreHeaderRow = moreExternal.firstElementChild!;
    expect(moreHeaderRow.querySelector('[role="switch"]')).toBeNull();
    expect(moreHeaderRow.querySelector("[data-skill-group-master]")).toBeNull();

    await click(container.querySelector("[data-more-external-toggle]"));
    const openCodeCard = container.querySelector('[data-skill-group-key="open-code"]')!;
    expect(openCodeCard).not.toBeNull();
    expectUnifiedCard(openCodeCard, '[data-skill-group-toggle="open-code"]');
    // 容器头与内部卡片在同一虚线盒内，以虚线分割线衔接。
    expect(moreExternal.className).toContain("overflow-hidden");
    expect(moreExternal.children[1]?.className).toContain("border-t");
    expect(moreExternal.children[1]?.className).toContain("border-dashed");
    expect(openCodeCard.closest("[data-more-external-box]")).toBe(moreExternal);

    const externalRow = container.querySelector('[data-skill-row="glm:open-only"]');
    expect(externalRow?.querySelector("[data-skill-delete]")).toBeNull();
    expect(externalRow?.querySelector("[data-skill-readonly]")).not.toBeNull();
  });

  it("toggles a whole group with one batch atomic call and shows the neutral cleanup notice", async () => {
    mocks.list.mockResolvedValueOnce(listResult(SAMPLE_SKILLS));
    mounted = mount();
    const container = await mounted.render();

    await click(container.querySelector("[data-more-external-toggle]"));
    mocks.setBatchEnabled.mockResolvedValueOnce(undefined);
    mocks.list.mockResolvedValueOnce(listResult(SAMPLE_SKILLS));
    await click(container.querySelector('[data-skill-group-master="open-code"]'));
    expect(mocks.setBatchEnabled).toHaveBeenCalledTimes(1);
    expect(mocks.setBatchEnabled).toHaveBeenCalledWith({
      workspacePath: "/workspace/demo",
      workspaceIdentity: "workspace-demo",
      provider: "glm",
      skillIds: ["glm:open-only"],
      enabled: true,
    });
    expect(mocks.setEnabled).not.toHaveBeenCalled();

    const cleaned: CleanedStaleSkill[] = [
      { name: "old-skill", path: "/home/u/.codex/skills/old-skill/SKILL.md" },
    ];
    mocks.list.mockResolvedValueOnce(listResult(SAMPLE_SKILLS, { cleanedStaleSkills: cleaned }));
    const refreshButton = container.querySelector(
      'button[aria-label="刷新"]',
    ) as HTMLButtonElement;
    await click(refreshButton);
    expect(refreshButton.disabled).toBe(true);
    expect(refreshButton.querySelector("svg.animate-spin")).not.toBeNull();
    expect(mocks.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ pruneStale: true }),
    );

    // 只有清理、没有诊断：退回中性样式，默认收起为单行，右侧直接提供关闭。
    const notice = container.querySelector("[data-stale-cleanup-banner]")!;
    expect(notice.getAttribute("data-skill-diagnostics-notice")).toBeNull();
    expect(notice.className).toContain("bg-surface");
    expect(notice.className).not.toContain("amber");
    expect(notice.textContent).toContain("已清理 1 个失效技能");
    expect(notice.textContent).not.toContain("已从启用配置中移除");
    const chip = notice.querySelector("[data-stale-skill-chip='old-skill']")!;
    expect(chip.textContent).toBe("old-skill~/.codex");
    expect(chip.getAttribute("title")).toBe("/home/u/.codex/skills/old-skill/SKILL.md");
    expect(notice.querySelector("[data-stale-cleanup-detail]")).toBeNull();
    expect(notice.querySelectorAll("[data-stale-cleanup-dismiss]")).toHaveLength(1);

    await click(notice.querySelector("[data-skill-notice-toggle]"));
    const expandedChip = container.querySelector(
      "[data-stale-cleanup-detail] [data-stale-skill-chip='old-skill']",
    );
    expect(expandedChip?.textContent).toBe("old-skill~/.codex/skills/old-skill");
    expect(expandedChip?.getAttribute("title")).toBe("/home/u/.codex/skills/old-skill/SKILL.md");

    await click(
      container.querySelector("[data-stale-cleanup-detail] [data-stale-cleanup-dismiss]"),
    );
    expect(container.querySelector("[data-stale-cleanup-banner]")).toBeNull();

    mocks.list.mockResolvedValueOnce(
      listResult(SAMPLE_SKILLS, {
        cleanedStaleSkills: [
          { name: "new-stale", path: "/home/u/.codex/skills/new-stale/SKILL.md" },
        ],
      }),
    );
    await waitForButtonEnabled(refreshButton);
    await click(refreshButton);
    const nextNotice = container.querySelector("[data-stale-cleanup-banner]")!;
    expect(nextNotice.querySelector("[data-skill-notice-toggle]")?.getAttribute("aria-expanded")).toBe(
      "false",
    );
    expect(nextNotice.querySelector("[data-stale-cleanup-detail]")).toBeNull();
  });

  it("merges diagnostics and stale cleanup into one amber collapsible notice", async () => {
    mocks.list.mockResolvedValueOnce(listResult(SAMPLE_SKILLS));
    mounted = mount();
    const container = await mounted.render();

    mocks.list.mockResolvedValueOnce(
      listResult(SAMPLE_SKILLS, {
        cleanedStaleSkills: CLEANED_SKILLS,
        diagnostics: [
          {
            code: "skill_read_failed",
            severity: "warning",
            message: "EACCES: permission denied",
            path: "/home/u/.claude/skills/locked/SKILL.md",
          },
        ],
      }),
    );
    await click(container.querySelector('button[aria-label="刷新"]'));

    // 诊断与清理落在同一条琥珀色提示上，不再上下叠两块横幅。
    const notice = container.querySelector("[data-stale-cleanup-banner]")!;
    expect(notice.getAttribute("data-skill-diagnostics-notice")).toBe("true");
    expect(container.querySelectorAll(".bg-amber-500\\/10")).toHaveLength(1);
    expect(notice.textContent).toContain(
      "技能加载诊断：0 个错误，1 个警告 · 已清理 2 个失效技能",
    );
    expect(notice.textContent).not.toContain("已从启用配置中移除");
    const collapsedChips = [
      ...notice.querySelectorAll("[data-stale-skill-chip]"),
    ].map((chip) => [chip.textContent, chip.getAttribute("title")]);
    expect(collapsedChips).toEqual([
      ["claude-review~/.claude", "/home/u/.claude/skills/claude-review/SKILL.md"],
      ["typescript-guard~/.codex", "/home/u/.codex/skills/typescript-guard/SKILL.md"],
    ]);
    expect(notice.querySelector("[data-stale-cleanup-detail]")).toBeNull();
    expect(notice.querySelector("[data-skill-diagnostics-detail]")).toBeNull();

    await click(notice.querySelector("[data-skill-notice-toggle]"));
    const cleanupDetail = container.querySelector("[data-stale-cleanup-detail]")!;
    expect(cleanupDetail.textContent).toContain("已清理 2 个失效技能");
    expect(cleanupDetail.textContent).toContain("~/.claude/skills/claude-review");
    expect(cleanupDetail.textContent).toContain("~/.codex/skills/typescript-guard");
    const diagnosticsDetail = container.querySelector("[data-skill-diagnostics-detail]")!;
    expect(diagnosticsDetail.textContent).toContain("加载诊断明细");
    expect(diagnosticsDetail.textContent).toContain("读取 SKILL.md 失败");
    expect(
      cleanupDetail.compareDocumentPosition(diagnosticsDetail) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // 单独关闭清理段后，同一条提示无缝退回纯诊断条，并保持展开。
    await click(cleanupDetail.querySelector("[data-stale-cleanup-dismiss]"));
    const remaining = container.querySelector("[data-skill-diagnostics-notice]")!;
    expect(remaining.className).toContain("bg-amber-500/10");
    expect(remaining.hasAttribute("data-stale-cleanup-banner")).toBe(false);
    expect(remaining.textContent).not.toContain("已清理");
    expect(remaining.textContent).toContain("技能加载诊断：0 个错误，1 个警告");
    expect(remaining.textContent).toContain("读取 SKILL.md 失败");
    expect(remaining.textContent).not.toContain("加载诊断明细");
    expect(container.querySelectorAll(".bg-amber-500\\/10")).toHaveLength(1);
  });

  it("shows the project card first without the hygiene note and renders plugin groups as unified cards", async () => {
    mocks.plugins = [
      { id: "browser@official", name: "Browser", enabled: true } as ZCodePluginInfo,
    ];
    mocks.configScope = "workspace";
    mocks.list.mockResolvedValue(
      listResult([
        ...SAMPLE_SKILLS,
        skill({
          id: "plugin-skill",
          name: "control-browser",
          scope: "plugin",
          pluginName: "Browser",
          pluginId: "browser@official",
        }),
      ]),
    );
    mounted = mount({ scopeFilter: "workspace" });
    const container = await mounted.render();

    const keys = groupKeys(container);
    expect(keys[0]).toContain("project-agents:");
    // 项目视图同样隐藏空目录，只保留项目与有技能的用户目录。
    expect(keys.slice(1)).toEqual(["harnex-home", "codex-home"]);
    expect(container.textContent).not.toContain("项目根目录仅识别通用 .agents/skills");
    expect(container.textContent).not.toContain("按所属插件分组");
    const projectCard = container.querySelector('[data-skill-group-key^="project-agents:"]')!;
    expectUnifiedCard(projectCard, "[data-skill-group-toggle]");

    const pluginCard = container.querySelector("[data-plugin-skill-group]")!;
    expect(pluginCard.getAttribute("data-plugin-skill-group")).toBe("plugin:browser@official");
    expectUnifiedCard(pluginCard, '[data-skill-group-toggle="plugin:browser@official"]');
    expect(pluginCard.querySelector('[role="switch"]')).toBeNull();
    // 插件区与已安装区之间只留分割线与间距，并复用对称标题、计数与单行说明。
    const pluginSection = pluginCard.parentElement!.parentElement!;
    expect(pluginSection.getAttribute("data-plugin-skills-section")).toBe("true");
    expect(pluginSection.className).toContain("border-t");
    const pluginHeading = pluginSection.querySelector("h3")!;
    expect(pluginHeading.textContent).toBe("插件技能1");
    const pluginDescription = pluginHeading.nextElementSibling!;
    expect(pluginDescription.textContent).toBe(
      "由已启用插件提供，请在「插件」设置页控制启停。",
    );
    expect(pluginDescription.className).toContain("mt-1");
    expect(pluginDescription.className).toContain("text-ui-sm");
    expect(pluginDescription.className).toContain("text-foreground-subtle");
    expect(pluginCard.parentElement?.className).toContain("space-y-3");
  });

  it("hides the empty project group and keeps the empty state only when nothing is installed", async () => {
    const userOnly = SAMPLE_SKILLS.filter((item) => item.scope === "user");
    mocks.list.mockResolvedValue(listResult(userOnly));
    mounted = mount({ scopeFilter: "workspace" });
    const container = await mounted.render();

    expect(groupKeys(container)).toEqual(["harnex-home", "codex-home"]);
    expect(container.querySelector("[data-skill-group-key^='project-agents:']")).toBeNull();
    expect(container.textContent).not.toContain("尚未安装技能");

    await act(async () => {
      mounted!.root.unmount();
    });
    mounted!.container.remove();
    mounted = null;
    mocks.list.mockResolvedValue(listResult([]));
    mounted = mount({ scopeFilter: "workspace" });
    const emptyContainer = await mounted.render();
    expect(groupKeys(emptyContainer)).toEqual([]);
    expect(emptyContainer.textContent).toContain("尚未安装技能");
  });
});
