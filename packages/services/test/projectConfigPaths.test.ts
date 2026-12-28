import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCommandsService } from "../src/commands/commandsService.js";
import { createHooksService } from "../src/hooks/hooksService.js";
import { createMcpSyncService } from "../src/mcp-sync/mcpSyncService.js";
import { createSettingsSyncService } from "../src/settings-sync/settingsSyncService.js";
import { resolveWorkspaceSubagentRoot } from "../src/subagents/subagentStorage.js";

let root: string;
let workspace: string;
let home: string;
let prevHome: string | undefined;
let prevUserProfile: string | undefined;

const noopLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "harnex-project-config-"));
  workspace = join(root, "workspace");
  home = join(root, "home");
  await mkdir(join(workspace, ".git"), { recursive: true });
  await mkdir(home, { recursive: true });
  prevHome = process.env.HOME;
  prevUserProfile = process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
});

afterEach(async () => {
  if (prevHome === undefined) delete process.env.HOME;
  else process.env.HOME = prevHome;
  if (prevUserProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = prevUserProfile;
  await rm(root, { recursive: true, force: true });
});

describe("project config paths under .agents", () => {
  it("writes and lists project commands from .agents/commands", async () => {
    const service = createCommandsService();
    const { command } = await service.writeCommandFile({
      storageLevel: "project",
      workspacePath: workspace,
      config: {
        name: "review",
        description: "Review changes",
        prompt: "Review $ARGUMENTS",
      },
    });
    const commandsRoot = join(workspace, ".agents", "commands");
    expect(command.location).toMatchObject({
      source: "agents",
      scope: "project",
      directoryPath: commandsRoot,
      projectPath: workspace,
    });
    expect(await readFile(join(commandsRoot, "review.md"), "utf8")).toContain("Review $ARGUMENTS");
    const listed = await service.list({ workspacePath: workspace });
    expect(listed.userCommands.find((item) => item.name === "/review")).toMatchObject({
      location: { source: "agents", directoryPath: commandsRoot },
    });
    await expect(stat(join(workspace, ".zcode"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("resolves project subagent config under .agents/agents", () => {
    expect(resolveWorkspaceSubagentRoot(workspace)).toBe(join(workspace, ".agents", "agents"));
  });

  it("reads and writes project MCP config through .agents/mcp.json", async () => {
    const service = createMcpSyncService();
    const config = { type: "stdio" as const, command: "node", args: ["server.js"] };
    await service.saveMcpToUserDirectory({
      action: "upsert",
      source: "zcodeagentmcp",
      name: "local",
      config,
      projectPath: workspace,
    });
    const mcpPath = join(workspace, ".agents", "mcp.json");
    expect(JSON.parse(await readFile(mcpPath, "utf8"))).toEqual({
      mcpServers: { local: config },
    });
    const loaded = await service.loadMcpFromUserDirectory({ workspacePath: workspace });
    expect(loaded.servers).toContainEqual(
      expect.objectContaining({
        name: "local",
        projectPath: workspace,
        location: expect.objectContaining({
          source: "agents",
          scope: "project",
          directoryPath: join(workspace, ".agents"),
        }),
        file: { format: "json", filePath: mcpPath },
      }),
    );
    await expect(stat(join(workspace, ".zcode"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("loads and saves project hooks through .agents/settings.json", async () => {
    const settingsPath = join(workspace, ".agents", "settings.json");
    await mkdir(dirname(settingsPath), { recursive: true });
    await writeFile(
      settingsPath,
      JSON.stringify({
        hooks: {
          enabled: true,
          events: {
            SessionStart: [
              {
                matcher: "startup",
                hooks: [{ type: "command", command: "echo project-hook", enabled: true }],
              },
            ],
          },
        },
      }),
    );
    const service = createHooksService({ logger: noopLogger as never });
    const loaded = await service.loadHooks({ workspacePath: workspace });
    const hook = loaded.hooks.find((item) => item.command === "echo project-hook");
    expect(hook).toMatchObject({
      editable: true,
      location: {
        source: "agents",
        scope: "project",
        directoryPath: join(workspace, ".agents"),
      },
    });
    await service.saveHooks({
      workspacePath: workspace,
      hooks: loaded.hooks.map((item) =>
        item.command === "echo project-hook" ? { ...item, enabled: false } : item,
      ),
    });
    const saved = JSON.parse(await readFile(settingsPath, "utf8")) as {
      hooks: { events: { SessionStart: [{ hooks: [{ enabled: boolean }] }] } };
    };
    expect(saved.hooks.events.SessionStart[0]?.hooks[0]?.enabled).toBe(false);
    await expect(stat(join(workspace, ".zcode"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("ignores workspace configuration outside .agents", async () => {
    const legacyDirectory = join(workspace, ".zcode");
    await mkdir(join(legacyDirectory, "commands"), { recursive: true });
    await writeFile(
      join(legacyDirectory, "config.json"),
      JSON.stringify({
        hooks: {
          enabled: true,
          events: {
            SessionStart: [
              { hooks: [{ type: "command", command: "echo old-hook", enabled: true }] },
            ],
          },
        },
        mcp: { servers: { old: { type: "stdio", command: "node" } } },
      }),
    );
    await writeFile(
      join(legacyDirectory, "commands", "review.md"),
      "---\\nname: review\\ndescription: Review\\n---\\nReview the workspace",
    );

    const hooks = await createHooksService({ logger: noopLogger as never }).loadHooks({
      workspacePath: workspace,
    });
    const mcp = await createMcpSyncService().loadMcpFromUserDirectory({ workspacePath: workspace });
    const commands = await createCommandsService().list({ workspacePath: workspace });

    expect(hooks.hooks.some((hook) => hook.command === "echo old-hook")).toBe(false);
    expect(mcp.servers.some((server) => server.name === "old")).toBe(false);
    expect(commands.userCommands.some((command) => command.name === "/review")).toBe(false);
  });

  it("does not create project settings when saving an empty hook list", async () => {
    const settingsPath = join(workspace, ".agents", "settings.json");
    await createHooksService({ logger: noopLogger as never }).saveHooks({
      workspacePath: workspace,
      hooks: [],
    });
    await expect(stat(settingsPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("removes the hooks field and preserves other fields when saving an empty hook list", async () => {
    const settingsPath = join(workspace, ".agents", "settings.json");
    await mkdir(dirname(settingsPath), { recursive: true });
    await writeFile(
      settingsPath,
      JSON.stringify({
        mcp: { servers: { local: { type: "stdio", command: "node" } } },
        hooks: {
          enabled: true,
          events: {
            SessionStart: [
              { hooks: [{ type: "command", command: "echo project-hook", enabled: true }] },
            ],
          },
        },
      }),
    );
    await createHooksService({ logger: noopLogger as never }).saveHooks({
      workspacePath: workspace,
      hooks: [],
    });
    const saved = JSON.parse(await readFile(settingsPath, "utf8")) as Record<string, unknown>;
    expect(saved).not.toHaveProperty("hooks");
    expect(saved.mcp).toEqual({ servers: { local: { type: "stdio", command: "node" } } });
  });

  it("imports workspace MCP servers into .agents/mcp.json using mcpServers", async () => {
    const mcpConfig = { type: "stdio" as const, command: "node", args: ["server.js"] };
    await writeFile(
      join(workspace, ".mcp.json"),
      JSON.stringify({ mcpServers: { imported: mcpConfig } }),
    );
    const agentsMcpPath = join(workspace, ".agents", "mcp.json");
    await mkdir(dirname(agentsMcpPath), { recursive: true });
    await writeFile(
      agentsMcpPath,
      JSON.stringify({ mcpServers: { existing: { type: "stdio", command: "node", args: ["old.js"] } } }),
    );
    const service = createSettingsSyncService({
      settingService: {
        get: async () => ({}) as never,
        update: async () => {},
      } as never,
    });
    const result = await service.importSelected({
      workspacePath: workspace,
      selections: [
        {
          agent: "claudeCode",
          category: "mcpServers",
          sourceScope: "project",
          targetScope: "project",
        },
      ],
    });
    expect(result).toMatchObject({ failedCount: 0, successCount: 1 });
    expect(JSON.parse(await readFile(agentsMcpPath, "utf8"))).toEqual({
      mcpServers: {
        existing: { type: "stdio", command: "node", args: ["old.js"] },
        imported: mcpConfig,
      },
    });
    await expect(stat(join(workspace, ".zcode"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});
