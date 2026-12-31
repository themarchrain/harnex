export type PortabilityWarningKind =
  | "danglingSymlink"
  | "cyclicSymlink"
  | "skippedSymlink"
  | "removedPlugins"
  | "accountProviders"
  | "other";

export interface MaterializedSymlinkDirectoryGroup {
  key: string;
  archiveDir: string;
  targetDir: string;
  files: string[];
}

export interface MaterializedSymlinkFileNotice {
  key: string;
  archivePath: string;
  targetPath: string;
  raw: string;
}

export interface OtherPortabilityNotice {
  kind: PortabilityWarningKind;
  text: string;
  raw: string;
}

export interface GroupedPortabilityWarnings {
  symlinkDirectories: MaterializedSymlinkDirectoryGroup[];
  symlinkFiles: MaterializedSymlinkFileNotice[];
  otherNotices: OtherPortabilityNotice[];
  totalMaterializedFileCount: number;
  kindCounts: Record<PortabilityWarningKind, number>;
}

const MATERIALIZED_QUOTED_RE = /^Materialized symlink "([^"]+)" from target "([^"]+)"$/u;
const MATERIALIZED_ARROW_RE = /^Materialized symlink "?([^"]+?)"?\s*->\s*"?([^"]+?)"?$/u;
const DANGLING_RE = /^Skipped (?:dangling|broken) symlink\s+(.+)$/iu;
const CYCLIC_RE = /^Skipped cyclic (?:symlink|directory)\s+(.+)$/iu;
const SKIPPED_SYMLINK_RE = /^Skipped non-(?:directory|regular) symlink(?: target)?\s+(.+)$/iu;
const REMOVED_PLUGINS_RE = /^Excluded removed (?:official )?plugin(?:s| entries)?:\s*(.+)$/iu;
const ACCOUNT_PROVIDERS_RE = /^Excluded account-bound provider entries:\s*(.+)$/iu;

function getMinContainerDepth(archiveParts: readonly string[]): number {
  if (
    archiveParts[0] === "cli" &&
    archiveParts[1] === "memories" &&
    archiveParts[2] === "projects"
  ) {
    return 4;
  }
  if (archiveParts[0] === "cli" && archiveParts[1] === "plugins") {
    return 3;
  }
  if (
    archiveParts[0] === "skills" ||
    archiveParts[0] === "commands" ||
    archiveParts[0] === "agents"
  ) {
    return 2;
  }
  return 1;
}

function splitTargetPath(targetPath: string): { parts: string[]; sep: string } {
  const sep = targetPath.includes("\\") ? "\\" : "/";
  const parts = targetPath.split(/[/\\]+/u);
  return { parts, sep };
}

function parseMaterializedSymlink(
  warning: string,
): { archivePath: string; targetPath: string } | null {
  const quoted = MATERIALIZED_QUOTED_RE.exec(warning);
  if (quoted && quoted[1] && quoted[2]) {
    return { archivePath: quoted[1], targetPath: quoted[2] };
  }
  const arrow = MATERIALIZED_ARROW_RE.exec(warning);
  if (arrow && arrow[1] && arrow[2]) {
    return { archivePath: arrow[1].trim(), targetPath: arrow[2].trim() };
  }
  return null;
}

function normalizeSymlinkDetail(detail: string): string {
  return detail
    .trim()
    .replace(/^"([^"]+)"\s*->\s*"([^"]+)"$/u, "$1 → $2")
    .replace(/\s*->\s*/u, " → ");
}

function classifyOtherWarning(warning: string): OtherPortabilityNotice {
  const dangling = DANGLING_RE.exec(warning);
  if (dangling?.[1]) {
    return { kind: "danglingSymlink", text: normalizeSymlinkDetail(dangling[1]), raw: warning };
  }
  const cyclic = CYCLIC_RE.exec(warning);
  if (cyclic?.[1]) {
    return { kind: "cyclicSymlink", text: normalizeSymlinkDetail(cyclic[1]), raw: warning };
  }
  const skipped = SKIPPED_SYMLINK_RE.exec(warning);
  if (skipped?.[1]) {
    return { kind: "skippedSymlink", text: normalizeSymlinkDetail(skipped[1]), raw: warning };
  }
  const plugins = REMOVED_PLUGINS_RE.exec(warning);
  if (plugins?.[1]) {
    return { kind: "removedPlugins", text: plugins[1].trim(), raw: warning };
  }
  const providers = ACCOUNT_PROVIDERS_RE.exec(warning);
  if (providers?.[1]) {
    return { kind: "accountProviders", text: providers[1].trim(), raw: warning };
  }
  return { kind: "other", text: warning, raw: warning };
}

function countCommaItems(text: string): number {
  const items = text
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return Math.max(1, items.length);
}

/**
 * 将后端返回的扁平 warnings 字符串数组按符号链接目录入口与提示类别聚合，
 * 兼容历史 `warnings: string[]` 契约且不丢失任何原始条目路径信息。
 */
export function groupPortabilityWarnings(warnings: readonly string[]): GroupedPortabilityWarnings {
  const directoryMap = new Map<
    string,
    { archiveDir: string; targetDir: string; fileSet: Set<string> }
  >();
  const symlinkFiles: MaterializedSymlinkFileNotice[] = [];
  const otherNotices: OtherPortabilityNotice[] = [];
  const kindCounts: Record<PortabilityWarningKind, number> = {
    danglingSymlink: 0,
    cyclicSymlink: 0,
    skippedSymlink: 0,
    removedPlugins: 0,
    accountProviders: 0,
    other: 0,
  };

  for (const warning of warnings) {
    const trimmed = warning.trim();
    if (!trimmed) continue;

    const materialized = parseMaterializedSymlink(trimmed);
    if (materialized) {
      const archiveParts = materialized.archivePath.replaceAll("\\", "/").split("/");
      const { parts: targetParts, sep } = splitTargetPath(materialized.targetPath);
      const minDepth = getMinContainerDepth(archiveParts);

      let stripCount = 0;
      while (
        archiveParts.length - stripCount > minDepth &&
        targetParts.length - stripCount > 1 &&
        archiveParts[archiveParts.length - 1 - stripCount] ===
          targetParts[targetParts.length - 1 - stripCount]
      ) {
        stripCount += 1;
      }

      if (stripCount > 0) {
        const archiveDir = archiveParts.slice(0, archiveParts.length - stripCount).join("/");
        const targetDir = targetParts.slice(0, targetParts.length - stripCount).join(sep);
        const relFile = archiveParts.slice(archiveParts.length - stripCount).join("/");
        const key = `${archiveDir}\0${targetDir}`;
        let group = directoryMap.get(key);
        if (!group) {
          group = { archiveDir, targetDir, fileSet: new Set<string>() };
          directoryMap.set(key, group);
        }
        group.fileSet.add(relFile);
      } else {
        symlinkFiles.push({
          key: `${materialized.archivePath}\0${materialized.targetPath}`,
          archivePath: materialized.archivePath,
          targetPath: materialized.targetPath,
          raw: trimmed,
        });
      }
      continue;
    }

    const other = classifyOtherWarning(trimmed);
    otherNotices.push(other);
    if (other.kind === "removedPlugins" || other.kind === "accountProviders") {
      kindCounts[other.kind] += countCommaItems(other.text);
    } else {
      kindCounts[other.kind] += 1;
    }
  }

  const symlinkDirectories: MaterializedSymlinkDirectoryGroup[] = Array.from(directoryMap.entries())
    .map(([key, group]) => ({
      key,
      archiveDir: group.archiveDir,
      targetDir: group.targetDir,
      files: Array.from(group.fileSet).sort((a, b) => a.localeCompare(b)),
    }))
    .sort(
      (a, b) => a.archiveDir.localeCompare(b.archiveDir) || a.targetDir.localeCompare(b.targetDir),
    );

  const totalMaterializedFileCount = symlinkDirectories.reduce(
    (sum, group) => sum + group.files.length,
    0,
  );

  return {
    symlinkDirectories,
    symlinkFiles,
    otherNotices,
    totalMaterializedFileCount,
    kindCounts,
  };
}
