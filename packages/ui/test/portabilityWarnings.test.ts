import { describe, expect, it } from "vitest";
import { groupPortabilityWarnings } from "@/settings/portabilityWarnings.js";

describe("groupPortabilityWarnings", () => {
  it("groups materialized symlinks by directory entry on Windows and POSIX paths", () => {
    const result = groupPortabilityWarnings([
      'Materialized symlink "skills/archify/SKILL.md" from target "C:\\Users\\demo\\.config\\library\\skills\\archify\\SKILL.md"',
      'Materialized symlink "skills/archify/bin/cli/runtime.mjs" from target "C:\\Users\\demo\\.config\\library\\skills\\archify\\bin\\cli\\runtime.mjs"',
      'Materialized symlink "skills/archify/SKILL.md" from target "C:\\Users\\demo\\.config\\library\\skills\\archify\\SKILL.md"',
      'Materialized symlink "skills/shared/SKILL.md" from target "/ext/other-name/SKILL.md"',
      'Materialized symlink "cli/plugins/my-plugin/plugin.json" from target "/ext/my-plugin/plugin.json"',
      'Materialized symlink "cli/memories/projects/repo-beta/MEMORY.md" from target "/ext/memories/repo-beta/MEMORY.md"',
      'Materialized symlink "cli/memories/projects/repo-beta/memory/note.md" from target "/ext/memories/repo-beta/memory/note.md"',
      'Materialized symlink "commands/linked-cmd.md" from target "/ext/commands/linked-cmd.md"',
    ]);

    expect(result.symlinkDirectories).toEqual([
      {
        key: "cli/memories/projects/repo-beta\0/ext/memories/repo-beta",
        archiveDir: "cli/memories/projects/repo-beta",
        targetDir: "/ext/memories/repo-beta",
        files: ["MEMORY.md", "memory/note.md"],
      },
      {
        key: "cli/plugins/my-plugin\0/ext/my-plugin",
        archiveDir: "cli/plugins/my-plugin",
        targetDir: "/ext/my-plugin",
        files: ["plugin.json"],
      },
      {
        key: "skills/archify\0C:\\Users\\demo\\.config\\library\\skills\\archify",
        archiveDir: "skills/archify",
        targetDir: "C:\\Users\\demo\\.config\\library\\skills\\archify",
        files: ["bin/cli/runtime.mjs", "SKILL.md"],
      },
      {
        key: "skills/shared\0/ext/other-name",
        archiveDir: "skills/shared",
        targetDir: "/ext/other-name",
        files: ["SKILL.md"],
      },
    ]);
    expect(result.totalMaterializedFileCount).toBe(6);
    expect(result.symlinkFiles).toHaveLength(1);
    expect(result.symlinkFiles[0]).toMatchObject({
      archivePath: "commands/linked-cmd.md",
      targetPath: "/ext/commands/linked-cmd.md",
    });
  });

  it("classifies dangling, cyclic, unsupported links, filtered plugins, account providers, and other notices", () => {
    const result = groupPortabilityWarnings([
      'Skipped dangling symlink "skills/old-link" -> "D:\\deleted\\old-skill"',
      'Skipped cyclic symlink "skills/demo/loop" -> "/tmp/demo"',
      'Skipped non-directory symlink "skills/file-link" -> "/tmp/a.md"',
      "Excluded removed plugins: zcode-site, image-search-plugin",
      "Excluded account-bound provider entries: account:bigmodel",
      "Ignored invalid setting.json: expected a JSON object",
    ]);

    expect(result.kindCounts).toEqual({
      danglingSymlink: 1,
      cyclicSymlink: 1,
      skippedSymlink: 1,
      removedPlugins: 2,
      accountProviders: 1,
      other: 1,
    });
    expect(result.otherNotices.map((item) => item.kind)).toEqual([
      "danglingSymlink",
      "cyclicSymlink",
      "skippedSymlink",
      "removedPlugins",
      "accountProviders",
      "other",
    ]);
    expect(result.otherNotices[0]?.text).toBe("skills/old-link → D:\\deleted\\old-skill");
  });
});
