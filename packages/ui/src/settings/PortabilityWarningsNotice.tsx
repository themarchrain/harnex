import { Fragment, useMemo, useState } from "react";
import { AlertTriangle, ChevronRight } from "lucide-react";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  groupPortabilityWarnings,
  type PortabilityWarningKind,
} from "@/settings/portabilityWarnings.js";

const KIND_LABEL_ID: Record<PortabilityWarningKind, string> = {
  danglingSymlink: "settings.portabilityWarnings.kind.danglingSymlink",
  cyclicSymlink: "settings.portabilityWarnings.kind.cyclicSymlink",
  skippedSymlink: "settings.portabilityWarnings.kind.skippedSymlink",
  removedPlugins: "settings.portabilityWarnings.kind.removedPlugins",
  accountProviders: "settings.portabilityWarnings.kind.accountProviders",
  other: "settings.portabilityWarnings.kind.other",
};

export interface PortabilityWarningsNoticeProps {
  warnings: readonly string[];
  title: string;
  testId: string;
}

/**
 * 数据迁移与备份还原共用的聚合提示区：
 * 默认收起为 1 行汇总摘要；展开后外层与各符号链接目录内部均带独立固定最大高度纵向滚动条。
 */
export function PortabilityWarningsNotice({
  warnings,
  title,
  testId,
}: PortabilityWarningsNoticeProps) {
  const { intl } = useZCodeIntl();
  const [expanded, setExpanded] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set());

  const grouped = useMemo(() => groupPortabilityWarnings(warnings), [warnings]);

  const summaryParts = useMemo(() => {
    const parts: string[] = [];
    if (grouped.symlinkDirectories.length > 0) {
      parts.push(
        intl.formatMessage(
          { id: "settings.portabilityWarnings.summary.symlinkDirs" },
          {
            dirCount: grouped.symlinkDirectories.length,
            fileCount: grouped.totalMaterializedFileCount,
          },
        ),
      );
    }
    if (grouped.symlinkFiles.length > 0) {
      parts.push(
        intl.formatMessage(
          { id: "settings.portabilityWarnings.summary.symlinkFiles" },
          { count: grouped.symlinkFiles.length },
        ),
      );
    }
    if (grouped.kindCounts.danglingSymlink > 0) {
      parts.push(
        intl.formatMessage(
          { id: "settings.portabilityWarnings.summary.danglingSymlink" },
          { count: grouped.kindCounts.danglingSymlink },
        ),
      );
    }
    if (grouped.kindCounts.cyclicSymlink > 0) {
      parts.push(
        intl.formatMessage(
          { id: "settings.portabilityWarnings.summary.cyclicSymlink" },
          { count: grouped.kindCounts.cyclicSymlink },
        ),
      );
    }
    if (grouped.kindCounts.skippedSymlink > 0) {
      parts.push(
        intl.formatMessage(
          { id: "settings.portabilityWarnings.summary.skippedSymlink" },
          { count: grouped.kindCounts.skippedSymlink },
        ),
      );
    }
    if (grouped.kindCounts.removedPlugins > 0) {
      parts.push(
        intl.formatMessage(
          { id: "settings.portabilityWarnings.summary.removedPlugins" },
          { count: grouped.kindCounts.removedPlugins },
        ),
      );
    }
    if (grouped.kindCounts.accountProviders > 0) {
      parts.push(
        intl.formatMessage(
          { id: "settings.portabilityWarnings.summary.accountProviders" },
          { count: grouped.kindCounts.accountProviders },
        ),
      );
    }
    if (grouped.kindCounts.other > 0) {
      parts.push(
        intl.formatMessage(
          { id: "settings.portabilityWarnings.summary.other" },
          { count: grouped.kindCounts.other },
        ),
      );
    }
    return parts;
  }, [grouped, intl]);

  if (warnings.length === 0 || summaryParts.length === 0) return null;

  const toggleGroup = (key: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <div
      data-testid={testId}
      className="overflow-hidden rounded-lg border border-warning/35 bg-warning/10"
    >
      <div className="flex items-center justify-between gap-3 px-3 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-ui-xs text-warning">
          <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="font-semibold">{title}</span>
          {summaryParts.map((part, index) => (
            <Fragment key={`${part}-${index}`}>
              {index > 0 ? (
                <span aria-hidden="true" className="opacity-45">
                  ·
                </span>
              ) : null}
              <span>{part}</span>
            </Fragment>
          ))}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid={`${testId}-toggle`}
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          className="h-6 shrink-0 px-2 text-ui-xs text-warning hover:bg-warning/15 hover:text-warning"
        >
          {intl.formatMessage({
            id: expanded
              ? "settings.portabilityWarnings.collapse"
              : "settings.portabilityWarnings.expand",
          })}
        </Button>
      </div>

      {expanded ? (
        <div
          data-testid={`${testId}-body`}
          className="flex max-h-60 flex-col gap-1.5 overflow-y-auto border-t border-warning/35 px-2.5 py-2"
        >
          {grouped.symlinkDirectories.map((group, index) => {
            const groupOpen = expandedGroups.has(group.key);
            return (
              <div
                key={group.key}
                data-testid={`${testId}-group-${index}`}
                className="shrink-0 overflow-hidden rounded-md border border-border/80 bg-surface"
              >
                <button
                  type="button"
                  data-testid={`${testId}-group-toggle-${index}`}
                  aria-expanded={groupOpen}
                  onClick={() => toggleGroup(group.key)}
                  className="flex w-full cursor-pointer items-center justify-between gap-2.5 px-2.5 py-1.5 text-left text-ui-xs text-foreground hover:bg-foreground/5"
                >
                  <span className="flex min-w-0 flex-1 items-center gap-1.5">
                    <ChevronRight
                      className={cn(
                        "size-3.5 shrink-0 text-foreground-subtle transition-transform",
                        groupOpen && "rotate-90",
                      )}
                      aria-hidden="true"
                    />
                    <span className="truncate font-mono text-foreground" title={group.archiveDir}>
                      {group.archiveDir}
                    </span>
                    <span
                      aria-hidden="true"
                      className="shrink-0 text-[11px] text-foreground-subtle"
                    >
                      →
                    </span>
                    <span
                      className="min-w-0 truncate font-mono text-[11px] text-foreground-subtle"
                      title={group.targetDir}
                    >
                      {group.targetDir}
                    </span>
                  </span>
                  <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] tabular-nums text-foreground-subtle">
                    {intl.formatMessage(
                      { id: "settings.portabilityWarnings.fileCount" },
                      { count: group.files.length },
                    )}
                  </span>
                </button>
                {groupOpen ? (
                  <div
                    data-testid={`${testId}-group-files-${index}`}
                    className="max-h-40 overflow-y-auto border-t border-border/60 py-1.5 pl-8 pr-2.5 font-mono text-[11px] leading-relaxed text-foreground-subtle"
                  >
                    {group.files.map((relFile) => (
                      <div key={relFile} className="break-all">
                        {`${group.archiveDir}/${relFile}`}
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}

          {grouped.symlinkFiles.map((item, index) => (
            <div
              key={`${item.key}-${index}`}
              data-testid={`${testId}-symlink-file-${index}`}
              className="flex shrink-0 items-center justify-between gap-2.5 rounded-md border border-border/80 bg-surface px-2.5 py-1.5 text-ui-xs"
            >
              <span className="shrink-0 font-medium text-warning">
                {intl.formatMessage({ id: "settings.portabilityWarnings.kind.symlinkFile" })}
              </span>
              <span
                className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground-subtle"
                title={`${item.archivePath} → ${item.targetPath}`}
              >
                {`${item.archivePath} → ${item.targetPath}`}
              </span>
            </div>
          ))}

          {grouped.otherNotices.map((notice, index) => (
            <div
              key={`${notice.kind}-${index}-${notice.text}`}
              data-testid={`${testId}-other-${index}`}
              className="flex shrink-0 items-center justify-between gap-2.5 rounded-md border border-border/80 bg-surface px-2.5 py-1.5 text-ui-xs"
            >
              <span className="shrink-0 font-medium text-warning">
                {intl.formatMessage({ id: KIND_LABEL_ID[notice.kind] })}
              </span>
              <span
                className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground-subtle"
                title={notice.text}
              >
                {notice.text}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
