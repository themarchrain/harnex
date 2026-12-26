// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CleanedStaleSkill, SkillSummary, SkillsListResult } from "@zcode/shared";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { SkillsSection } from "@/settings/SkillsSection.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  setEnabled: vi.fn(),
  setBatchEnabled: vi.fn(),
  deleteSkill: vi.fn(),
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
    plugins: [],
    installedPlugins: [],
    availablePlugins: [],
    workspacePath: "/workspace/demo",
    workspaceIdentity: "workspace-demo",
    configScope: "user",
    initialize: () => {},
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

function listResult(skills: SkillSummary[], cleanedStaleSkills?: CleanedStaleSkill[]): SkillsListResult {
  return {
    skills,
    capability: { userScopeAvailable: true },
    diagnostics: [],
    ...(cleanedStaleSkills ? { cleanedStaleSkills } : {}),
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

beforeEach(() => {
  mocks.list.mockReset();
  mocks.setEnabled.mockReset();
  mocks.setBatchEnabled.mockReset();
  mocks.deleteSkill.mockReset();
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

describe("SkillsSection priority groups", () => {
  it("renders empty state without import action and with the updated zh-CN copy", async () => {
    mocks.list.mockResolvedValue(listResult([]));
    mounted = mount();
    const container = await mounted.render();

    expect(container.textContent).toContain("尚未安装技能");
    expect(container.textContent).toContain("新建技能，或从外部 Agent 启用已有技能。");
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
  });

  it("renders priority groups, overridden rows, read-only external rows and a switch-free more-external box", async () => {
    mocks.list.mockResolvedValue(listResult(SAMPLE_SKILLS));
    mounted = mount();
    const container = await mounted.render();

    const groupOrder = [...container.querySelectorAll("[data-skill-group-key]")].map((element) =>
      element.getAttribute("data-skill-group-key"),
    );
    expect(groupOrder.slice(0, 4)).toEqual([
      "harnex-home",
      "agents-home",
      "codex-home",
      "claude-home",
    ]);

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

    const moreExternal = container.querySelector("[data-more-external-box]");
    expect(moreExternal).not.toBeNull();
    const moreHeaderRow = moreExternal!.firstElementChild!;
    expect(moreHeaderRow.querySelector('[role="switch"]')).toBeNull();
    expect(moreHeaderRow.querySelector("[data-skill-group-master]")).toBeNull();

    const moreToggle = container.querySelector<HTMLButtonElement>("[data-more-external-toggle]")!;
    await act(async () => {
      moreToggle.click();
      await flush();
    });
    expect(container.querySelector('[data-skill-group-key="open-code"]')).not.toBeNull();
    expect(container.querySelector('[data-skill-group-master="open-code"]')).not.toBeNull();

    const externalRow = container.querySelector('[data-skill-row="glm:open-only"]');
    expect(externalRow?.querySelector("[data-skill-delete]")).toBeNull();
    expect(externalRow?.querySelector("[data-skill-readonly]")).not.toBeNull();
  });

  it("toggles a whole group with one batch atomic call and shows the stale cleanup banner on refresh", async () => {
    mocks.list.mockResolvedValueOnce(listResult(SAMPLE_SKILLS));
    mounted = mount();
    const container = await mounted.render();

    await act(async () => {
      container.querySelector<HTMLButtonElement>("[data-more-external-toggle]")!.click();
      await flush();
    });
    mocks.setBatchEnabled.mockResolvedValueOnce(undefined);
    mocks.list.mockResolvedValueOnce(listResult(SAMPLE_SKILLS));
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-skill-group-master="open-code"]')!.click();
      await flush();
    });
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
    mocks.list.mockResolvedValueOnce(listResult(SAMPLE_SKILLS, cleaned));
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="刷新"]')!.click();
      await flush();
    });
    expect(mocks.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ pruneStale: true }),
    );
    const banner = container.querySelector("[data-stale-cleanup-banner]");
    expect(banner?.textContent).toContain("已清理 1 个失效的已启用技能路径");
    expect(banner?.textContent).toContain("old-skill");
    expect(banner?.textContent).toContain("/home/u/.codex/skills/old-skill/SKILL.md");

    await act(async () => {
      banner!.querySelector<HTMLButtonElement>("button")!.click();
      await flush();
    });
    expect(container.querySelector("[data-stale-cleanup-banner]")).toBeNull();
  });

  it("shows the project group first with global groups in project scope", async () => {
    mocks.list.mockResolvedValue(listResult(SAMPLE_SKILLS));
    mounted = mount({ scopeFilter: "workspace" });
    const container = await mounted.render();

    const groupOrder = [...container.querySelectorAll("[data-skill-group-key]")].map((element) =>
      element.getAttribute("data-skill-group-key"),
    );
    expect(groupOrder[0]).toContain("project-agents:");
    expect(groupOrder.slice(1, 5)).toEqual([
      "harnex-home",
      "agents-home",
      "codex-home",
      "claude-home",
    ]);
    expect(container.textContent).toContain("项目根目录仅识别通用 .agents/skills");
    expect(container.querySelector('[data-skill-group-key^="project-agents:"]')).not.toBeNull();
    expect(mocks.list).toHaveBeenCalledWith(
      expect.objectContaining({ scopeFilter: "workspace" }),
    );
  });
});
