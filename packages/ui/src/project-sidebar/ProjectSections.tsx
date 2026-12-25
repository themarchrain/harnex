import { useContext, useMemo, useState, type ReactNode } from "react";
import { ProjectTaskListContext } from "@/project-sidebar/ProjectTaskListContext.js";
import { SortableProjects } from "@/project-sidebar/SortableProjects.js";
import type {
  ProjectSidebarProps,
  ProjectTask,
  ProjectTree,
  RemoteProjectDirectory,
  VirtualProject,
} from "@/project-sidebar/contract.js";
import { projectKey, selectProjectRows } from "@/project-sidebar/view.js";
import { ProjectTaskRows } from "@/project-sidebar/ProjectTaskRows.js";
import { PurposeSections } from "@/project-sidebar/PurposeSections.js";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { buildTaskWorkspaceKey } from "@/lib/taskQueryCache.js";
import { useZCodeSessionStore } from "@/store/zcodeSessionStore.js";

export const PROJECT_PAGE_SIZE = 5;

export function resolveVisibleUnpinnedProjects<T extends Pick<VirtualProject, "id" | "hostId">>(
  projects: readonly T[],
  visibleCount: number,
  requiredProjectKey?: string | null,
): T[] {
  const limit = Math.max(0, Math.floor(visibleCount));
  if (!requiredProjectKey) {
    return projects.slice(0, limit);
  }
  return projects.filter(
    (project, index) => index < limit || projectKey(project) === requiredProjectKey,
  );
}

export function findActiveProjectKey(
  unpinnedProjects: readonly Pick<VirtualProject, "id" | "hostId">[],
  tasks: readonly ProjectTask[],
  activeWorkspaceKey: string | undefined,
  activeTaskId: string | null | undefined,
): string | null {
  if (!activeWorkspaceKey || !activeTaskId) {
    return null;
  }
  const activeTask = tasks.find(
    (task) =>
      task.taskId === activeTaskId &&
      buildTaskWorkspaceKey(task.workspacePath, task.workspaceIdentity) === activeWorkspaceKey,
  );
  if (!activeTask?.projectId) {
    return null;
  }
  const project = unpinnedProjects.find(
    (item) => item.id === activeTask.projectId && item.hostId === activeTask.hostId,
  );
  return project ? projectKey(project) : null;
}

export function ProjectSections({
  tree,
  projects,
  directory,
  renderProject,
  onSelect,
  refresh,
  onCreate,
  onAddProject,
  hasExpandedProjects,
  canToggleProjects,
  onToggleProjects,
  onReorder,
  loading,
}: {
  tree: ProjectTree;
  projects: VirtualProject[];
  directory: RemoteProjectDirectory;
  renderProject(project: VirtualProject): ReactNode;
  onSelect: ProjectSidebarProps["onSelectTask"];
  refresh(): Promise<void>;
  onCreate(): void;
  onAddProject(): void;
  hasExpandedProjects: boolean;
  canToggleProjects: boolean;
  onToggleProjects(): void;
  onReorder(active: string, over: string): void;
  loading: boolean;
}) {
  const { intl } = useZCodeIntl();
  const taskListContext = useContext(ProjectTaskListContext);
  const reveal = taskListContext.revealTask;
  const activeTaskId = useZCodeSessionStore((state) =>
    taskListContext.activeWorkspaceKey
      ? (state.workspaces[taskListContext.activeWorkspaceKey]?.activeTaskId ?? null)
      : null,
  );
  const [visibleCount, setVisibleCount] = useState(PROJECT_PAGE_SIZE);
  const unpinnedProjects = useMemo(() => projects.filter((project) => !project.pinned), [projects]);
  const requiredProjectKey = useMemo(() => {
    if (reveal && !reveal.pinned && reveal.projectId) {
      return JSON.stringify([reveal.hostId, reveal.projectId]);
    }
    return findActiveProjectKey(
      unpinnedProjects,
      tree.tasks,
      taskListContext.activeWorkspaceKey,
      activeTaskId,
    );
  }, [activeTaskId, reveal, taskListContext.activeWorkspaceKey, tree.tasks, unpinnedProjects]);
  const visibleProjects = useMemo(
    () => resolveVisibleUnpinnedProjects(unpinnedProjects, visibleCount, requiredProjectKey),
    [requiredProjectKey, unpinnedProjects, visibleCount],
  );
  const hasMoreProjects = visibleProjects.length < unpinnedProjects.length;
  const foreignHosts = new Set(directory.hosts.map((host) => host.id));
  const revealSection =
    reveal && !reveal.pinned
      ? reveal.projectId
        ? projects.some(
            (project) =>
              project.id === reveal.projectId &&
              project.hostId === reveal.hostId &&
              !project.pinned,
          )
          ? "projects"
          : undefined
        : "conversations"
      : undefined;
  const localTasks = selectProjectRows(tree, { kind: "project", projectId: null }).filter(
    (task) => task.hostId === "local" && !foreignHosts.has(task.hostId),
  );
  return (
    <PurposeSections
      revealSection={revealSection}
      onAdd={onAddProject}
      hasExpandedProjects={hasExpandedProjects}
      canToggleProjects={canToggleProjects}
      onToggleProjects={onToggleProjects}
      onProjectsExpandedChange={() => setVisibleCount(PROJECT_PAGE_SIZE)}
      onCreate={onCreate}
      projects={
        <div>
          <SortableProjects
            projects={visibleProjects}
            renderProject={renderProject}
            onReorder={onReorder}
          />
          {hasMoreProjects ? (
            <Button
              data-testid="virtual-project-show-more"
              variant="ghost"
              size="sm"
              className="ml-8.5 h-auto p-0 text-ui-base text-foreground-subtlest hover:bg-transparent focus-visible:text-foreground"
              onClick={() => setVisibleCount((count) => count + PROJECT_PAGE_SIZE)}
            >
              {intl.formatMessage({ id: "project.showMore" })}
            </Button>
          ) : null}
        </div>
      }
      tasks={
        // 原因：任务分区遗漏项目内列表的左侧留白，导致整行背景和文字贴左；统一内缩 8px。
        <div className="pl-2">
          <ProjectTaskRows
            tasks={localTasks}
            onSelect={onSelect}
            refresh={refresh}
            showEmptyState={!loading}
          />
        </div>
      }
    />
  );
}
