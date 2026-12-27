import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  WORKSPACE_FILE_SEARCH_IGNORE_FILE_NAME,
  isWorkspaceFileSearchPathIgnored,
  loadWorkspaceFileSearchIgnoreRules,
  readWorkspaceFileSearchIgnore,
  writeWorkspaceFileSearchIgnore,
} from "../src/file/workspaceFileIgnore.js";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "harnex-workspace-ignore-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("workspaceFileIgnore", () => {
  it("uses .agentsignore as the canonical file and previews a template without writing", async () => {
    expect(WORKSPACE_FILE_SEARCH_IGNORE_FILE_NAME).toBe(".agentsignore");
    await writeFile(join(root, ".gitignore"), "dist/\n", "utf8");
    const preview = await readWorkspaceFileSearchIgnore(root);
    expect(preview.source).toBe("template");
    expect(preview.content).toContain("dist/");
    expect(preview.content).toContain("node_modules/");
    await expect(stat(join(root, ".agentsignore"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(root, ".zcodeignore"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("writes and loads rules from .agentsignore without falling back to .zcodeignore", async () => {
    await writeFile(join(root, ".zcodeignore"), "legacy-only.txt\n", "utf8");
    const legacyRules = await loadWorkspaceFileSearchIgnoreRules(root);
    expect(legacyRules.source).toBe("template");
    expect(isWorkspaceFileSearchPathIgnored(legacyRules, "legacy-only.txt", "file")).toBe(false);

    await writeWorkspaceFileSearchIgnore(root, "generated/\n");
    await expect(readFile(join(root, ".agentsignore"), "utf8")).resolves.toBe("generated/\n");
    expect(await readWorkspaceFileSearchIgnore(root)).toEqual({
      content: "generated/\n",
      source: "file",
    });
    const rules = await loadWorkspaceFileSearchIgnoreRules(root);
    expect(rules.source).toBe("file");
    expect(isWorkspaceFileSearchPathIgnored(rules, "generated/file.ts", "file")).toBe(true);
  });
});
