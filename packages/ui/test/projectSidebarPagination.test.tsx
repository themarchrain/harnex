// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { ProjectFolderIcon } from "@/project-sidebar/ProjectFolderIcon.js";
import { ProjectTaskListContext } from "@/project-sidebar/ProjectTaskListContext.js";
import {
  PROJECT_PAGE_SIZE,
  ProjectSections,
  findActiveProjectKey,
  resolveVisibleUnpinnedProjects,
} from "@/project-sidebar/ProjectSections.js";
import type {
  ProjectTask,
  ProjectTree,
  RemoteProjectDirectory,
  VirtualProject,
} from "@/project-sidebar/contract.js";
import { SIDEBAR_PURPOSE_SECTION_PREFERENCES_STORAGE_KEY } from "@/lib/sidebarPurposeSectionPreferences.js";
import { useZCodeSessionStore } from "@/store/zcodeSessionStore.js";
import { pruneForegroundCompletionsOnNavigation } from "@/project-sidebar/useProjectUnreadSignals.js";

function makeProject(index: number, overrides: Partial<VirtualProject> = {}): VirtualProject {
  return {
    id: `project-${index}`,
    hostId: "local",
    name: `Project ${index}`,
    roots: [`/tmp/project-${index}`],
    pinned: false,
    ...overrides,
  } as unknown as VirtualProject;
}

function makeTask(projectId: string, taskId: string): ProjectTask {
  return {
    taskId,
    projectId,
    hostId: "local",
    workspacePath: `/tmp/${projectId}`,
    pinned: false,
    archived: false,
  } as unknown as ProjectTask;
}

describe("project sidebar pagination", () => {
  it("shows five unpinned projects by default and includes the required project without reordering", () => {
    const projects = Array.from({ length: 9 }, (_, index) => makeProject(index + 1));
    expect(PROJECT_PAGE_SIZE).toBe(5);
    expect(resolveVisibleUnpinnedProjects(projects, 5).map((project) => project.id)).toEqual([
      "project-1",
      "project-2",
      "project-3",
      "project-4",
      "project-5",
    ]);
    expect(resolveVisibleUnpinnedProjects(projects, 10).map((project) => project.id)).toEqual(
      projects.map((project) => project.id),
    );
    expect(
      resolveVisibleUnpinnedProjects(projects, 5, JSON.stringify(["local", "project-8"])).map(
        (project) => project.id,
      ),
    ).toEqual(["project-1", "project-2", "project-3", "project-4", "project-5", "project-8"]);
  });

  it("resolves the active project key from the active task workspace", () => {
    const projects = [makeProject(1), makeProject(2)];
    const tasks = [makeTask("project-2", "task-2")];
    expect(findActiveProjectKey(projects, tasks, "/tmp/project-2", "task-2")).toBe(
      JSON.stringify(["local", "project-2"]),
    );
    expect(findActiveProjectKey(projects, tasks, "/tmp/project-1", "task-2")).toBeNull();
    expect(findActiveProjectKey(projects, tasks, "/tmp/project-2", "other-task")).toBeNull();
  });

  it("renders Folder, Folders and FolderOpen for the default, multi-root and expanded states", () => {
    const collapsedSingle = renderToStaticMarkup(<ProjectFolderIcon rootCount={1} />);
    const collapsedMulti = renderToStaticMarkup(<ProjectFolderIcon rootCount={2} />);
    const expanded = renderToStaticMarkup(<ProjectFolderIcon rootCount={2} expanded />);
    expect(collapsedSingle).toContain("lucide-folder");
    expect(collapsedSingle).not.toContain("lucide-folder-open");
    expect(collapsedMulti).toContain("lucide-folders");
    expect(expanded).toContain("lucide-folder-open");
  });
});

describe("ProjectSections pagination interaction", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    useZCodeSessionStore.setState({ workspaces: {} });
    window.localStorage.clear();
    window.localStorage.setItem(
      SIDEBAR_PURPOSE_SECTION_PREFERENCES_STORAGE_KEY,
      JSON.stringify({ projectsExpanded: true, conversationsExpanded: false }),
    );
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function renderWithProjects(
    projects: VirtualProject[],
    tasks: ProjectTask[] = [],
    activeWorkspaceKey?: string,
  ) {
    act(() => {
      root.render(
        <ZCodeIntlProvider initialLocale="en-US">
          <TooltipProvider>
            <ProjectTaskListContext.Provider value={{ activeWorkspaceKey }}>
              <ProjectSections
                tree={{ projects: [], tasks } as unknown as ProjectTree}
                projects={projects}
                directory={{ hosts: [] } as unknown as RemoteProjectDirectory}
                renderProject={(project) => (
                  <div key={project.id} data-testid={`rendered-${project.id}`}>
                    {project.id}
                  </div>
                )}
                onSelect={async () => ({ status: "opened" })}
                refresh={async () => {}}
                onCreate={() => {}}
                onAddProject={() => {}}
                hasExpandedProjects={false}
                canToggleProjects={false}
                onToggleProjects={() => {}}
                onReorder={() => {}}
                loading={false}
              />
            </ProjectTaskListContext.Provider>
          </TooltipProvider>
        </ZCodeIntlProvider>,
      );
    });
  }

  it("increments by five, hides pinned projects from the slice and resets after section collapse", () => {
    const projects = [
      ...Array.from({ length: 9 }, (_, index) => makeProject(index + 1)),
      makeProject(99, { pinned: true }),
    ];
    renderWithProjects(projects);
    const projectSection = container.querySelector('[data-testid="project-section"]')!;
    expect(projectSection).not.toBeNull();
    expect(container.querySelectorAll('[data-testid^="rendered-project-"]').length).toBe(5);
    expect(container.querySelector('[data-testid="rendered-project-99"]')).toBeNull();
    const showMore = container.querySelector<HTMLButtonElement>(
      '[data-testid="virtual-project-show-more"]',
    );
    expect(showMore).not.toBeNull();

    act(() => {
      showMore!.click();
    });
    expect(container.querySelectorAll('[data-testid^="rendered-project-"]').length).toBe(9);
    expect(container.querySelector('[data-testid="virtual-project-show-more"]')).toBeNull();

    const toggle = projectSection.querySelector<HTMLButtonElement>(
      '[data-purpose-section-drag-trigger="projects"]',
    )!;
    act(() => {
      toggle.click();
    });
    expect(container.querySelector('[data-testid="rendered-project-1"]')).toBeNull();
    act(() => {
      toggle.click();
    });
    expect(container.querySelectorAll('[data-testid^="rendered-project-"]').length).toBe(5);
    expect(container.querySelector('[data-testid="virtual-project-show-more"]')).not.toBeNull();
  });

  it("renders an active project beyond the first page without waiting for show more", () => {
    const projects = Array.from({ length: 9 }, (_, index) => makeProject(index + 1));
    const task = makeTask("project-8", "task-8");
    useZCodeSessionStore.setState({
      workspaces: {
        "/tmp/project-8": { activeTaskId: "task-8" },
      } as never,
    });
    renderWithProjects(projects, [{ ...task, workspacePath: "/tmp/project-8" }], "/tmp/project-8");
    const renderedIds = Array.from(
      container.querySelectorAll<HTMLElement>('[data-testid^="rendered-project-"]'),
      (node) => node.dataset.testid,
    );
    expect(renderedIds).toContain("rendered-project-8");
    expect(renderedIds.length).toBe(6);
  });

  it("drops unfinished foreground completions for tasks left during navigation", () => {
    const completions = new Map([
      ["workspace-a/task-a", { target: {} as never, written: false }],
      ["workspace-b/task-b", { target: {} as never, written: false }],
      ["workspace-c/task-c", { target: {} as never, written: true }],
    ]);

    pruneForegroundCompletionsOnNavigation(completions, "workspace-b/task-b");

    expect([...completions.keys()]).toEqual(["workspace-b/task-b", "workspace-c/task-c"]);
  });
});
