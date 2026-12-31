import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  BACKUP_INVALID_ARCHIVE,
  BACKUP_INVALID_PASSWORD,
  BACKUP_PASSWORD_REQUIRED,
  DATA_PORTABILITY_UNSAFE_PATH,
  type DataPortabilityModuleSelection,
} from "@zcode/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BACKUP_ENVELOPE_MAGIC,
  createBackupRestoreEngine,
  createDataPathsFromRoot,
  inspectZipEntries,
  isEncryptedArchiveEnvelope,
  packEntriesToZipFile,
  readZipEntryBuffer,
} from "../src/data-portability/node.js";

const extractSpyState = vi.hoisted(() => ({
  calls: [] as string[][],
  totalCalls: 0,
}));

vi.mock("../src/data-portability/zipArchive.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/data-portability/zipArchive.js")>();
  const collectFiles = async (rootDir: string, currentDir = rootDir): Promise<string[]> => {
    const { lstat: lstatFn, readdir: readdirFn } = await import("node:fs/promises");
    const { join: joinFn, relative: relFn } = await import("node:path");
    const out: string[] = [];
    for (const entry of (await readdirFn(currentDir)).sort()) {
      const fullPath = joinFn(currentDir, entry);
      const info = await lstatFn(fullPath);
      if (info.isDirectory()) {
        out.push(...(await collectFiles(rootDir, fullPath)));
      } else {
        out.push(relFn(rootDir, fullPath).replaceAll("\\", "/"));
      }
    }
    return out;
  };
  return {
    ...actual,
    extractZipEntriesSafe: vi.fn(
      async (
        zipSource: Parameters<typeof actual.extractZipEntriesSafe>[0],
        targetDir: Parameters<typeof actual.extractZipEntriesSafe>[1],
        limits?: Parameters<typeof actual.extractZipEntriesSafe>[2],
      ) => {
        extractSpyState.totalCalls += 1;
        const result = await actual.extractZipEntriesSafe(zipSource, targetDir, limits);
        extractSpyState.calls.push(await collectFiles(targetDir));
        return result;
      },
    ),
  };
});

const tempDirs: string[] = [];

async function makeTempDir(prefix = "harnex-backup-restore-test-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await chmod(dir, 0o700).catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
  }
});

const ALL_MODULES_NO_KEYS: DataPortabilityModuleSelection = {
  sessions: true,
  settings: true,
  providers: true,
  includeApiKeys: false,
  agentAssets: true,
  memories: true,
};

const ALL_MODULES_WITH_KEYS: DataPortabilityModuleSelection = {
  ...ALL_MODULES_NO_KEYS,
  includeApiKeys: true,
};

function createFakeCredentialService(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  const load = vi.fn(async (key: string) => store.get(key) ?? null);
  const save = vi.fn(async (key: string, value: string) => {
    store.set(key, value);
  });
  return { store, load, save };
}

function createTasksIndexDb(dbPath: string): DatabaseSync {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE hosts (
      host_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL
    );
    CREATE TABLE projects (
      project_id TEXT PRIMARY KEY,
      host_id TEXT NOT NULL REFERENCES hosts(host_id),
      name TEXT NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE tasks (
      workspace_key TEXT NOT NULL,
      task_id TEXT NOT NULL,
      title TEXT NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (workspace_key, task_id)
    );
    CREATE TABLE off_peak_tasks (
      off_peak_task_id TEXT PRIMARY KEY,
      title TEXT NOT NULL
    );
    CREATE TABLE tasks_schema_migration (
      id TEXT PRIMARY KEY,
      checksum TEXT NOT NULL
    );
  `);
  return db;
}

function createCliDb(dbPath: string): DatabaseSync {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE session (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL
    );
    CREATE TABLE message (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
      data TEXT NOT NULL
    );
    CREATE TABLE schema_migration (
      id TEXT PRIMARY KEY,
      checksum TEXT NOT NULL
    );
  `);
  return db;
}

async function seedSourceWorkspace(dataRoot: string): Promise<void> {
  const paths = createDataPathsFromRoot(dataRoot);
  await mkdir(join(dataRoot, "v2"), { recursive: true });
  await mkdir(join(dataRoot, "cli", "db"), { recursive: true });
  await mkdir(join(dataRoot, "skills", "demo-skill"), { recursive: true });
  await mkdir(join(dataRoot, "commands"), { recursive: true });
  await mkdir(join(dataRoot, "agents"), { recursive: true });
  await mkdir(join(dataRoot, "cli", "plugins", "my-plugin", "data"), { recursive: true });
  await mkdir(join(dataRoot, "cli", "plugins", "my-plugin", "cache"), { recursive: true });
  await mkdir(join(dataRoot, "cli", "memories", "projects", "repo-alpha", "memory"), {
    recursive: true,
  });

  const tasksDb = createTasksIndexDb(paths.tasksIndexDbPath);
  tasksDb.exec("PRAGMA journal_mode = WAL;");
  tasksDb.prepare("INSERT INTO hosts (host_id, kind) VALUES (?, ?)").run("h-local", "local");
  tasksDb
    .prepare("INSERT INTO projects (project_id, host_id, name, deleted) VALUES (?, ?, ?, 0)")
    .run("p-src", "h-local", "Alpha");
  tasksDb
    .prepare("INSERT INTO projects (project_id, host_id, name, deleted) VALUES (?, ?, ?, 1)")
    .run("p-deleted", "h-local", "DeletedProject");
  tasksDb
    .prepare("INSERT INTO tasks (workspace_key, task_id, title, deleted) VALUES (?, ?, ?, 0)")
    .run("/ws/alpha", "t-shared", "Source Shared Title");
  tasksDb
    .prepare("INSERT INTO tasks (workspace_key, task_id, title, deleted) VALUES (?, ?, ?, 0)")
    .run("/ws/alpha", "t-src-only", "Source Only Task");
  tasksDb
    .prepare("INSERT INTO off_peak_tasks (off_peak_task_id, title) VALUES (?, ?)")
    .run("op-1", "Must Be Excluded");
  tasksDb
    .prepare("INSERT INTO tasks_schema_migration (id, checksum) VALUES (?, ?)")
    .run("0001", "chk-src");
  tasksDb.close();

  const cliDb = createCliDb(paths.cliDbPath);
  cliDb.exec("PRAGMA journal_mode = WAL;");
  cliDb
    .prepare("INSERT INTO session (id, project_id, title) VALUES (?, ?, ?)")
    .run("s-shared", "p-src", "Source CLI Shared");
  cliDb
    .prepare("INSERT INTO session (id, project_id, title) VALUES (?, ?, ?)")
    .run("s-src-only", "p-src", "Source CLI New");
  cliDb
    .prepare("INSERT INTO message (id, session_id, data) VALUES (?, ?, ?)")
    .run("m-1", "s-src-only", "{}");
  cliDb.prepare("INSERT INTO schema_migration (id, checksum) VALUES (?, ?)").run("0001", "cli-chk");
  cliDb.close();

  await writeFile(
    paths.settingsFilePath,
    JSON.stringify({
      locale: "en-US",
      scrollSentMessageToTopEnabled: false,
      memoryEnabled: true,
      dataBaseDir: "/old/source/machine",
      activeAccountId: "acct-should-drop",
      telemetryEnabled: true,
      "zcode-site-flag": true,
    }),
    "utf-8",
  );

  await writeFile(
    paths.providerConfigFilePath,
    JSON.stringify({
      schemaVersion: 1,
      config: {
        providerOrder: ["account:bigmodel", "custom-openai", "custom-new"],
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
              providerName: "Source OpenAI",
              config: {
                access: { type: "api-key", apiKey: "sk-synth-inline-src" },
                api: { type: "openai-chat-completions", baseUrl: "https://example.invalid/v1" },
              },
            },
            {
              providerId: "custom-new",
              providerName: "Source New",
              config: {
                access: { type: "api-key", apiKey: "sk-synth-inline-new" },
                api: { type: "anthropic-messages", baseUrl: "https://example.invalid" },
              },
            },
          ],
        },
        modelConfigRules: {
          providerModelRules: [{ providerId: "custom-new", modelId: "model-new", config: {} }],
          manualProviderModelRules: [],
        },
      },
    }),
    "utf-8",
  );

  await writeFile(
    paths.credentialsFilePath,
    JSON.stringify({
      "provider:openai:api-key": "enc:v1:synth-openai",
      "provider-api-key:anthropic": "enc:v1:synth-anthropic",
      "oauth:bigmodel:access_token": "enc:v1:drop-oauth",
      zcodejwttoken: "enc:v1:drop-jwt",
    }),
    "utf-8",
  );

  await writeFile(join(dataRoot, "AGENTS.md"), "source-agents", "utf-8");
  await writeFile(join(dataRoot, "skills", "demo-skill", "SKILL.md"), "skill-body", "utf-8");
  await writeFile(join(dataRoot, "commands", "hello.md"), "cmd-body", "utf-8");
  await writeFile(join(dataRoot, "agents", "helper.md"), "agent-body", "utf-8");
  await writeFile(join(dataRoot, "cli", "plugins", "my-plugin", "plugin.json"), "{}", "utf-8");
  await writeFile(
    join(dataRoot, "cli", "plugins", "my-plugin", "data", "runtime.json"),
    "skip",
    "utf-8",
  );
  await writeFile(
    join(dataRoot, "cli", "plugins", "my-plugin", "cache", "tmp.bin"),
    "skip",
    "utf-8",
  );
  await writeFile(
    paths.cliConfigFilePath,
    JSON.stringify({
      mcp: { servers: { shared: { command: "src-mcp" }, added: { command: "new-mcp" } } },
      hooks: { enabled: true, events: { PreToolUse: [{ hooks: [] }] } },
      plugins: {
        enabledPlugins: {
          "my-plugin@inline": true,
          "zcode-site@zcode-plugins-official": true,
          "image-search-plugin@zcode-plugins-official": true,
        },
      },
      unrelatedSource: true,
    }),
    "utf-8",
  );
  await writeFile(
    join(dataRoot, "cli", "memories", "projects", "repo-alpha", "MEMORY.md"),
    "source-memory-index",
    "utf-8",
  );
  await writeFile(
    join(dataRoot, "cli", "memories", "projects", "repo-alpha", "memory", "note.md"),
    "source-memory-note",
    "utf-8",
  );
}

async function seedTargetWorkspace(dataRoot: string): Promise<void> {
  const paths = createDataPathsFromRoot(dataRoot);
  await mkdir(join(dataRoot, "v2"), { recursive: true });
  await mkdir(join(dataRoot, "cli", "db"), { recursive: true });
  await mkdir(join(dataRoot, "cli", "memories", "projects", "repo-alpha"), { recursive: true });

  const tasksDb = createTasksIndexDb(paths.tasksIndexDbPath);
  tasksDb.prepare("INSERT INTO hosts (host_id, kind) VALUES (?, ?)").run("h-local", "local");
  tasksDb
    .prepare("INSERT INTO projects (project_id, host_id, name, deleted) VALUES (?, ?, ?, 0)")
    .run("p-tgt", "h-local", "TargetProject");
  tasksDb
    .prepare("INSERT INTO tasks (workspace_key, task_id, title, deleted) VALUES (?, ?, ?, 0)")
    .run("/ws/alpha", "t-shared", "Target Shared Title");
  tasksDb
    .prepare("INSERT INTO tasks (workspace_key, task_id, title, deleted) VALUES (?, ?, ?, 0)")
    .run("/ws/local", "t-local-only", "Target Local Only");
  tasksDb.close();

  const cliDb = createCliDb(paths.cliDbPath);
  cliDb
    .prepare("INSERT INTO session (id, project_id, title) VALUES (?, ?, ?)")
    .run("s-shared", "p-tgt", "Target CLI Shared");
  cliDb.close();

  await writeFile(
    paths.settingsFilePath,
    JSON.stringify({
      locale: "zh-CN",
      dataBaseDir: "/new/target/machine",
      keepAwakeWhileRunning: true,
    }),
    "utf-8",
  );

  await writeFile(
    paths.providerConfigFilePath,
    JSON.stringify({
      schemaVersion: 1,
      config: {
        providerOrder: ["custom-openai"],
        providerConfigRules: {
          providerRules: [
            {
              providerId: "custom-openai",
              providerName: "Target OpenAI",
              config: {
                access: { type: "api-key", apiKey: "sk-synth-inline-tgt" },
                api: { type: "openai-chat-completions", baseUrl: "https://target.invalid/v1" },
              },
            },
          ],
        },
        modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
      },
    }),
    "utf-8",
  );

  await writeFile(
    paths.credentialsFilePath,
    JSON.stringify({
      "provider:openai:api-key": "enc:v1:target-openai",
    }),
    "utf-8",
  );

  await writeFile(join(dataRoot, "AGENTS.md"), "target-agents", "utf-8");
  await writeFile(
    paths.cliConfigFilePath,
    JSON.stringify({
      mcp: { servers: { shared: { command: "tgt-mcp" } } },
      unrelatedTarget: "keep-me",
    }),
    "utf-8",
  );
  await writeFile(
    join(dataRoot, "cli", "memories", "projects", "repo-alpha", "MEMORY.md"),
    "target-memory-index",
    "utf-8",
  );
}

async function snapshotDirectoryTree(rootDir: string): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const walk = async (currentDir: string): Promise<void> => {
    const entries = (await readdir(currentDir)).sort();
    for (const entry of entries) {
      const fullPath = join(currentDir, entry);
      const info = await lstat(fullPath);
      const rel = relative(rootDir, fullPath).replaceAll("\\", "/");
      if (info.isDirectory()) {
        result.set(`${rel}/`, "<dir>");
        await walk(fullPath);
      } else {
        const bytes = await readFile(fullPath);
        result.set(rel, bytes.toString("base64"));
      }
    }
  };
  await walk(rootDir);
  return result;
}

describe("backupRestoreEngine", () => {
  it("summarizes local modules accurately without decrypting credentials", async () => {
    const root = await makeTempDir();
    const srcRoot = join(root, "src");
    await seedSourceWorkspace(srcRoot);
    const creds = createFakeCredentialService();
    const engine = createBackupRestoreEngine({
      getPaths: () => createDataPathsFromRoot(srcRoot),
      credentialService: creds,
      appVersion: "0.0.1",
      now: () => Date.UTC(2026, 11, 29, 10, 0, 0),
    });

    const summary = await engine.getLocalSummary();
    expect(summary).toEqual({
      projectCount: 1,
      sessionCount: 2,
      hasSettings: true,
      settingsFieldCount: 3,
      providerCount: 2,
      apiKeyCount: 4,
      agentAssetCount: 9,
      memoryWorkspaceCount: 1,
    });
    expect(creds.load).not.toHaveBeenCalled();
  });

  it("exports plain zip without credentials or inline api keys and performs zero-write dry run + merge restore", async () => {
    const root = await makeTempDir();
    const srcRoot = join(root, "src");
    const dstRoot = join(root, "dst");
    const archivePath = join(root, "backup-plain.zip");
    await seedSourceWorkspace(srcRoot);
    await seedTargetWorkspace(dstRoot);

    const srcCreds = createFakeCredentialService({
      "provider:openai:api-key": "sk-synth-openai-secret",
      "provider-api-key:anthropic": "sk-synth-anthropic-secret",
      "oauth:bigmodel:access_token": "oauth-must-not-export",
    });
    const srcEngine = createBackupRestoreEngine({
      getPaths: () => createDataPathsFromRoot(srcRoot),
      credentialService: srcCreds,
      appVersion: "0.0.1",
      now: () => Date.UTC(2026, 11, 29, 10, 0, 0),
    });

    const exported = await srcEngine.exportBackup({
      outputPath: archivePath,
      selection: ALL_MODULES_NO_KEYS,
    });
    expect(exported.encrypted).toBe(false);
    expect(exported.manifest.includesApiKeys).toBe(false);
    expect(exported.manifest.summary.apiKeyCount).toBe(0);
    expect(srcCreds.load).not.toHaveBeenCalled();

    const rawBytes = await readFile(archivePath);
    expect(isEncryptedArchiveEnvelope(rawBytes)).toBe(false);
    const zipEntries = await inspectZipEntries(archivePath);
    const entryPaths = zipEntries.map((entry) => entry.path);
    expect(entryPaths).not.toContain("credentials/portable-api-keys.json");
    expect(entryPaths.some((p) => p.includes("/data/") || p.includes("/cache/"))).toBe(false);

    const providerEntry = await readZipEntryBuffer(archivePath, "v2/provider_config.json");
    const providerText = providerEntry!.toString("utf-8");
    expect(providerText).not.toContain("sk-synth-inline-src");
    expect(providerText).not.toContain("sk-synth-inline-new");
    expect(providerText).not.toContain("account:bigmodel");

    const settingsEntry = await readZipEntryBuffer(archivePath, "v2/setting.json");
    const settingsText = settingsEntry!.toString("utf-8");
    expect(settingsText).not.toContain("dataBaseDir");
    expect(settingsText).not.toContain("activeAccountId");
    expect(settingsText).not.toContain("telemetryEnabled");

    const dstCreds = createFakeCredentialService({
      "provider:openai:api-key": "sk-synth-target-keep",
    });
    const dstEngine = createBackupRestoreEngine({
      getPaths: () => createDataPathsFromRoot(dstRoot),
      credentialService: dstCreds,
      appVersion: "0.0.1",
      now: () => Date.UTC(2026, 11, 29, 12, 0, 0),
    });

    const inspectResult = await dstEngine.inspectBackup({ archivePath });
    expect(inspectResult).toMatchObject({ status: "ready", encrypted: false });

    // Dry run must leave target directory completely untouched.
    const beforeDryRun = await snapshotDirectoryTree(dstRoot);
    const report = await dstEngine.previewBackupRestore({
      archivePath,
      selection: ALL_MODULES_WITH_KEYS,
      strategy: "merge",
    });
    const afterDryRun = await snapshotDirectoryTree(dstRoot);
    expect(afterDryRun).toEqual(beforeDryRun);
    expect(report.modules.find((row) => row.moduleId === "providers")?.includesApiKeys).toBe(false);
    expect(report.modules.find((row) => row.moduleId === "sessions")?.willAdd).toBeGreaterThan(0);

    const applied = await dstEngine.applyBackupRestore({
      archivePath,
      selection: ALL_MODULES_NO_KEYS,
      strategy: "merge",
    });
    expect(applied.snapshotDir).toContain("pre-import-");
    expect(applied.restartRecommended).toBe(true);
    expect(dstCreds.save).not.toHaveBeenCalled();

    const targetPaths = createDataPathsFromRoot(dstRoot);
    const mergedSettings = JSON.parse(await readFile(targetPaths.settingsFilePath, "utf-8"));
    expect(mergedSettings.locale).toBe("zh-CN");
    expect(mergedSettings.dataBaseDir).toBe("/new/target/machine");
    expect(mergedSettings.memoryEnabled).toBe(true);
    expect(mergedSettings.scrollSentMessageToTopEnabled).toBe(false);

    const snapSettings = JSON.parse(
      await readFile(join(applied.snapshotDir, "v2", "setting.json"), "utf-8"),
    );
    expect(snapSettings.memoryEnabled).toBeUndefined();
    expect(await readFile(join(dstRoot, "AGENTS.md"), "utf-8")).toBe("target-agents");
    expect(
      await readFile(
        join(dstRoot, "cli", "memories", "projects", "repo-alpha", "MEMORY.md"),
        "utf-8",
      ),
    ).toBe("target-memory-index");
    expect(
      await readFile(
        join(dstRoot, "cli", "memories", "projects", "repo-alpha", "memory", "note.md"),
        "utf-8",
      ),
    ).toBe("source-memory-note");

    // Repeating restore must be idempotent.
    const repeat = await dstEngine.applyBackupRestore({
      archivePath,
      selection: ALL_MODULES_NO_KEYS,
      strategy: "merge",
    });
    expect(repeat.restartRecommended).toBe(false);
    expect(repeat.modules.every((row) => row.willAdd === 0 && row.willOverwrite === 0)).toBe(true);
  });

  it("enforces password length only when encrypt is enabled without writing files", async () => {
    const root = await makeTempDir();
    const srcRoot = join(root, "src");
    const outPath = join(root, "existing.harnex-backup");
    await seedSourceWorkspace(srcRoot);
    await writeFile(outPath, "keep-existing", "utf-8");

    const creds = createFakeCredentialService({ "provider:openai:api-key": "sk-synth-1" });
    const engine = createBackupRestoreEngine({
      getPaths: () => createDataPathsFromRoot(srcRoot),
      credentialService: creds,
      appVersion: "0.0.1",
    });

    for (const password of [undefined, "", "       ", "short7"]) {
      await expect(
        engine.exportBackup({
          outputPath: outPath,
          selection: ALL_MODULES_NO_KEYS,
          encrypt: true,
          password,
        }),
      ).rejects.toMatchObject({ code: BACKUP_PASSWORD_REQUIRED });
    }
    expect(creds.load).not.toHaveBeenCalled();
    expect(await readFile(outPath, "utf-8")).toBe("keep-existing");
  });

  it("exports and restores AES-256-GCM encrypted backup with inline keys and portable credentials", async () => {
    const root = await makeTempDir();
    const srcRoot = join(root, "src");
    const dstRoot = join(root, "dst");
    const archivePath = join(root, "secret.harnex-backup");
    await seedSourceWorkspace(srcRoot);
    await seedTargetWorkspace(dstRoot);

    const srcCreds = createFakeCredentialService({
      "provider:openai:api-key": "sk-synth-openai-src",
      "provider-api-key:anthropic": "sk-synth-anthropic-src",
      "oauth:bigmodel:access_token": "oauth-must-not-export",
    });
    const srcEngine = createBackupRestoreEngine({
      getPaths: () => createDataPathsFromRoot(srcRoot),
      credentialService: srcCreds,
      appVersion: "0.0.1",
      now: () => Date.UTC(2026, 11, 29, 10, 30, 0),
    });

    const exported = await srcEngine.exportBackup({
      outputPath: archivePath,
      selection: ALL_MODULES_WITH_KEYS,
      encrypt: true,
      password: "strong-password-123",
    });
    expect(exported.encrypted).toBe(true);
    expect(exported.manifest.includesApiKeys).toBe(true);
    expect(exported.manifest.summary.apiKeyCount).toBe(4);
    expect(srcCreds.load).toHaveBeenCalledWith("provider:openai:api-key");
    expect(srcCreds.load).toHaveBeenCalledWith("provider-api-key:anthropic");
    expect(srcCreds.load).not.toHaveBeenCalledWith("oauth:bigmodel:access_token");
    expect(srcCreds.load).not.toHaveBeenCalledWith("zcodejwttoken");

    const rawBytes = await readFile(archivePath);
    expect(isEncryptedArchiveEnvelope(rawBytes)).toBe(true);
    expect(rawBytes.includes(Buffer.from("sk-synth-openai-src"))).toBe(false);
    expect(rawBytes.includes(Buffer.from("sk-synth-inline-src"))).toBe(false);
    if (process.platform !== "win32") {
      const info = await lstat(archivePath);
      expect(info.mode & 0o777).toBe(0o600);
    }

    const dstCreds = createFakeCredentialService({
      "provider:openai:api-key": "sk-synth-openai-tgt",
    });
    const dstEngine = createBackupRestoreEngine({
      getPaths: () => createDataPathsFromRoot(dstRoot),
      credentialService: dstCreds,
      appVersion: "0.0.1",
      now: () => Date.UTC(2026, 11, 29, 11, 0, 0),
    });

    expect(await dstEngine.inspectBackup({ archivePath })).toEqual({
      status: "passwordRequired",
      encrypted: true,
    });
    expect(
      await dstEngine.inspectBackup({ archivePath, password: "wrong-password-123" }),
    ).toMatchObject({
      status: "invalidPassword",
      encrypted: true,
      errorCode: BACKUP_INVALID_PASSWORD,
    });
    expect(await dstEngine.inspectBackup({ archivePath, password: "short" })).toMatchObject({
      status: "invalidPassword",
      encrypted: true,
      errorCode: BACKUP_INVALID_PASSWORD,
    });

    // Truncated envelope -> invalidArchive.
    const truncatedPath = join(root, "truncated.harnex-backup");
    await writeFile(truncatedPath, BACKUP_ENVELOPE_MAGIC, "utf-8");
    expect(
      await dstEngine.inspectBackup({
        archivePath: truncatedPath,
        password: "strong-password-123",
      }),
    ).toMatchObject({
      status: "invalidArchive",
      encrypted: true,
      errorCode: BACKUP_INVALID_ARCHIVE,
    });

    // Corrupted ciphertext byte -> authentication tag mismatch (invalidPassword).
    const corruptedPath = join(root, "corrupted.harnex-backup");
    const flipped = Buffer.from(rawBytes);
    flipped[flipped.byteLength - 1] ^= 0xff;
    await writeFile(corruptedPath, flipped);
    expect(
      await dstEngine.inspectBackup({
        archivePath: corruptedPath,
        password: "strong-password-123",
      }),
    ).toMatchObject({
      status: "invalidPassword",
      encrypted: true,
      errorCode: BACKUP_INVALID_PASSWORD,
    });

    const ready = await dstEngine.inspectBackup({
      archivePath,
      password: "strong-password-123",
    });
    expect(ready).toMatchObject({
      status: "ready",
      encrypted: true,
      manifest: { includesApiKeys: true, encrypted: true },
    });

    // Dry run must not call credentialService.load or mutate target files.
    const beforePreview = await snapshotDirectoryTree(dstRoot);
    const preview = await dstEngine.previewBackupRestore({
      archivePath,
      password: "strong-password-123",
      selection: ALL_MODULES_WITH_KEYS,
      strategy: "overwrite",
    });
    expect(await snapshotDirectoryTree(dstRoot)).toEqual(beforePreview);
    expect(dstCreds.load).not.toHaveBeenCalled();
    expect(dstCreds.save).not.toHaveBeenCalled();
    expect(preview.modules.find((row) => row.moduleId === "providers")).toMatchObject({
      includesApiKeys: true,
      apiKeyAddCount: 2,
      apiKeyOverwriteCount: 2,
    });

    // Overwrite mode updates configs, inline API keys, and credentials while keeping sessions incremental and dataBaseDir untouched.
    const applied = await dstEngine.applyBackupRestore({
      archivePath,
      password: "strong-password-123",
      selection: ALL_MODULES_WITH_KEYS,
      strategy: "overwrite",
    });
    expect(applied.restartRecommended).toBe(true);
    expect(applied.snapshotDir).toContain("pre-import-");

    const dstPaths = createDataPathsFromRoot(dstRoot);
    const nextSettings = JSON.parse(await readFile(dstPaths.settingsFilePath, "utf-8"));
    expect(nextSettings.locale).toBe("en-US");
    expect(nextSettings.uiLocale).toBe("en-US");
    expect(nextSettings.dataBaseDir).toBe("/new/target/machine");

    const nextProvider = JSON.parse(await readFile(dstPaths.providerConfigFilePath, "utf-8"));
    const rules = nextProvider.config.providerConfigRules.providerRules as Array<
      Record<string, unknown>
    >;
    const openaiRule = rules.find((rule) => rule.providerId === "custom-openai")!;
    expect(
      ((openaiRule.config as Record<string, unknown>).access as Record<string, unknown>).apiKey,
    ).toBe("sk-synth-inline-src");

    expect(dstCreds.store.get("provider:openai:api-key")).toBe("sk-synth-openai-src");
    expect(dstCreds.store.get("provider-api-key:anthropic")).toBe("sk-synth-anthropic-src");
    expect(dstCreds.store.has("oauth:bigmodel:access_token")).toBe(false);

    // Sessions must remain incremental even under overwrite strategy.
    const tasksDb = new DatabaseSync(dstPaths.tasksIndexDbPath, { readOnly: true });
    expect(tasksDb.prepare("SELECT task_id, title FROM tasks ORDER BY task_id").all()).toEqual([
      { task_id: "t-local-only", title: "Target Local Only" },
      { task_id: "t-shared", title: "Target Shared Title" },
      { task_id: "t-src-only", title: "Source Only Task" },
    ]);
    tasksDb.close();

    expect(await readFile(join(dstRoot, "AGENTS.md"), "utf-8")).toBe("source-agents");
    expect(
      await readFile(
        join(dstRoot, "cli", "memories", "projects", "repo-alpha", "MEMORY.md"),
        "utf-8",
      ),
    ).toBe("source-memory-index");
  });

  it("supports all four export/restore quadrants of includeApiKeys and encrypt", async () => {
    const root = await makeTempDir();
    const srcRoot = join(root, "quad-src");
    await seedSourceWorkspace(srcRoot);
    const srcCreds = createFakeCredentialService({
      "provider:openai:api-key": "sk-synth-quad-openai",
      "provider-api-key:anthropic": "sk-synth-quad-anthropic",
    });
    const srcEngine = createBackupRestoreEngine({
      getPaths: () => createDataPathsFromRoot(srcRoot),
      credentialService: srcCreds,
      appVersion: "0.0.1",
      now: () => Date.UTC(2026, 11, 31, 9, 0, 0),
    });

    const cases: Array<{
      name: string;
      includeApiKeys: boolean;
      encrypt: boolean;
      ext: string;
    }> = [
      { name: "no-keys-plain", includeApiKeys: false, encrypt: false, ext: "zip" },
      { name: "with-keys-plain", includeApiKeys: true, encrypt: false, ext: "zip" },
      { name: "no-keys-encrypted", includeApiKeys: false, encrypt: true, ext: "harnex-backup" },
      { name: "with-keys-encrypted", includeApiKeys: true, encrypt: true, ext: "harnex-backup" },
    ];

    for (const tc of cases) {
      const archivePath = join(root, `${tc.name}.${tc.ext}`);
      const dstRoot = join(root, `quad-dst-${tc.name}`);
      await seedTargetWorkspace(dstRoot);
      const password = tc.encrypt ? "quad-strong-pass-8" : undefined;

      const exported = await srcEngine.exportBackup({
        outputPath: archivePath,
        selection: {
          sessions: false,
          settings: true,
          providers: true,
          includeApiKeys: tc.includeApiKeys,
          agentAssets: false,
          memories: false,
        },
        encrypt: tc.encrypt,
        password,
      });
      expect(exported.encrypted).toBe(tc.encrypt);
      expect(exported.manifest.encrypted).toBe(tc.encrypt);
      expect(exported.manifest.includesApiKeys).toBe(tc.includeApiKeys);
      expect(isEncryptedArchiveEnvelope(await readFile(archivePath))).toBe(tc.encrypt);

      const dstCreds = createFakeCredentialService();
      const dstEngine = createBackupRestoreEngine({
        getPaths: () => createDataPathsFromRoot(dstRoot),
        credentialService: dstCreds,
        appVersion: "0.0.1",
        now: () => Date.UTC(2026, 11, 31, 9, 5, 0),
      });

      if (tc.encrypt) {
        expect(await dstEngine.inspectBackup({ archivePath })).toEqual({
          status: "passwordRequired",
          encrypted: true,
        });
      }
      const inspected = await dstEngine.inspectBackup({ archivePath, password });
      expect(inspected).toMatchObject({
        status: "ready",
        encrypted: tc.encrypt,
        manifest: {
          encrypted: tc.encrypt,
          includesApiKeys: tc.includeApiKeys,
        },
      });

      const restoreSelection: DataPortabilityModuleSelection = {
        sessions: false,
        settings: true,
        providers: true,
        includeApiKeys: tc.includeApiKeys,
        agentAssets: false,
        memories: false,
      };
      const preview = await dstEngine.previewBackupRestore({
        archivePath,
        password,
        selection: restoreSelection,
        strategy: "overwrite",
      });
      const providerPreview = preview.modules.find((row) => row.moduleId === "providers");
      expect(providerPreview?.includesApiKeys).toBe(tc.includeApiKeys);

      await dstEngine.applyBackupRestore({
        archivePath,
        password,
        selection: restoreSelection,
        strategy: "overwrite",
      });

      if (tc.includeApiKeys) {
        expect(dstCreds.store.get("provider:openai:api-key")).toBe("sk-synth-quad-openai");
        expect(dstCreds.store.get("provider-api-key:anthropic")).toBe("sk-synth-quad-anthropic");
      } else {
        expect(dstCreds.save).not.toHaveBeenCalled();
      }
    }
  });

  it("rejects tampered manifest encryption flag mismatch while accepting unencrypted api key backups", async () => {
    const root = await makeTempDir();
    const dstRoot = join(root, "dst");
    await seedTargetWorkspace(dstRoot);

    const creds = createFakeCredentialService();
    const engine = createBackupRestoreEngine({
      getPaths: () => createDataPathsFromRoot(dstRoot),
      credentialService: creds,
      appVersion: "0.0.1",
    });

    const baseSummary = {
      projectCount: 0,
      sessionCount: 0,
      hasSettings: false,
      settingsFieldCount: 0,
      providerCount: 1,
      apiKeyCount: 1,
      agentAssetCount: 0,
      memoryWorkspaceCount: 0,
    };

    const tamperedFlagZip = join(root, "tampered-flag.zip");
    await packEntriesToZipFile(
      [
        {
          archivePath: "manifest.json",
          content: JSON.stringify({
            formatVersion: 1,
            app: "harnex",
            appVersion: "0.0.1",
            createdAt: Date.now(),
            encrypted: true,
            includesApiKeys: true,
            modules: ["providers"],
            summary: baseSummary,
          }),
        },
      ],
      tamperedFlagZip,
    );
    expect(await engine.inspectBackup({ archivePath: tamperedFlagZip })).toMatchObject({
      status: "invalidArchive",
      encrypted: false,
      errorCode: BACKUP_INVALID_ARCHIVE,
    });
    await expect(
      engine.previewBackupRestore({
        archivePath: tamperedFlagZip,
        selection: ALL_MODULES_WITH_KEYS,
        strategy: "overwrite",
      }),
    ).rejects.toMatchObject({ code: BACKUP_INVALID_ARCHIVE });
    await expect(
      engine.applyBackupRestore({
        archivePath: tamperedFlagZip,
        selection: ALL_MODULES_WITH_KEYS,
        strategy: "overwrite",
      }),
    ).rejects.toMatchObject({ code: BACKUP_INVALID_ARCHIVE });

    const plainWithCredsZip = join(root, "plain-with-creds.zip");
    await packEntriesToZipFile(
      [
        {
          archivePath: "manifest.json",
          content: JSON.stringify({
            formatVersion: 1,
            app: "harnex",
            appVersion: "0.0.1",
            createdAt: Date.now(),
            encrypted: false,
            includesApiKeys: true,
            modules: ["providers"],
            summary: baseSummary,
          }),
        },
        {
          archivePath: "credentials/portable-api-keys.json",
          content: JSON.stringify({ "provider:openai:api-key": "sk-synth-plain-key" }),
        },
      ],
      plainWithCredsZip,
    );
    expect(await engine.inspectBackup({ archivePath: plainWithCredsZip })).toMatchObject({
      status: "ready",
      encrypted: false,
      manifest: { encrypted: false, includesApiKeys: true },
    });
    await engine.applyBackupRestore({
      archivePath: plainWithCredsZip,
      selection: ALL_MODULES_WITH_KEYS,
      strategy: "overwrite",
    });
    expect(creds.store.get("provider:openai:api-key")).toBe("sk-synth-plain-key");
  });

  it("never extracts manifest, settings, provider config, or credentials to temp disk during preview or apply", async () => {
    const root = await makeTempDir();
    const srcRoot = join(root, "src");
    const dstRoot = join(root, "dst");
    const archivePath = join(root, "encrypted.harnex-backup");
    await seedSourceWorkspace(srcRoot);
    await seedTargetWorkspace(dstRoot);

    const srcCreds = createFakeCredentialService({
      "provider:openai:api-key": "sk-synth-openai-src",
      "provider-api-key:anthropic": "sk-synth-anthropic-src",
    });
    const srcEngine = createBackupRestoreEngine({
      getPaths: () => createDataPathsFromRoot(srcRoot),
      credentialService: srcCreds,
      appVersion: "0.0.1",
      now: () => Date.UTC(2026, 11, 29, 10, 0, 0),
    });
    await srcEngine.exportBackup({
      outputPath: archivePath,
      selection: ALL_MODULES_WITH_KEYS,
      encrypt: true,
      password: "strong-password-123",
    });

    const dstCreds = createFakeCredentialService();
    const dstEngine = createBackupRestoreEngine({
      getPaths: () => createDataPathsFromRoot(dstRoot),
      credentialService: dstCreds,
      appVersion: "0.0.1",
      now: () => Date.UTC(2026, 11, 29, 11, 0, 0),
    });

    extractSpyState.calls.length = 0;
    extractSpyState.totalCalls = 0;

    // Selecting only settings/providers (+ API keys) must skip temp extraction entirely.
    const settingsProvidersOnly: DataPortabilityModuleSelection = {
      sessions: false,
      settings: true,
      providers: true,
      includeApiKeys: true,
      agentAssets: false,
      memories: false,
    };
    await dstEngine.previewBackupRestore({
      archivePath,
      password: "strong-password-123",
      selection: settingsProvidersOnly,
      strategy: "merge",
    });
    await dstEngine.applyBackupRestore({
      archivePath,
      password: "strong-password-123",
      selection: settingsProvidersOnly,
      strategy: "merge",
    });
    expect(extractSpyState.totalCalls).toBe(0);

    // Full-module preview and apply must only extract non-sensitive disk assets.
    await dstEngine.previewBackupRestore({
      archivePath,
      password: "strong-password-123",
      selection: ALL_MODULES_WITH_KEYS,
      strategy: "merge",
    });
    await dstEngine.applyBackupRestore({
      archivePath,
      password: "strong-password-123",
      selection: ALL_MODULES_WITH_KEYS,
      strategy: "merge",
    });
    expect(extractSpyState.totalCalls).toBe(2);
    for (const extractedFiles of extractSpyState.calls) {
      expect(extractedFiles).not.toContain("manifest.json");
      expect(extractedFiles).not.toContain("v2/setting.json");
      expect(extractedFiles).not.toContain("v2/provider_config.json");
      expect(extractedFiles).not.toContain("credentials/portable-api-keys.json");
      expect(extractedFiles.some((file) => file.startsWith("credentials/"))).toBe(false);
      expect(extractedFiles).toContain("v2/tasks-index.sqlite");
      expect(extractedFiles).toContain("AGENTS.md");
    }

    // Unsafe zip paths must still be rejected even when shouldExtract skips writing them.
    const { extractZipEntriesSafe } = await import("../src/data-portability/zipArchive.js");
    const badZip = join(root, "bad-path.zip");
    const outDir = join(root, "bad-out");
    await expect(
      (async () => {
        const { crc32 } = await import("node:zlib");
        const nameBuf = Buffer.from("../escape.txt", "utf-8");
        const data = Buffer.from("x");
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt32LE(crc32(data) >>> 0, 14);
        local.writeUInt32LE(data.byteLength, 18);
        local.writeUInt32LE(data.byteLength, 22);
        local.writeUInt16LE(nameBuf.byteLength, 26);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE((3 << 8) | 20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt32LE(crc32(data) >>> 0, 16);
        central.writeUInt32LE(data.byteLength, 20);
        central.writeUInt32LE(data.byteLength, 24);
        central.writeUInt16LE(nameBuf.byteLength, 28);
        central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
        const eocd = Buffer.alloc(22);
        eocd.writeUInt32LE(0x06054b50, 0);
        eocd.writeUInt16LE(1, 8);
        eocd.writeUInt16LE(1, 10);
        eocd.writeUInt32LE(central.byteLength + nameBuf.byteLength, 12);
        eocd.writeUInt32LE(local.byteLength + nameBuf.byteLength + data.byteLength, 16);
        await writeFile(badZip, Buffer.concat([local, nameBuf, data, central, nameBuf, eocd]));
        await extractZipEntriesSafe(badZip, outDir, { shouldExtract: () => false });
      })(),
    ).rejects.toMatchObject({ code: DATA_PORTABILITY_UNSAFE_PATH });
  });

  it("excludes deleted task_purge records from local summary and exported manifest counts", async () => {
    const root = await makeTempDir();
    const srcRoot = join(root, "src");
    await seedSourceWorkspace(srcRoot);
    const paths = createDataPathsFromRoot(srcRoot);

    const db = new DatabaseSync(paths.tasksIndexDbPath);
    db.exec(`
      CREATE TABLE task_purge (
        workspace_key TEXT NOT NULL,
        task_id TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('pending', 'deleted')),
        PRIMARY KEY (workspace_key, task_id)
      );
    `);
    db.prepare(
      "INSERT INTO tasks (workspace_key, task_id, title, deleted) VALUES (?, ?, ?, 0)",
    ).run("/ws/alpha", "t-purged", "Purged Task");
    db.prepare(
      "INSERT INTO tasks (workspace_key, task_id, title, deleted) VALUES (?, ?, ?, 0)",
    ).run("/ws/alpha", "t-pending-purge", "Pending Purge Task");
    db.prepare("INSERT INTO task_purge (workspace_key, task_id, state) VALUES (?, ?, ?)").run(
      "/ws/alpha",
      "t-purged",
      "deleted",
    );
    db.prepare("INSERT INTO task_purge (workspace_key, task_id, state) VALUES (?, ?, ?)").run(
      "/ws/alpha",
      "t-pending-purge",
      "pending",
    );
    db.close();

    const engine = createBackupRestoreEngine({
      getPaths: () => paths,
      credentialService: createFakeCredentialService(),
      appVersion: "0.0.1",
      now: () => Date.UTC(2026, 11, 29, 12, 0, 0),
    });

    const summary = await engine.getLocalSummary();
    expect(summary.sessionCount).toBe(3);

    const exported = await engine.exportBackup({
      outputPath: join(root, "purged-summary.zip"),
      selection: {
        sessions: true,
        settings: false,
        providers: false,
        includeApiKeys: false,
        agentAssets: false,
        memories: false,
      },
    });
    expect(exported.manifest.summary.sessionCount).toBe(3);
  });

  it("skips session_purge rows under real triggers and leaves tasks-index.sqlite untouched on cli merge failure", async () => {
    const root = await makeTempDir();
    const srcRoot = join(root, "src");
    const dstRoot = join(root, "dst");
    const archivePath = join(root, "session-purge-backup.zip");
    await seedSourceWorkspace(srcRoot);
    await seedTargetWorkspace(dstRoot);

    const srcPaths = createDataPathsFromRoot(srcRoot);
    const dstPaths = createDataPathsFromRoot(dstRoot);

    const srcCli = new DatabaseSync(srcPaths.cliDbPath);
    srcCli.exec("ALTER TABLE session ADD COLUMN parent_id TEXT");
    srcCli
      .prepare("INSERT INTO session (id, parent_id, project_id, title) VALUES (?, ?, ?, ?)")
      .run("s-purged", null, "p-src", "Purged CLI Session");
    srcCli
      .prepare("INSERT INTO session (id, parent_id, project_id, title) VALUES (?, ?, ?, ?)")
      .run("s-child", "s-purged", "p-src", "Purged Child Session");
    srcCli
      .prepare("INSERT INTO message (id, session_id, data) VALUES (?, ?, ?)")
      .run("m-purged", "s-purged", "{}");
    srcCli.close();

    const srcEngine = createBackupRestoreEngine({
      getPaths: () => srcPaths,
      credentialService: createFakeCredentialService(),
      appVersion: "0.0.1",
    });
    await srcEngine.exportBackup({
      outputPath: archivePath,
      selection: {
        sessions: true,
        settings: false,
        providers: false,
        includeApiKeys: false,
        agentAssets: false,
        memories: false,
      },
    });

    const dstCli = new DatabaseSync(dstPaths.cliDbPath);
    dstCli.exec(`
      ALTER TABLE session ADD COLUMN parent_id TEXT;
      CREATE TABLE session_purge (
        session_id TEXT PRIMARY KEY,
        state TEXT NOT NULL CHECK(state IN ('deleting', 'deleted'))
      );
      CREATE TRIGGER session_purge_insert_guard BEFORE INSERT ON session
      WHEN EXISTS(SELECT 1 FROM session_purge WHERE session_id=new.id)
      BEGIN SELECT RAISE(ABORT, 'session-data.deleting'); END;
      CREATE TRIGGER session_purge_child_guard BEFORE INSERT ON session
      WHEN EXISTS(SELECT 1 FROM session_purge WHERE session_id=new.parent_id)
      BEGIN SELECT RAISE(ABORT, 'session-data.deleting'); END;
      CREATE TRIGGER session_purge_message_insert BEFORE INSERT ON message
      WHEN EXISTS(SELECT 1 FROM session_purge WHERE session_id=new.session_id)
      BEGIN SELECT RAISE(ABORT, 'session-data.deleting'); END;
    `);
    dstCli
      .prepare("INSERT INTO session_purge (session_id, state) VALUES ('s-purged', 'deleted')")
      .run();
    dstCli.close();

    const dstEngine = createBackupRestoreEngine({
      getPaths: () => dstPaths,
      credentialService: createFakeCredentialService(),
      appVersion: "0.0.1",
    });
    const sessionsOnly: DataPortabilityModuleSelection = {
      sessions: true,
      settings: false,
      providers: false,
      includeApiKeys: false,
      agentAssets: false,
      memories: false,
    };

    const preview = await dstEngine.previewBackupRestore({
      archivePath,
      selection: sessionsOnly,
      strategy: "merge",
    });
    const applied = await dstEngine.applyBackupRestore({
      archivePath,
      selection: sessionsOnly,
      strategy: "merge",
    });
    expect(applied.modules[0]?.willAdd).toBe(preview.modules[0]?.willAdd);
    expect(applied.modules[0]?.willSkip).toBe(preview.modules[0]?.willSkip);

    const verifyCli = new DatabaseSync(dstPaths.cliDbPath, { readOnly: true });
    expect(verifyCli.prepare("SELECT id FROM session ORDER BY id").all()).toEqual([
      { id: "s-shared" },
      { id: "s-src-only" },
    ]);
    verifyCli.close();

    // Rollback check: failing CLI trigger during restore must revert tasks-index.sqlite.
    const rollbackRoot = join(root, "dst-rollback");
    await seedTargetWorkspace(rollbackRoot);
    const rollbackPaths = createDataPathsFromRoot(rollbackRoot);
    const beforeTasksBytes = await readFile(rollbackPaths.tasksIndexDbPath);
    const rollbackCli = new DatabaseSync(rollbackPaths.cliDbPath);
    rollbackCli.exec(`
      CREATE TRIGGER fail_restore_insert BEFORE INSERT ON session
      BEGIN SELECT RAISE(ABORT, 'simulated-restore-cli-failure'); END;
    `);
    rollbackCli.close();

    const rollbackEngine = createBackupRestoreEngine({
      getPaths: () => rollbackPaths,
      credentialService: createFakeCredentialService(),
      appVersion: "0.0.1",
    });
    await expect(
      rollbackEngine.applyBackupRestore({
        archivePath,
        selection: sessionsOnly,
        strategy: "merge",
      }),
    ).rejects.toThrow("simulated-restore-cli-failure");

    expect((await readFile(rollbackPaths.tasksIndexDbPath)).equals(beforeTasksBytes)).toBe(true);
    const verifyRollbackTasks = new DatabaseSync(rollbackPaths.tasksIndexDbPath, {
      readOnly: true,
    });
    expect(verifyRollbackTasks.prepare("SELECT task_id FROM tasks ORDER BY task_id").all()).toEqual(
      [{ task_id: "t-local-only" }, { task_id: "t-shared" }],
    );
    verifyRollbackTasks.close();
  });

  it("materializes symlinked assets into manifest symlinkSources, warns on preview/apply, and keeps v1 manifests compatible", async () => {
    const root = await makeTempDir();
    const srcRoot = join(root, "src-sym");
    const dstRoot = join(root, "dst-sym");
    const sharedDir = join(root, "shared-agents-skill");
    const archivePath = join(root, "with-symlinks.zip");

    await seedSourceWorkspace(srcRoot);
    await mkdir(sharedDir, { recursive: true });
    const sharedSkillPath = join(sharedDir, "SKILL.md");
    await writeFile(sharedSkillPath, "materialized-skill-content", "utf-8");
    const sharedSkillReal = await realpath(sharedSkillPath);
    await symlink(
      sharedDir,
      join(srcRoot, "skills", "shared-skill"),
      process.platform === "win32" ? "junction" : undefined,
    );

    await symlink(
      join(srcRoot, "skills", "demo-skill"),
      join(srcRoot, "skills", "demo-skill", "self-loop"),
      process.platform === "win32" ? "junction" : undefined,
    );

    let brokenRelPath: string;
    if (process.platform === "win32") {
      const doomed = join(root, "doomed-target");
      await mkdir(doomed, { recursive: true });
      await symlink(doomed, join(srcRoot, "skills", "broken-skill"), "junction");
      await rm(doomed, { recursive: true, force: true });
      brokenRelPath = "skills/broken-skill";
    } else {
      await symlink(join(root, "gone.md"), join(srcRoot, "skills", "broken-link.md"));
      brokenRelPath = "skills/broken-link.md";
    }

    const srcEngine = createBackupRestoreEngine({
      getPaths: () => createDataPathsFromRoot(srcRoot),
      credentialService: createFakeCredentialService(),
      appVersion: "0.0.1",
      now: () => Date.UTC(2026, 11, 30, 8, 0, 0),
    });
    const cleanExport = await srcEngine.exportBackup({
      outputPath: join(root, "clean-settings-only.zip"),
      selection: {
        sessions: false,
        settings: true,
        providers: false,
        includeApiKeys: false,
        agentAssets: false,
        memories: false,
      },
    });
    expect(cleanExport.warnings).toEqual([]);

    const exported = await srcEngine.exportBackup({
      outputPath: archivePath,
      selection: {
        sessions: false,
        settings: true,
        providers: false,
        includeApiKeys: false,
        agentAssets: true,
        memories: true,
      },
    });
    expect(exported.manifest.symlinkSources).toEqual([
      { archivePath: "skills/shared-skill/SKILL.md", targetPath: sharedSkillReal },
    ]);
    const exportWarnings = exported.warnings ?? [];
    expect(new Set(exportWarnings).size).toBe(exportWarnings.length);
    const joinedExportWarnings = exportWarnings.join("\n");
    expect(joinedExportWarnings).toContain("skills/shared-skill/SKILL.md");
    expect(joinedExportWarnings).toContain(sharedSkillReal);
    expect(joinedExportWarnings).toMatch(new RegExp(`dangling.*${brokenRelPath}`));
    expect(joinedExportWarnings).toMatch(/cyclic.*skills\/demo-skill\/self-loop/);
    expect(joinedExportWarnings).toContain(
      "Excluded removed plugins: image-search-plugin@zcode-plugins-official, zcode-site@zcode-plugins-official",
    );

    const dstEngine = createBackupRestoreEngine({
      getPaths: () => createDataPathsFromRoot(dstRoot),
      credentialService: createFakeCredentialService(),
      appVersion: "0.0.1",
    });

    // Unselected module (settings only) should not surface agentAssets symlink warnings.
    const settingsOnlyPreview = await dstEngine.previewBackupRestore({
      archivePath,
      selection: {
        sessions: false,
        settings: true,
        providers: false,
        includeApiKeys: false,
        agentAssets: false,
        memories: false,
      },
      strategy: "merge",
    });
    expect(settingsOnlyPreview.warnings).toEqual([]);

    const agentPreview = await dstEngine.previewBackupRestore({
      archivePath,
      selection: {
        sessions: false,
        settings: false,
        providers: false,
        includeApiKeys: false,
        agentAssets: true,
        memories: false,
      },
      strategy: "merge",
    });
    expect(agentPreview.warnings.join("\n")).toContain("skills/shared-skill/SKILL.md");
    expect(agentPreview.warnings.join("\n")).toContain(sharedSkillReal);

    const agentApplied = await dstEngine.applyBackupRestore({
      archivePath,
      selection: {
        sessions: false,
        settings: false,
        providers: false,
        includeApiKeys: false,
        agentAssets: true,
        memories: false,
      },
      strategy: "merge",
    });
    expect(agentApplied.warnings.join("\n")).toContain("skills/shared-skill/SKILL.md");
    expect((await lstat(join(dstRoot, "skills", "shared-skill"))).isSymbolicLink()).toBe(false);
    expect(
      (await lstat(join(dstRoot, "skills", "shared-skill", "SKILL.md"))).isSymbolicLink(),
    ).toBe(false);
    expect(await readFile(join(dstRoot, "skills", "shared-skill", "SKILL.md"), "utf-8")).toBe(
      "materialized-skill-content",
    );

    // Backward compatibility: legacy v1 manifest without symlinkSources remains valid.
    const legacyZip = join(root, "legacy-v1.zip");
    await packEntriesToZipFile(
      [
        {
          archivePath: "manifest.json",
          content: JSON.stringify({
            formatVersion: 1,
            app: "harnex",
            appVersion: "0.0.1",
            createdAt: Date.now(),
            encrypted: false,
            includesApiKeys: false,
            modules: ["settings"],
            summary: {
              projectCount: 0,
              sessionCount: 0,
              hasSettings: true,
              settingsFieldCount: 1,
              providerCount: 0,
              apiKeyCount: 0,
              agentAssetCount: 0,
              memoryWorkspaceCount: 0,
            },
          }),
        },
        { archivePath: "v2/setting.json", content: JSON.stringify({ locale: "en-US" }) },
      ],
      legacyZip,
    );
    const legacyInspect = await dstEngine.inspectBackup({ archivePath: legacyZip });
    expect(legacyInspect.status).toBe("ready");
    if (legacyInspect.status === "ready") {
      expect(legacyInspect.manifest.symlinkSources).toBeUndefined();
    }

    // Unsafe archivePath in manifest.symlinkSources must be rejected.
    const unsafeManifestZip = join(root, "unsafe-symlink-manifest.zip");
    await packEntriesToZipFile(
      [
        {
          archivePath: "manifest.json",
          content: JSON.stringify({
            formatVersion: 1,
            app: "harnex",
            appVersion: "0.0.1",
            createdAt: Date.now(),
            encrypted: false,
            includesApiKeys: false,
            modules: ["agentAssets"],
            summary: {
              projectCount: 0,
              sessionCount: 0,
              hasSettings: false,
              settingsFieldCount: 0,
              providerCount: 0,
              apiKeyCount: 0,
              agentAssetCount: 1,
              memoryWorkspaceCount: 0,
            },
            symlinkSources: [{ archivePath: "../escape.md", targetPath: "/etc/hosts" }],
          }),
        },
      ],
      unsafeManifestZip,
    );
    expect(await dstEngine.inspectBackup({ archivePath: unsafeManifestZip })).toMatchObject({
      status: "invalidArchive",
      errorCode: BACKUP_INVALID_ARCHIVE,
    });
  });
});
