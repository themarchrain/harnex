import { createHash, randomBytes } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKUP_INVALID_PASSWORD, type DataPortabilityModuleSelection } from "@zcode/shared";
import {
  createSystemCredentialCipher,
  type CredentialKeyStore,
} from "@zcode/shared/credential-security";
import { afterEach, describe, expect, it } from "vitest";
import { createCredentialService } from "../src/credential/credentialService.js";
import {
  createBackupRestoreEngine,
  createDataPathsFromRoot,
  isEncryptedArchiveEnvelope,
} from "../src/data-portability/node.js";
import { getDataBaseDir, setDataBaseDir } from "../src/paths.js";

const tempDirs: string[] = [];
const BACKUP_PASSWORD = "Harnex-E2E-Pass-2026!";

const FULL_SELECTION: DataPortabilityModuleSelection = {
  sessions: true,
  settings: true,
  providers: true,
  includeApiKeys: true,
  agentAssets: true,
  memories: true,
};

async function makeTempDir(prefix = "harnex-portability-e2e-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  setDataBaseDir(null);
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

function createSyntheticKeyStore(initialKey = randomBytes(32)): CredentialKeyStore {
  let encoded: string | null = initialKey.toString("base64url");
  return {
    async get() {
      return encoded;
    },
    async set(value: string) {
      encoded = value;
    },
  };
}

function sha256Hex(content: Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

function isPermissionDeniedForFileSymlink(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return process.platform === "win32" && (code === "EPERM" || code === "UNKNOWN");
}

async function createIsolatedCredentialService(dataBaseDir: string, keyStore: CredentialKeyStore) {
  setDataBaseDir(dataBaseDir);
  const credentialsFile = join(dataBaseDir, ".harnex", "v2", "credentials.json");
  await mkdir(dirname(credentialsFile), { recursive: true });
  const cipherProvider = createSystemCredentialCipher({
    filePath: credentialsFile,
    env: {},
    keyStore,
  });
  return createCredentialService({ cipherProvider });
}

async function collectTreeHashes(
  rootDir: string,
): Promise<{ files: Record<string, string>; symlinks: string[] }> {
  const files: Record<string, string> = {};
  const symlinks: string[] = [];

  const walk = async (absDir: string, relPrefix: string): Promise<void> => {
    const entries = (await readdir(absDir)).sort();
    for (const name of entries) {
      const nextAbs = join(absDir, name);
      const nextRel = relPrefix ? posix.join(relPrefix, name) : name;
      const info = await lstat(nextAbs);
      if (info.isSymbolicLink()) {
        symlinks.push(nextRel);
        continue;
      }
      if (info.isDirectory()) {
        await walk(nextAbs, nextRel);
        continue;
      }
      if (info.isFile()) {
        files[nextRel] = sha256Hex(await readFile(nextAbs));
      }
    }
  };

  await walk(rootDir, "");
  symlinks.sort();
  return { files, symlinks };
}

function readTableRows(dbPath: string, table: string, orderBy: string): unknown[] {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare(`SELECT * FROM "${table}" ORDER BY ${orderBy}`).all();
  } finally {
    db.close();
  }
}

async function seedTasksIndexDb(dbPath: string): Promise<void> {
  await mkdir(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      CREATE TABLE hosts (host_id TEXT PRIMARY KEY, kind TEXT NOT NULL);
      CREATE TABLE projects (project_id TEXT PRIMARY KEY, host_id TEXT NOT NULL REFERENCES hosts(host_id), name TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE project_roots (project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE, root_path TEXT NOT NULL, position INTEGER NOT NULL, is_primary INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (project_id, root_path));
      CREATE TABLE task_groups (group_id TEXT PRIMARY KEY, title TEXT NOT NULL);
      CREATE TABLE tasks (workspace_key TEXT NOT NULL, task_id TEXT NOT NULL, project_id TEXT, title TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (workspace_key, task_id));
      CREATE TABLE task_group_members (group_id TEXT NOT NULL REFERENCES task_groups(group_id) ON DELETE CASCADE, workspace_key TEXT NOT NULL, task_id TEXT NOT NULL, PRIMARY KEY (workspace_key, task_id));
      CREATE TABLE off_peak_tasks (off_peak_task_id TEXT PRIMARY KEY, title TEXT NOT NULL);
      CREATE TABLE task_purge (workspace_key TEXT NOT NULL, task_id TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending', 'deleted')), PRIMARY KEY (workspace_key, task_id));
      CREATE TABLE tasks_schema_migration (id TEXT PRIMARY KEY, checksum TEXT NOT NULL);
    `);
    db.prepare("INSERT INTO hosts (host_id, kind) VALUES (?, ?)").run("h-local", "local");
    db.prepare("INSERT INTO projects (project_id, host_id, name, deleted) VALUES (?, ?, ?, 0)").run(
      "proj-alpha",
      "h-local",
      "Alpha",
    );
    db.prepare(
      "INSERT INTO project_roots (project_id, root_path, position, is_primary) VALUES (?, ?, ?, ?)",
    ).run("proj-alpha", "/workspace/alpha", 0, 1);
    db.prepare(
      "INSERT INTO project_roots (project_id, root_path, position, is_primary) VALUES (?, ?, ?, ?)",
    ).run("proj-alpha", "/workspace/alpha-docs", 1, 0);
    db.prepare("INSERT INTO task_groups (group_id, title) VALUES (?, ?)").run("grp-main", "Main");
    db.prepare(
      "INSERT INTO tasks (workspace_key, task_id, project_id, title, deleted) VALUES (?, ?, ?, ?, 0)",
    ).run("/workspace/alpha", "task-1", "proj-alpha", "Refactor backup flow");
    db.prepare(
      "INSERT INTO tasks (workspace_key, task_id, project_id, title, deleted) VALUES (?, ?, ?, ?, 0)",
    ).run("/workspace/alpha", "task-2", "proj-alpha", "Verify restore snapshot");
    db.prepare(
      "INSERT INTO tasks (workspace_key, task_id, project_id, title, deleted) VALUES (?, ?, ?, ?, 0)",
    ).run("/workspace/alpha", "task-purged", "proj-alpha", "Should remain excluded");
    db.prepare(
      "INSERT INTO task_purge (workspace_key, task_id, state) VALUES (?, ?, 'deleted')",
    ).run("/workspace/alpha", "task-purged");
    db.prepare(
      "INSERT INTO task_group_members (group_id, workspace_key, task_id) VALUES (?, ?, ?)",
    ).run("grp-main", "/workspace/alpha", "task-1");
    db.prepare("INSERT INTO off_peak_tasks (off_peak_task_id, title) VALUES (?, ?)").run(
      "op-excluded",
      "Excluded off-peak task",
    );
    db.prepare("INSERT INTO tasks_schema_migration (id, checksum) VALUES (?, ?)").run(
      "0001_tasks_init",
      "chk-tasks-0001",
    );
  } finally {
    db.close();
  }
}

async function seedCliDb(dbPath: string): Promise<void> {
  await mkdir(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL);
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE, data TEXT NOT NULL);
      CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL REFERENCES message(id) ON DELETE CASCADE, session_id TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE todo (session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE, position INTEGER NOT NULL, content TEXT NOT NULL, PRIMARY KEY (session_id, position));
      CREATE TABLE schema_migration (id TEXT PRIMARY KEY, checksum TEXT NOT NULL);
    `);
    db.prepare("INSERT INTO session (id, project_id, title) VALUES (?, ?, ?)").run(
      "sess-1",
      "proj-alpha",
      "Full backup verification",
    );
    db.prepare("INSERT INTO message (id, session_id, data) VALUES (?, ?, ?)").run(
      "msg-1",
      "sess-1",
      JSON.stringify({ role: "user", text: "Export encrypted archive" }),
    );
    db.prepare("INSERT INTO part (id, message_id, session_id, data) VALUES (?, ?, ?, ?)").run(
      "part-1",
      "msg-1",
      "sess-1",
      JSON.stringify({ type: "text", text: "Export encrypted archive" }),
    );
    db.prepare("INSERT INTO todo (session_id, position, content) VALUES (?, ?, ?)").run(
      "sess-1",
      0,
      "Compare restored hashes",
    );
    db.prepare("INSERT INTO schema_migration (id, checksum) VALUES (?, ?)").run(
      "0001_cli_init",
      "chk-cli-0001",
    );
  } finally {
    db.close();
  }
}

describe("dataPortability end-to-end encrypted 5-module round trip", () => {
  it("exports and restores all 5 modules with real encrypted credentials and symlink materialization", async () => {
    const prevCredFileEnv = {
      HARNEX_CREDENTIALS_FILE: process.env.HARNEX_CREDENTIALS_FILE,
      ZCODE_CREDENTIALS_FILE: process.env.ZCODE_CREDENTIALS_FILE,
    };
    delete process.env.HARNEX_CREDENTIALS_FILE;
    delete process.env.ZCODE_CREDENTIALS_FILE;

    try {
      const sandbox = await makeTempDir();
      const machineABase = join(sandbox, "machine-a");
      const machineBBase = join(sandbox, "machine-b");
      const externalRoot = join(sandbox, "external-agents");
      const srcRoot = join(machineABase, ".harnex");
      const dstRoot = join(machineBBase, ".harnex");
      const archivePath = join(sandbox, "exports", "round-trip.harnex-backup");

      const srcPaths = createDataPathsFromRoot(srcRoot);
      const dstPaths = createDataPathsFromRoot(dstRoot);

      // Module 1: real SQLite databases with WAL, primary roots, purge guard, and migration ledgers.
      await seedTasksIndexDb(srcPaths.tasksIndexDbPath);
      await seedCliDb(srcPaths.cliDbPath);

      // Module 2: portable settings mixed with machine-bound and forbidden fields.
      await writeFile(
        srcPaths.settingsFilePath,
        JSON.stringify({
          locale: "en-US",
          localePreference: "en-US",
          scrollSentMessageToTopEnabled: false,
          memoryEnabled: true,
          messageStreamShowReasoning: false,
          taskAutoArchiveEnabled: true,
          taskAutoArchiveOlderThanDays: 14,
          desktopZoomLevel: 2,
          dataBaseDir: machineABase,
          activeAccountId: "acct-must-drop",
          telemetryEnabled: true,
          "zcode-site-enabled": true,
        }),
        "utf-8",
      );

      // Module 3: provider config + real AES-256-GCM encrypted credentials using Machine A's key.
      await writeFile(
        srcPaths.providerConfigFilePath,
        JSON.stringify({
          schemaVersion: 1,
          config: {
            providerOrder: ["account:bigmodel", "custom-openai", "custom-anthropic"],
            providerConfigRules: {
              providerRules: [
                {
                  providerId: "account:bigmodel",
                  config: {
                    access: { type: "zhipu-account", accountType: "bigmodel", mode: "start-plan" },
                  },
                },
                {
                  providerId: "custom-openai",
                  providerName: "Synthetic OpenAI",
                  config: {
                    access: { type: "api-key", apiKey: "sk-synth-inline-openai-001" },
                    api: {
                      type: "openai-chat-completions",
                      baseUrl: "https://example.invalid/v1",
                    },
                  },
                },
                {
                  providerId: "custom-anthropic",
                  providerName: "Synthetic Anthropic",
                  config: {
                    access: { type: "api-key", apiKey: "sk-synth-inline-anthropic-002" },
                    api: { type: "anthropic-messages", baseUrl: "https://example.invalid" },
                  },
                },
              ],
            },
            modelConfigRules: {
              providerModelRules: [
                { providerId: "custom-openai", modelId: "gpt-synth", config: {} },
                { providerId: "account:bigmodel", modelId: "glm-drop", config: {} },
              ],
              manualProviderModelRules: [],
            },
          },
        }),
        "utf-8",
      );

      const expectedApiKeys: Record<string, string> = {
        "provider:openai:api-key": "sk-synth-cred-openai-111",
        "provider:anthropic:api-key": "sk-synth-cred-anthropic-222",
        "provider-api-key:openrouter": "sk-synth-cred-openrouter-333",
      };
      const machineACredService = await createIsolatedCredentialService(
        machineABase,
        createSyntheticKeyStore(),
      );
      expect(getDataBaseDir()).toBe(machineABase);
      for (const [key, value] of Object.entries(expectedApiKeys)) {
        await machineACredService.save(key, value);
      }
      await machineACredService.save("oauth:bigmodel:access_token", "oauth-must-not-export");
      await machineACredService.save("zcodejwttoken", "jwt-must-not-export");
      await machineACredService.save("bot:telegram:token", "bot-must-not-export");

      // Confirm credentials on disk are real enc:v2:os ciphertexts (zero plaintext).
      const srcCredRawText = await readFile(srcPaths.credentialsFilePath, "utf-8");
      const srcCredRecord = JSON.parse(srcCredRawText) as Record<string, string>;
      for (const [key, plain] of Object.entries(expectedApiKeys)) {
        expect(srcCredRecord[key]).toMatch(/^enc:v2:os:/);
        expect(srcCredRawText).not.toContain(plain);
      }

      // Module 4: regular assets, valid dir symlink/junction, valid file symlink, dangling & cyclic links.
      await mkdir(join(srcRoot, "skills", "regular-skill"), { recursive: true });
      await mkdir(join(srcRoot, "commands"), { recursive: true });
      await mkdir(join(srcRoot, "agents"), { recursive: true });
      await mkdir(join(srcRoot, "cli", "plugins", "demo-plugin", "data"), { recursive: true });
      await mkdir(join(srcRoot, "cli", "plugins", "demo-plugin", "cache"), { recursive: true });
      await writeFile(join(srcRoot, "AGENTS.md"), "# Harnex E2E Agents\n", "utf-8");
      await writeFile(
        join(srcRoot, "skills", "regular-skill", "SKILL.md"),
        "# Regular Skill\n",
        "utf-8",
      );
      await writeFile(join(srcRoot, "commands", "deploy.md"), "Run deploy check\n", "utf-8");
      await writeFile(join(srcRoot, "agents", "reviewer.md"), "Review diffs\n", "utf-8");
      await writeFile(
        join(srcRoot, "cli", "plugins", "demo-plugin", "plugin.json"),
        JSON.stringify({ name: "demo-plugin" }),
        "utf-8",
      );
      await writeFile(
        join(srcRoot, "cli", "plugins", "demo-plugin", "data", "runtime.json"),
        "exclude-me",
        "utf-8",
      );
      await writeFile(
        join(srcRoot, "cli", "plugins", "demo-plugin", "cache", "tmp.bin"),
        "exclude-me",
        "utf-8",
      );
      await writeFile(
        srcPaths.cliConfigFilePath,
        JSON.stringify({
          mcp: { servers: { docs: { command: "node", args: ["docs.js"] } } },
          hooks: { enabled: true, events: { PreToolUse: [{ matcher: "Bash", hooks: [] }] } },
          plugins: {
            enabledPlugins: {
              "demo-plugin@local": true,
              "zcode-site@zcode-plugins-official": true,
            },
          },
          localOnlyField: "drop-me",
        }),
        "utf-8",
      );

      const expectedSymlinkSources: Array<{ archivePath: string; targetPath: string }> = [];
      const linkedSkillDir = join(externalRoot, "skills", "shared-skill");
      await mkdir(join(linkedSkillDir, "references"), { recursive: true });
      const linkedSkillMain = join(linkedSkillDir, "SKILL.md");
      const linkedSkillGuide = join(linkedSkillDir, "references", "guide.md");
      await writeFile(linkedSkillMain, "# Materialized Shared Skill\n", "utf-8");
      await writeFile(linkedSkillGuide, "Shared reference notes\n", "utf-8");
      await symlink(
        linkedSkillDir,
        join(srcRoot, "skills", "shared-skill"),
        process.platform === "win32" ? "junction" : undefined,
      );
      expectedSymlinkSources.push(
        {
          archivePath: "skills/shared-skill/SKILL.md",
          targetPath: await realpath(linkedSkillMain),
        },
        {
          archivePath: "skills/shared-skill/references/guide.md",
          targetPath: await realpath(linkedSkillGuide),
        },
      );

      const linkedCmdFile = join(externalRoot, "commands", "linked-cmd.md");
      await mkdir(dirname(linkedCmdFile), { recursive: true });
      await writeFile(linkedCmdFile, "# Linked command content\n", "utf-8");
      let usedFileSymlinkFallback = false;
      try {
        await symlink(linkedCmdFile, join(srcRoot, "commands", "linked-cmd.md"));
        expectedSymlinkSources.push({
          archivePath: "commands/linked-cmd.md",
          targetPath: await realpath(linkedCmdFile),
        });
      } catch (error) {
        if (!isPermissionDeniedForFileSymlink(error)) throw error;
        usedFileSymlinkFallback = true;
        const linkedCmdDir = join(externalRoot, "commands-dir");
        await mkdir(linkedCmdDir, { recursive: true });
        const fallbackFile = join(linkedCmdDir, "linked-cmd.md");
        await writeFile(fallbackFile, "# Linked command content\n", "utf-8");
        await symlink(linkedCmdDir, join(srcRoot, "commands", "linked-cmd-dir"), "junction");
        expectedSymlinkSources.push({
          archivePath: "commands/linked-cmd-dir/linked-cmd.md",
          targetPath: await realpath(fallbackFile),
        });
      }

      // Dangling symlink must not abort export.
      if (process.platform === "win32") {
        const doomed = join(externalRoot, "doomed-dangling-dir");
        await mkdir(doomed, { recursive: true });
        await symlink(doomed, join(srcRoot, "skills", "dangling-skill"), "junction");
        await rm(doomed, { recursive: true, force: true });
      } else {
        await symlink(
          join(externalRoot, "non-existent.md"),
          join(srcRoot, "skills", "dangling.md"),
        );
      }

      // Cyclic symlink must not hang or abort export.
      await symlink(
        join(srcRoot, "skills", "regular-skill"),
        join(srcRoot, "skills", "regular-skill", "loop"),
        process.platform === "win32" ? "junction" : undefined,
      );

      // Module 5: workspace memories (regular workspace + linked workspace).
      const memAlphaDir = join(srcRoot, "cli", "memories", "projects", "repo-alpha");
      await mkdir(join(memAlphaDir, "memory"), { recursive: true });
      await writeFile(join(memAlphaDir, "MEMORY.md"), "# Alpha index\n", "utf-8");
      await writeFile(
        join(memAlphaDir, "memory", "architecture.md"),
        "Alpha architecture notes\n",
        "utf-8",
      );

      const linkedMemBetaDir = join(externalRoot, "memories", "repo-beta");
      await mkdir(join(linkedMemBetaDir, "memory"), { recursive: true });
      const betaIndex = join(linkedMemBetaDir, "MEMORY.md");
      const betaRelease = join(linkedMemBetaDir, "memory", "release.md");
      await writeFile(betaIndex, "# Beta index\n", "utf-8");
      await writeFile(betaRelease, "Beta release notes\n", "utf-8");
      await symlink(
        linkedMemBetaDir,
        join(srcRoot, "cli", "memories", "projects", "repo-beta"),
        process.platform === "win32" ? "junction" : undefined,
      );
      expectedSymlinkSources.push(
        {
          archivePath: "cli/memories/projects/repo-beta/MEMORY.md",
          targetPath: await realpath(betaIndex),
        },
        {
          archivePath: "cli/memories/projects/repo-beta/memory/release.md",
          targetPath: await realpath(betaRelease),
        },
      );
      expectedSymlinkSources.sort(
        (a, b) =>
          a.archivePath.localeCompare(b.archivePath) || a.targetPath.localeCompare(b.targetPath),
      );

      // Capture pre-export source structural snapshot.
      const expectedFilesBeforeExport: Record<string, string> = {};
      const expectedAgentPaths = [
        "AGENTS.md",
        "agents/reviewer.md",
        "cli/plugins/demo-plugin/plugin.json",
        "commands/deploy.md",
        usedFileSymlinkFallback
          ? "commands/linked-cmd-dir/linked-cmd.md"
          : "commands/linked-cmd.md",
        "skills/regular-skill/SKILL.md",
        "skills/shared-skill/SKILL.md",
        "skills/shared-skill/references/guide.md",
      ];
      const expectedMemoryPaths = [
        "cli/memories/projects/repo-alpha/MEMORY.md",
        "cli/memories/projects/repo-alpha/memory/architecture.md",
        "cli/memories/projects/repo-beta/MEMORY.md",
        "cli/memories/projects/repo-beta/memory/release.md",
      ];
      for (const rel of [...expectedAgentPaths, ...expectedMemoryPaths]) {
        expectedFilesBeforeExport[rel] = sha256Hex(
          await readFile(join(srcRoot, ...rel.split("/"))),
        );
      }
      const sourceSnapshot = {
        hosts: readTableRows(srcPaths.tasksIndexDbPath, "hosts", "host_id"),
        projects: readTableRows(srcPaths.tasksIndexDbPath, "projects", "project_id"),
        projectRoots: readTableRows(
          srcPaths.tasksIndexDbPath,
          "project_roots",
          "project_id, position",
        ),
        taskGroups: readTableRows(srcPaths.tasksIndexDbPath, "task_groups", "group_id"),
        tasks: readTableRows(srcPaths.tasksIndexDbPath, "tasks", "task_id"),
        taskGroupMembers: readTableRows(
          srcPaths.tasksIndexDbPath,
          "task_group_members",
          "group_id, task_id",
        ),
        tasksMigrations: readTableRows(srcPaths.tasksIndexDbPath, "tasks_schema_migration", "id"),
        sessions: readTableRows(srcPaths.cliDbPath, "session", "id"),
        messages: readTableRows(srcPaths.cliDbPath, "message", "id"),
        parts: readTableRows(srcPaths.cliDbPath, "part", "id"),
        todos: readTableRows(srcPaths.cliDbPath, "todo", "session_id, position"),
        cliMigrations: readTableRows(srcPaths.cliDbPath, "schema_migration", "id"),
        assetHashes: expectedFilesBeforeExport,
        apiKeys: expectedApiKeys,
        symlinkSources: expectedSymlinkSources,
      };
      const sourceTreeBeforeExport = await collectTreeHashes(srcRoot);

      // Export encrypted backup archive from Machine A.
      const machineAEngine = createBackupRestoreEngine({
        getPaths: () => srcPaths,
        credentialService: machineACredService,
        appVersion: "0.0.1",
        now: () => Date.UTC(2026, 11, 30, 8, 0, 0),
      });
      const exported = await machineAEngine.exportBackup({
        outputPath: archivePath,
        selection: FULL_SELECTION,
        password: BACKUP_PASSWORD,
      });
      expect(exported.encrypted).toBe(true);
      expect(exported.manifest.includesApiKeys).toBe(true);
      expect(exported.manifest.symlinkSources).toEqual(expectedSymlinkSources);

      const rawArchive = await readFile(archivePath);
      expect(isEncryptedArchiveEnvelope(rawArchive)).toBe(true);
      for (const secret of Object.values(expectedApiKeys)) {
        expect(rawArchive.includes(Buffer.from(secret))).toBe(false);
      }
      expect(rawArchive.includes(Buffer.from("sk-synth-inline-openai-001"))).toBe(false);
      if (process.platform !== "win32") {
        expect((await lstat(archivePath)).mode & 0o777).toBe(0o600);
      }

      // Switch to blank isolated Machine B with a DIFFERENT synthetic OS encryption key.
      const machineBCredService = await createIsolatedCredentialService(
        machineBBase,
        createSyntheticKeyStore(),
      );
      expect(getDataBaseDir()).toBe(machineBBase);
      const machineBEngine = createBackupRestoreEngine({
        getPaths: () => dstPaths,
        credentialService: machineBCredService,
        appVersion: "0.0.1",
        now: () => Date.UTC(2026, 11, 30, 9, 0, 0),
      });

      expect(await machineBEngine.inspectBackup({ archivePath })).toEqual({
        status: "passwordRequired",
        encrypted: true,
      });
      expect(
        await machineBEngine.inspectBackup({ archivePath, password: "wrong-password-2026" }),
      ).toMatchObject({
        status: "invalidPassword",
        encrypted: true,
        errorCode: BACKUP_INVALID_PASSWORD,
      });
      const unlocked = await machineBEngine.inspectBackup({
        archivePath,
        password: BACKUP_PASSWORD,
      });
      expect(unlocked).toMatchObject({
        status: "ready",
        encrypted: true,
        manifest: {
          includesApiKeys: true,
          symlinkSources: expectedSymlinkSources,
        },
      });

      // Dry Run must verify expected additions and symlink warnings without mutating Machine B.
      const beforePreview = await collectTreeHashes(dstRoot);
      const preview = await machineBEngine.previewBackupRestore({
        archivePath,
        password: BACKUP_PASSWORD,
        selection: FULL_SELECTION,
        strategy: "merge",
      });
      expect(await collectTreeHashes(dstRoot)).toEqual(beforePreview);
      expect(preview.modules.find((row) => row.moduleId === "sessions")?.willAdd).toBeGreaterThan(
        0,
      );
      expect(preview.modules.find((row) => row.moduleId === "settings")?.willAdd).toBe(8);
      expect(preview.modules.find((row) => row.moduleId === "providers")).toMatchObject({
        // 2 provider rules (custom-openai, custom-anthropic) + 1 model rule (gpt-synth)
        willAdd: 3,
        includesApiKeys: true,
        apiKeyAddCount: 5,
      });
      expect(preview.modules.find((row) => row.moduleId === "agentAssets")?.willAdd).toBe(
        // 8 asset files + 4 cli/config.json entries (docs mcp, hooks.enabled, PreToolUse, demo-plugin)
        expectedAgentPaths.length + 4,
      );
      expect(preview.modules.find((row) => row.moduleId === "memories")?.willAdd).toBe(
        expectedMemoryPaths.length,
      );
      for (const link of expectedSymlinkSources) {
        expect(preview.warnings.join("\n")).toContain(link.archivePath);
        expect(preview.warnings.join("\n")).toContain(link.targetPath);
      }

      // Apply restore onto blank Machine B and confirm pre-import snapshot creation.
      const applied = await machineBEngine.applyBackupRestore({
        archivePath,
        password: BACKUP_PASSWORD,
        selection: FULL_SELECTION,
        strategy: "merge",
      });
      expect(applied.restartRecommended).toBe(true);
      expect(applied.snapshotDir).toContain("pre-import-");
      expect(
        JSON.parse(await readFile(join(applied.snapshotDir, "snapshot-meta.json"), "utf-8")),
      ).toMatchObject({ includesApiKeys: true });
      for (const link of expectedSymlinkSources) {
        expect(applied.warnings.join("\n")).toContain(link.archivePath);
        expect(applied.warnings.join("\n")).toContain(link.targetPath);
      }

      // Deep compare 1: SQLite databases (tables, project roots, migration ledgers, exclusions).
      expect(readTableRows(dstPaths.tasksIndexDbPath, "hosts", "host_id")).toEqual(
        sourceSnapshot.hosts,
      );
      expect(readTableRows(dstPaths.tasksIndexDbPath, "projects", "project_id")).toEqual(
        sourceSnapshot.projects,
      );
      expect(
        readTableRows(dstPaths.tasksIndexDbPath, "project_roots", "project_id, position"),
      ).toEqual(sourceSnapshot.projectRoots);
      expect(readTableRows(dstPaths.tasksIndexDbPath, "task_groups", "group_id")).toEqual(
        sourceSnapshot.taskGroups,
      );
      expect(readTableRows(dstPaths.tasksIndexDbPath, "tasks", "task_id")).toEqual(
        sourceSnapshot.tasks,
      );
      expect(
        readTableRows(dstPaths.tasksIndexDbPath, "task_group_members", "group_id, task_id"),
      ).toEqual(sourceSnapshot.taskGroupMembers);
      expect(readTableRows(dstPaths.tasksIndexDbPath, "tasks_schema_migration", "id")).toEqual(
        sourceSnapshot.tasksMigrations,
      );
      expect(
        readTableRows(dstPaths.tasksIndexDbPath, "off_peak_tasks", "off_peak_task_id"),
      ).toEqual([]);
      expect(readTableRows(dstPaths.cliDbPath, "session", "id")).toEqual(sourceSnapshot.sessions);
      expect(readTableRows(dstPaths.cliDbPath, "message", "id")).toEqual(sourceSnapshot.messages);
      expect(readTableRows(dstPaths.cliDbPath, "part", "id")).toEqual(sourceSnapshot.parts);
      expect(readTableRows(dstPaths.cliDbPath, "todo", "session_id, position")).toEqual(
        sourceSnapshot.todos,
      );
      expect(readTableRows(dstPaths.cliDbPath, "schema_migration", "id")).toEqual(
        sourceSnapshot.cliMigrations,
      );

      // Deep compare 2: whitelisted settings match; forbidden fields stripped.
      const restoredSettings = JSON.parse(await readFile(dstPaths.settingsFilePath, "utf-8"));
      expect(restoredSettings).toMatchObject({
        locale: "en-US",
        uiLocale: "en-US",
        localePreference: "en-US",
        uiLocalePreference: "en-US",
        scrollSentMessageToTopEnabled: false,
        memoryEnabled: true,
        messageStreamShowReasoning: false,
        taskAutoArchiveEnabled: true,
        taskAutoArchiveOlderThanDays: 14,
        desktopZoomLevel: 2,
      });
      expect(restoredSettings.dataBaseDir).toBeUndefined();
      expect(restoredSettings.activeAccountId).toBeUndefined();
      expect(restoredSettings.telemetryEnabled).toBeUndefined();
      expect(restoredSettings["zcode-site-enabled"]).toBeUndefined();

      // Deep compare 3: sanitized provider config matches (account entry removed, inline keys kept).
      const restoredProvider = JSON.parse(
        await readFile(dstPaths.providerConfigFilePath, "utf-8"),
      ) as {
        config: {
          providerOrder: string[];
          providerConfigRules: { providerRules: Array<Record<string, unknown>> };
          modelConfigRules: { providerModelRules: Array<{ providerId: string }> };
        };
      };
      expect(restoredProvider.config.providerOrder).toEqual(["custom-openai", "custom-anthropic"]);
      expect(
        restoredProvider.config.providerConfigRules.providerRules.map((rule) => rule.providerId),
      ).toEqual(["custom-openai", "custom-anthropic"]);
      const openAiRule = restoredProvider.config.providerConfigRules.providerRules[0]!;
      expect(
        ((openAiRule.config as Record<string, unknown>).access as Record<string, unknown>).apiKey,
      ).toBe("sk-synth-inline-openai-001");
      expect(
        restoredProvider.config.modelConfigRules.providerModelRules.map((item) => item.providerId),
      ).toEqual(["custom-openai"]);

      // Deep compare 4: credentials decrypted by Machine B's independent cipher match 100%.
      const dstCredRawText = await readFile(dstPaths.credentialsFilePath, "utf-8");
      const dstCredRecord = JSON.parse(dstCredRawText) as Record<string, string>;
      for (const [key, expectedPlain] of Object.entries(sourceSnapshot.apiKeys)) {
        expect(dstCredRecord[key]).toMatch(/^enc:v2:os:/);
        expect(dstCredRawText).not.toContain(expectedPlain);
        expect(await machineBCredService.load(key)).toBe(expectedPlain);
      }
      expect(await machineBCredService.load("oauth:bigmodel:access_token")).toBeNull();
      expect(await machineBCredService.load("zcodejwttoken")).toBeNull();
      expect(await machineBCredService.load("bot:telegram:token")).toBeNull();

      // Deep compare 5: agent assets and workspace memories hashes match 100% with zero symlinks on target.
      const dstTree = await collectTreeHashes(dstRoot);
      expect(dstTree.symlinks).toEqual([]);
      for (const [rel, expectedHash] of Object.entries(sourceSnapshot.assetHashes)) {
        expect(dstTree.files[rel]).toBe(expectedHash);
      }
      expect(dstTree.files["cli/plugins/demo-plugin/data/runtime.json"]).toBeUndefined();
      expect(dstTree.files["cli/plugins/demo-plugin/cache/tmp.bin"]).toBeUndefined();
      expect(dstTree.files["skills/dangling.md"]).toBeUndefined();
      expect(dstTree.files["skills/dangling-skill"]).toBeUndefined();

      const restoredCliConfig = JSON.parse(await readFile(dstPaths.cliConfigFilePath, "utf-8"));
      expect(restoredCliConfig).toEqual({
        mcp: { servers: { docs: { command: "node", args: ["docs.js"] } } },
        hooks: { enabled: true, events: { PreToolUse: [{ matcher: "Bash", hooks: [] }] } },
        plugins: { enabledPlugins: { "demo-plugin@local": true } },
      });

      // Machine A source tree stays completely unchanged, and repeating apply is idempotent.
      expect(await collectTreeHashes(srcRoot)).toEqual(sourceTreeBeforeExport);
      const repeat = await machineBEngine.applyBackupRestore({
        archivePath,
        password: BACKUP_PASSWORD,
        selection: FULL_SELECTION,
        strategy: "merge",
      });
      expect(repeat.restartRecommended).toBe(false);
      expect(repeat.modules.every((row) => row.willAdd === 0 && row.willOverwrite === 0)).toBe(
        true,
      );
    } finally {
      if (prevCredFileEnv.HARNEX_CREDENTIALS_FILE === undefined) {
        delete process.env.HARNEX_CREDENTIALS_FILE;
      } else {
        process.env.HARNEX_CREDENTIALS_FILE = prevCredFileEnv.HARNEX_CREDENTIALS_FILE;
      }
      if (prevCredFileEnv.ZCODE_CREDENTIALS_FILE === undefined) {
        delete process.env.ZCODE_CREDENTIALS_FILE;
      } else {
        process.env.ZCODE_CREDENTIALS_FILE = prevCredFileEnv.ZCODE_CREDENTIALS_FILE;
      }
    }
  });
});
