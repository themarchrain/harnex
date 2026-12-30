// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import { ServiceProvider } from "@/hooks/useServices.js";
import { TabStoreProvider, useTabStoreApi } from "@/store/TabStoreProvider.js";
import { useRemoteWorkspaceSessionStore } from "@/store/remoteWorkspaceSessionStore.js";
import {
  pruneForegroundCompletionsOnNavigation,
  useProjectUnreadSignals,
} from "@/project-sidebar/useProjectUnreadSignals.js";
import { useProjectTree } from "@/project-sidebar/useProjectTree.js";
import { pushNavEntry, createTaskNavigationHistory } from "@/lib/taskNavigationHistory.js";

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

describe("useProjectUnreadSignals foreground completion lifecycle", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let previousActEnvironment: boolean | undefined;
  const workspacePath = "/workspace-unread";

  function CaptureTabStore({
    onStore,
  }: {
    onStore: (store: ReturnType<typeof useTabStoreApi>) => void;
  }) {
    const store = useTabStoreApi();
    onStore(store);
    return null;
  }

  function Harness({ onStore }: { onStore: (store: ReturnType<typeof useTabStoreApi>) => void }) {
    useProjectUnreadSignals([], async () => {});
    return <CaptureTabStore onStore={onStore} />;
  }

  function setup(options: { hasFocus?: boolean } = {}) {
    previousActEnvironment = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
      .IS_REACT_ACT_ENVIRONMENT;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const mutateTask = vi.fn(
      async (input: { address: { taskId: string }; mutation: { kind: string } }) => ({
        unreadAt: input.mutation.kind === "mark-unread" ? 1234 : null,
      }),
    );
    const listeners = new Set<(signal: unknown) => void>();
    const services = {
      zcodeTaskService: {
        onDynamicWorkspaceEvent: () => ({ dispose() {} }),
      },
      windowControllerService: {
        mutateTask,
        onDynamicTaskUnreadSignal: () => (listener: (signal: unknown) => void) => {
          listeners.add(listener);
          return { dispose: () => listeners.delete(listener) };
        },
      },
    };
    let tabStore!: ReturnType<typeof useTabStoreApi>;
    useZCodeSessionStore.setState({ workspaces: {} });
    useRemoteWorkspaceSessionStore.setState({ baseServices: null });
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    vi.spyOn(document, "hasFocus").mockReturnValue(options.hasFocus ?? true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => {
      root.render(
        <ServiceProvider services={services as never}>
          <TabStoreProvider>
            <Harness
              onStore={(store) => {
                tabStore = store;
              }}
            />
          </TabStoreProvider>
        </ServiceProvider>,
      );
    });
    act(() => {
      tabStore.getState().addTab(workspacePath);
      useZCodeSessionStore.getState().setActiveTaskId(workspacePath, "task-a");
    });
    const emitCompletion = (taskId: string) => {
      act(() => {
        for (const listener of listeners) {
          listener({
            address: { workspacePath, taskId },
            updatedAt: Date.now(),
            status: "completed",
          });
        }
      });
    };
    return {
      mutateTask,
      emitCompletion,
      getTabStore: () => tabStore,
    };
  }

  afterEach(() => {
    act(() => root?.unmount());
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      previousActEnvironment;
    container?.remove();
    useZCodeSessionStore.setState({ workspaces: {} });
    useRemoteWorkspaceSessionStore.setState({ baseServices: null });
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    vi.restoreAllMocks();
  });

  it("does not mark task A unread on blur after switching to task B", async () => {
    const { mutateTask, emitCompletion } = setup();
    emitCompletion("task-a");
    await act(async () => {});
    expect(mutateTask).not.toHaveBeenCalled();

    act(() => {
      useZCodeSessionStore.getState().setActiveTaskId(workspacePath, "task-b");
    });
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
    });
    await act(async () => {});

    expect(mutateTask).not.toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-a" }),
        mutation: { kind: "mark-unread" },
      }),
    );
  });

  it("does not mark task A unread on blur and visibilitychange after starting a new task draft", async () => {
    const { mutateTask, emitCompletion } = setup();
    emitCompletion("task-a");
    await act(async () => {});
    expect(mutateTask).not.toHaveBeenCalled();

    act(() => {
      useZCodeSessionStore.getState().startDraft(workspacePath);
    });
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(async () => {});

    expect(mutateTask).not.toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-a" }),
        mutation: { kind: "mark-unread" },
      }),
    );
  });

  it("does not mark task A unread on blur after opening the settings page", async () => {
    const { mutateTask, emitCompletion, getTabStore } = setup();
    emitCompletion("task-a");
    await act(async () => {});
    expect(mutateTask).not.toHaveBeenCalled();

    act(() => {
      getTabStore().getState().openSettingsTab();
    });
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
    });
    await act(async () => {});

    expect(mutateTask).not.toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-a" }),
        mutation: { kind: "mark-unread" },
      }),
    );
  });

  it("does not mark task A unread on blur or visibilitychange after completing while focused and visible", async () => {
    const { mutateTask, emitCompletion } = setup();
    emitCompletion("task-a");
    await act(async () => {});
    expect(mutateTask).not.toHaveBeenCalled();

    await act(async () => {
      window.dispatchEvent(new Event("blur"));
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(async () => {});

    expect(mutateTask).not.toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-a" }),
        mutation: { kind: "mark-unread" },
      }),
    );
  });

  it("marks task A unread immediately when completing while blurred and clears on focus", async () => {
    const { mutateTask, emitCompletion } = setup();
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
    });
    emitCompletion("task-a");
    await act(async () => {});
    expect(mutateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-a" }),
        mutation: { kind: "mark-unread" },
      }),
    );

    mutateTask.mockClear();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await act(async () => {});
    expect(mutateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-a" }),
        mutation: { kind: "mark-read", expectedUnreadAt: 1234 },
      }),
    );
  });

  it("keeps unread dot when completing while hidden and switching away before returning", async () => {
    const { mutateTask, emitCompletion } = setup();
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    emitCompletion("task-a");
    await act(async () => {});
    expect(mutateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-a" }),
        mutation: { kind: "mark-unread" },
      }),
    );

    mutateTask.mockClear();
    act(() => {
      useZCodeSessionStore.getState().setActiveTaskId(workspacePath, "task-b");
    });
    await act(async () => {
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
    await act(async () => {});
    expect(mutateTask).not.toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-a" }),
        mutation: expect.objectContaining({ kind: "mark-read" }),
      }),
    );
  });

  it("marks background task B unread while window is blurred without affecting manual unread", async () => {
    const { mutateTask, emitCompletion } = setup();
    // 模拟用户手动标未读：不经过被动信号，重新聚焦时不得被自动清除。
    await act(async () => {
      await mutateTask({
        address: { taskId: "task-a" },
        mutation: { kind: "mark-unread" },
      });
    });
    mutateTask.mockClear();

    await act(async () => {
      window.dispatchEvent(new Event("blur"));
    });
    emitCompletion("task-b");
    await act(async () => {});
    expect(mutateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-b" }),
        mutation: { kind: "mark-unread" },
      }),
    );

    mutateTask.mockClear();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await act(async () => {});
    expect(mutateTask).not.toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-a" }),
        mutation: expect.objectContaining({ kind: "mark-read" }),
      }),
    );
  });

  it("keeps task A unread on visible until window regains focus after blur and hide", async () => {
    const { mutateTask, emitCompletion } = setup();
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    emitCompletion("task-a");
    await act(async () => {});
    expect(mutateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-a" }),
        mutation: { kind: "mark-unread" },
      }),
    );

    mutateTask.mockClear();
    await act(async () => {
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(async () => {});
    expect(mutateTask).not.toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-a" }),
        mutation: expect.objectContaining({ kind: "mark-read" }),
      }),
    );

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await act(async () => {});
    expect(mutateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-a" }),
        mutation: { kind: "mark-read", expectedUnreadAt: 1234 },
      }),
    );
  });

  it("keeps task A unread on focus while still hidden until page becomes visible", async () => {
    const { mutateTask, emitCompletion } = setup();
    await act(async () => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    emitCompletion("task-a");
    await act(async () => {});
    expect(mutateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-a" }),
        mutation: { kind: "mark-unread" },
      }),
    );

    mutateTask.mockClear();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await act(async () => {});
    expect(mutateTask).not.toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-a" }),
        mutation: expect.objectContaining({ kind: "mark-read" }),
      }),
    );

    await act(async () => {
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(async () => {});
    expect(mutateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-a" }),
        mutation: { kind: "mark-read", expectedUnreadAt: 1234 },
      }),
    );
  });

  it("does not clear unread if window blurs while awaiting an in-flight mark-unread write", async () => {
    const { mutateTask, emitCompletion } = setup();
    let resolveWrite!: (value: { unreadAt: number | null }) => void;
    mutateTask.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveWrite = resolve;
        }),
    );

    await act(async () => {
      window.dispatchEvent(new Event("blur"));
    });
    emitCompletion("task-a");
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("blur"));
    });
    await act(async () => {
      resolveWrite({ unreadAt: 2468 });
      await Promise.resolve();
    });
    await act(async () => {});

    expect(mutateTask).not.toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-a" }),
        mutation: expect.objectContaining({ kind: "mark-read" }),
      }),
    );
  });

  it("executes mark-read only once when visible and focus events fire back-to-back", async () => {
    const { mutateTask, emitCompletion } = setup();
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    emitCompletion("task-a");
    await act(async () => {});

    mutateTask.mockClear();
    let resolveRead!: (value: { unreadAt: number | null }) => void;
    mutateTask.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRead = resolve;
        }),
    );

    await act(async () => {
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
    await act(async () => {
      resolveRead({ unreadAt: null });
      await Promise.resolve();
    });
    await act(async () => {});

    const markReadCalls = mutateTask.mock.calls.filter(
      ([input]) => input.mutation.kind === "mark-read",
    );
    expect(markReadCalls).toHaveLength(1);
    expect(markReadCalls[0]?.[0]).toEqual(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-a" }),
        mutation: { kind: "mark-read", expectedUnreadAt: 1234 },
      }),
    );
  });

  it("marks unread on completion when mounted with document.hasFocus() returning false", async () => {
    const { mutateTask, emitCompletion } = setup({ hasFocus: false });
    emitCompletion("task-a");
    await act(async () => {});
    expect(mutateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-a" }),
        mutation: { kind: "mark-unread" },
      }),
    );
  });
});

describe("useProjectTree draft promotion unread suppression", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let previousActEnvironment: boolean | undefined;
  const workspacePath = "/workspace-draft";

  function createDeferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  function setupTree() {
    previousActEnvironment = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
      .IS_REACT_ACT_ENVIRONMENT;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const mutateTask = vi.fn(
      async (input: { address: { taskId: string }; mutation: { kind: string } }) => ({
        unreadAt: input.mutation.kind === "mark-unread" ? 1234 : null,
      }),
    );
    const signalListeners = new Set<(signal: unknown) => void>();
    const readTree = vi.fn<() => Promise<ProjectTree>>(async () => ({
      projects: [],
      tasks: [],
    }));
    const services = {
      projectService: {
        readTree,
      },
      zcodeTaskService: {
        onDynamicWorkspaceEvent: () => ({ dispose() {} }),
      },
      zcodeAgentService: {
        getSessionsIndex: () => ({
          subscribe: () => () => {},
          getState: () => ({ workspaceId: null, items: [] }),
          getStatus: () => "ready",
        }),
      },
      broadcastService: {
        onMessage: () => ({ dispose() {} }),
      },
      windowControllerService: {
        mutateTask,
        onDynamicTaskUnreadSignal: () => (listener: (signal: unknown) => void) => {
          signalListeners.add(listener);
          return { dispose: () => signalListeners.delete(listener) };
        },
        onDynamicControllerFrame: () => () => ({ dispose() {} }),
        subscribeControllerV4: vi.fn(async ({ topic }: { topic: string }) => ({
          ack: { subscriptionId: `sub-${topic}` },
        })),
        unsubscribeControllerV4: vi.fn(async () => {}),
        listTaskList: vi.fn(async () => ({ items: [] })),
      },
    };
    let tabStore!: ReturnType<typeof useTabStoreApi>;
    let commitCreatedTask!: ReturnType<typeof useProjectTree>["commitCreatedTask"];

    function Harness() {
      tabStore = useTabStoreApi();
      const tree = useProjectTree(true);
      commitCreatedTask = tree.commitCreatedTask;
      return null;
    }

    useZCodeSessionStore.setState({
      workspaces: {},
      taskNavHistory: createTaskNavigationHistory(),
    });
    useRemoteWorkspaceSessionStore.setState({ baseServices: null });
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => {
      root.render(
        <ServiceProvider services={services as never}>
          <TabStoreProvider>
            <Harness />
          </TabStoreProvider>
        </ServiceProvider>,
      );
    });
    act(() => {
      tabStore.getState().addTab(workspacePath);
      useZCodeSessionStore.getState().startDraft(workspacePath);
    });

    const emitCompletion = (taskId: string, identity?: string) => {
      act(() => {
        for (const listener of signalListeners) {
          listener({
            address: {
              workspacePath,
              taskId,
              ...(identity !== undefined ? { workspaceIdentity: identity } : {}),
            },
            updatedAt: Date.now(),
            status: "completed",
          });
        }
      });
    };
    return {
      mutateTask,
      readTree,
      emitCompletion,
      getTabStore: () => tabStore,
      getCommitCreatedTask: () => commitCreatedTask,
    };
  }

  afterEach(() => {
    act(() => root?.unmount());
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      previousActEnvironment;
    container?.remove();
    useZCodeSessionStore.setState({
      workspaces: {},
      taskNavHistory: createTaskNavigationHistory(),
    });
    useRemoteWorkspaceSessionStore.setState({ baseServices: null });
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    vi.restoreAllMocks();
  });

  it("suppresses unread mark when a brand-new task completes while draft promotion is pending", async () => {
    const { mutateTask, readTree, emitCompletion, getCommitCreatedTask } = setupTree();
    await act(async () => {});
    const pendingTree = createDeferred<ProjectTree>();
    readTree.mockImplementationOnce(() => pendingTree.promise);

    let commitPromise!: Promise<void>;
    act(() => {
      commitPromise = getCommitCreatedTask()({ taskId: "task-new", workspacePath }, () => {
        useZCodeSessionStore.getState().setActiveTaskId(workspacePath, "task-new");
      });
    });

    emitCompletion("task-new");
    await act(async () => {});
    expect(mutateTask).not.toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-new" }),
        mutation: { kind: "mark-unread" },
      }),
    );

    await act(async () => {
      pendingTree.resolve({
        projects: [],
        tasks: [makeTask("project-1", "task-new")].map((t) => ({ ...t, workspacePath })),
      });
      await commitPromise;
    });

    const state = useZCodeSessionStore.getState();
    expect(state.getWorkspaceState(workspacePath).activeTaskId).toBe("task-new");
    expect(state.taskNavHistory.entries[state.taskNavHistory.cursor]).toMatchObject({
      kind: "task",
      taskId: "task-new",
      workspacePath,
    });
    expect(mutateTask).not.toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-new" }),
        mutation: { kind: "mark-unread" },
      }),
    );

    await act(async () => {
      window.dispatchEvent(new Event("blur"));
    });
    await act(async () => {});
    expect(mutateTask).not.toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-new" }),
        mutation: { kind: "mark-unread" },
      }),
    );
  });

  it("marks a draft-promoting task unread when it completes while blurred and clears on focus", async () => {
    const { mutateTask, readTree, emitCompletion, getCommitCreatedTask } = setupTree();
    await act(async () => {});
    const pendingTree = createDeferred<ProjectTree>();
    readTree.mockImplementationOnce(() => pendingTree.promise);

    let commitPromise!: Promise<void>;
    act(() => {
      commitPromise = getCommitCreatedTask()({ taskId: "task-blur-draft", workspacePath }, () => {
        useZCodeSessionStore.getState().setActiveTaskId(workspacePath, "task-blur-draft");
      });
    });

    await act(async () => {
      window.dispatchEvent(new Event("blur"));
    });
    emitCompletion("task-blur-draft");
    await act(async () => {});
    expect(mutateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-blur-draft" }),
        mutation: { kind: "mark-unread" },
      }),
    );

    mutateTask.mockClear();
    await act(async () => {
      pendingTree.resolve({
        projects: [],
        tasks: [{ ...makeTask("project-1", "task-blur-draft"), workspacePath }],
      });
      await commitPromise;
    });
    // 窗口仍失焦时不得误清未读。
    expect(mutateTask).not.toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-blur-draft" }),
        mutation: expect.objectContaining({ kind: "mark-read" }),
      }),
    );

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await act(async () => {});
    expect(mutateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-blur-draft" }),
        mutation: { kind: "mark-read", expectedUnreadAt: 1234 },
      }),
    );
  });

  it("clears passive pre-ACK unread mark once draft promotion commits while focused", async () => {
    const { mutateTask, readTree, emitCompletion, getCommitCreatedTask } = setupTree();
    await act(async () => {});

    emitCompletion("task-pre-ack");
    await act(async () => {});
    expect(mutateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-pre-ack" }),
        mutation: { kind: "mark-unread" },
      }),
    );

    mutateTask.mockClear();
    readTree.mockResolvedValueOnce({
      projects: [],
      tasks: [{ ...makeTask("project-1", "task-pre-ack"), workspacePath }],
    });
    await act(async () => {
      await getCommitCreatedTask()({ taskId: "task-pre-ack", workspacePath }, () => {
        useZCodeSessionStore.getState().setActiveTaskId(workspacePath, "task-pre-ack");
      });
    });
    await act(async () => {});
    expect(mutateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-pre-ack" }),
        mutation: { kind: "mark-read", expectedUnreadAt: 1234 },
      }),
    );
  });

  it("preserves passive pre-ACK unread marker during blurred draft promotion and clears it on refocus", async () => {
    const { mutateTask, readTree, emitCompletion, getCommitCreatedTask } = setupTree();
    await act(async () => {});

    emitCompletion("task-pre-ack-blur");
    await act(async () => {});
    expect(mutateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-pre-ack-blur" }),
        mutation: { kind: "mark-unread" },
      }),
    );

    mutateTask.mockClear();
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
    });
    readTree.mockResolvedValueOnce({
      projects: [],
      tasks: [{ ...makeTask("project-1", "task-pre-ack-blur"), workspacePath }],
    });
    await act(async () => {
      await getCommitCreatedTask()({ taskId: "task-pre-ack-blur", workspacePath }, () => {
        useZCodeSessionStore.getState().setActiveTaskId(workspacePath, "task-pre-ack-blur");
      });
    });
    await act(async () => {});
    expect(mutateTask).not.toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-pre-ack-blur" }),
        mutation: expect.objectContaining({ kind: "mark-read" }),
      }),
    );

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await act(async () => {});
    expect(mutateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-pre-ack-blur" }),
        mutation: { kind: "mark-read", expectedUnreadAt: 1234 },
      }),
    );
  });

  it("still marks unrelated background tasks unread while draft promotion is pending", async () => {
    const { mutateTask, readTree, emitCompletion, getCommitCreatedTask } = setupTree();
    await act(async () => {});
    const pendingTree = createDeferred<ProjectTree>();
    readTree.mockImplementationOnce(() => pendingTree.promise);

    let commitPromise!: Promise<void>;
    act(() => {
      commitPromise = getCommitCreatedTask()({ taskId: "task-new", workspacePath }, () => {
        useZCodeSessionStore.getState().setActiveTaskId(workspacePath, "task-new");
      });
    });

    emitCompletion("task-other");
    await act(async () => {});
    expect(mutateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-other" }),
        mutation: { kind: "mark-unread" },
      }),
    );

    await act(async () => {
      pendingTree.resolve({
        projects: [],
        tasks: [{ ...makeTask("project-1", "task-new"), workspacePath }],
      });
      await commitPromise;
    });
  });

  it("does not suppress unread for an aborted draft promotion or after switching away", async () => {
    const { mutateTask, readTree, emitCompletion, getCommitCreatedTask, getTabStore } = setupTree();
    await act(async () => {});
    const pendingTree = createDeferred<ProjectTree>();
    readTree.mockImplementationOnce(() => pendingTree.promise);
    const controller = new AbortController();

    let commitPromise!: Promise<void>;
    act(() => {
      commitPromise = getCommitCreatedTask()(
        { taskId: "task-aborted", workspacePath },
        () => {
          useZCodeSessionStore.getState().setActiveTaskId(workspacePath, "task-aborted");
        },
        controller.signal,
        async () => {},
      );
    });
    await act(async () => {
      controller.abort();
      await commitPromise;
    });

    emitCompletion("task-aborted");
    await act(async () => {});
    expect(mutateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({ taskId: "task-aborted" }),
        mutation: { kind: "mark-unread" },
      }),
    );

    await act(async () => {
      getTabStore().getState().openSettingsTab();
      pendingTree.resolve({
        projects: [],
        tasks: [{ ...makeTask("project-1", "task-aborted"), workspacePath }],
      });
    });
  });

  it("normalizes whitespace-only workspaceIdentity in task navigation entries", () => {
    const history = pushNavEntry(createTaskNavigationHistory(), workspacePath, "task-1", "   ");
    expect(history.entries[history.cursor]).toEqual({
      kind: "task",
      workspacePath,
      taskId: "task-1",
    });
    const trimmed = pushNavEntry(history, workspacePath, "task-1", " remote:1 ");
    expect(trimmed.entries[trimmed.cursor]).toEqual({
      kind: "task",
      workspacePath,
      workspaceIdentity: "remote:1",
      taskId: "task-1",
    });
  });
});
