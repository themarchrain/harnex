import { createCipheriv, createHash, randomBytes } from "node:crypto";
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
import { join, posix, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DATA_PORTABILITY_UNSAFE_PATH, KEYCHAIN_CONSENT_REQUIRED } from "@zcode/shared";
import { createLegacyCredentialCipher } from "@zcode/shared/credential-security";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ORIGINAL_ZCODE_KEYCHAIN_SERVICE,
  computeZCodeCredentialKeyringAccount,
  createDataPathsFromRoot,
  createZCodeMigrationEngine,
  isDataPortabilityError,
  readOriginalZCodePortableCredentials,
  type OriginalZCodeKeyStore,
} from "../src/data-portability/node.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix = "harnex-zcode-migration-test-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function sha256(value: string | Buffer): Buffer {
  return createHash("sha256").update(value).digest();
}

function encryptV2(source: "os" | "env", key: Buffer, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const fingerprint = sha256(key).toString("hex").slice(0, 24);
  const payload = [iv, cipher.getAuthTag(), ciphertext]
    .map((part) => part.toString("base64url"))
    .join(".");
  return `enc:v2:${source}:${fingerprint}:${payload}`;
}

async function snapshotDirectoryContents(rootDir: string): Promise<Record<string, string>> {
  const snapshot: Record<string, string> = {};
  const walk = async (absDir: string, relPrefix: string): Promise<void> => {
    const entries = (await readdir(absDir, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const nextAbs = join(absDir, entry.name);
      const nextRel = relPrefix ? posix.join(relPrefix, entry.name) : entry.name;
      if (entry.isDirectory()) {
        await walk(nextAbs, nextRel);
      } else if (entry.isFile()) {
        const bytes = await readFile(nextAbs);
        snapshot[nextRel] = createHash("sha256").update(bytes).digest("hex");
      } else if (entry.isSymbolicLink()) {
        snapshot[nextRel] = "SYMLINK";
      }
    }
  };
  await walk(rootDir, "");
  return snapshot;
}

async function createTasksIndexDb(
  filePath: string,
  rows: {
    projects: Array<{ project_id: string; host_id: string; name: string; deleted?: number }>;
    tasks: Array<{ workspace_key: string; task_id: string; project_id: string; title: string }>;
    purged?: Array<{ workspace_key: string; task_id: string; state: string }>;
  },
): Promise<void> {
  await mkdir(join(filePath, ".."), { recursive: true });
  const db = new DatabaseSync(filePath);
  try {
    db.exec(`
      CREATE TABLE schema_migration (version INTEGER PRIMARY KEY);
      INSERT INTO schema_migration (version) VALUES (1);
      CREATE TABLE projects (
        project_id TEXT PRIMARY KEY,
        host_id TEXT NOT NULL,
        name TEXT NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE tasks (
        workspace_key TEXT NOT NULL,
        task_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        title TEXT NOT NULL,
        PRIMARY KEY (workspace_key, task_id)
      );
      CREATE TABLE task_purge (
        workspace_key TEXT NOT NULL,
        task_id TEXT NOT NULL,
        state TEXT NOT NULL,
        PRIMARY KEY (workspace_key, task_id)
      );
    `);
    const insertProject = db.prepare(
      `INSERT INTO projects (project_id, host_id, name, deleted) VALUES (?, ?, ?, ?)`,
    );
    for (const p of rows.projects) {
      insertProject.run(p.project_id, p.host_id, p.name, p.deleted ?? 0);
    }
    const insertTask = db.prepare(
      `INSERT INTO tasks (workspace_key, task_id, project_id, title) VALUES (?, ?, ?, ?)`,
    );
    for (const t of rows.tasks) {
      insertTask.run(t.workspace_key, t.task_id, t.project_id, t.title);
    }
    const insertPurge = db.prepare(
      `INSERT INTO task_purge (workspace_key, task_id, state) VALUES (?, ?, ?)`,
    );
    for (const item of rows.purged ?? []) {
      insertPurge.run(item.workspace_key, item.task_id, item.state);
    }
  } finally {
    db.close();
  }
}

async function createCliDb(
  filePath: string,
  sessions: Array<{ id: string; title: string }>,
): Promise<void> {
  await mkdir(join(filePath, ".."), { recursive: true });
  const db = new DatabaseSync(filePath);
  try {
    db.exec(`
      CREATE TABLE schema_migration (version INTEGER PRIMARY KEY);
      INSERT INTO schema_migration (version) VALUES (1);
      CREATE TABLE session (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL
      );
    `);
    const insertSession = db.prepare(`INSERT INTO session (id, title) VALUES (?, ?)`);
    for (const s of sessions) {
      insertSession.run(s.id, s.title);
    }
  } finally {
    db.close();
  }
}

function createFakeCredentialService(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    store,
    load: vi.fn(async (key: string) => store.get(key) ?? null),
    save: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
  };
}

function makeFullSelection(includeApiKeys = false) {
  return {
    sessions: true,
    settings: true,
    providers: true,
    includeApiKeys,
    agentAssets: true,
    memories: true,
  };
}

async function seedRichZCodeSource(
  sourceDir: string,
  options: {
    osKey: Buffer;
    envSecret: string;
  },
) {
  await mkdir(join(sourceDir, "v2"), { recursive: true });
  await mkdir(join(sourceDir, "cli", "memories", "projects", "proj-alpha-123", "memory"), {
    recursive: true,
  });
  await mkdir(join(sourceDir, "skills", "custom-skill"), { recursive: true });
  await mkdir(join(sourceDir, "commands"), { recursive: true });

  await createTasksIndexDb(join(sourceDir, "v2", "tasks-index.sqlite"), {
    projects: [
      { project_id: "p-src-1", host_id: "local", name: "shared-proj", deleted: 0 },
      { project_id: "p-src-2", host_id: "local", name: "only-in-zcode", deleted: 0 },
    ],
    tasks: [
      { workspace_key: "wk-1", task_id: "t-shared", project_id: "p-src-1", title: "Source title" },
      { workspace_key: "wk-1", task_id: "t-new", project_id: "p-src-2", title: "Imported task" },
      { workspace_key: "wk-1", task_id: "t-purged", project_id: "p-src-2", title: "Purged task" },
    ],
    purged: [{ workspace_key: "wk-1", task_id: "t-purged", state: "deleted" }],
  });

  await createCliDb(join(sourceDir, "cli", "db", "db.sqlite"), [
    { id: "s-shared", title: "Source cli session" },
    { id: "s-new", title: "Imported cli session" },
  ]);

  await writeFile(
    join(sourceDir, "v2", "setting.json"),
    JSON.stringify({
      dataBaseDir: "/should/never/overwrite/target",
      locale: "zh-CN",
      desktopZoomLevel: 2,
      accountConnections: { official: true },
      telemetryEnabled: true,
      "zcode-site-setting": "removed",
    }),
    "utf8",
  );

  await writeFile(
    join(sourceDir, "v2", "provider_config.json"),
    JSON.stringify({
      schemaVersion: 1,
      config: {
        providerOrder: ["openai-custom", "account:official"],
        providerConfigRules: {
          providerRules: [
            {
              providerId: "openai-custom",
              config: {
                access: { type: "api-key", apiKey: "inline-synthetic-key-001" },
                baseUrl: "https://example.invalid/v1",
              },
            },
            {
              providerId: "account:official",
              config: {
                access: { type: "zhipu-account" },
              },
            },
          ],
        },
        modelConfigRules: {
          providerModelRules: [],
          manualProviderModelRules: [],
        },
      },
    }),
    "utf8",
  );

  const legacyCipher = createLegacyCredentialCipher({});
  await writeFile(join(sourceDir, "v2", "credential-secret"), options.envSecret, {
    encoding: "utf8",
    mode: 0o600,
  });
  await writeFile(
    join(sourceDir, "v2", "credentials.json"),
    JSON.stringify({
      "provider:openai:api-key": encryptV2("os", options.osKey, "sk-synth-os-111"),
      "provider:anthropic:apiKey": encryptV2("env", sha256(options.envSecret), "sk-synth-env-222"),
      "provider:legacy:api_key": legacyCipher.encrypt("sk-synth-legacy-333"),
      "api-key:plain-demo": "sk-synth-plain-444",
      zcodejwttoken: "ignored-jwt-token",
      "oauth:github": "ignored-oauth-token",
      "account-provider:official": "ignored-account-key",
      "bot:telegram": "ignored-bot-token",
      "connection-profile:ssh-1": "ignored-ssh-token",
      "mcp:remote-oauth": "ignored-mcp-token",
    }),
    "utf8",
  );

  await writeFile(join(sourceDir, "AGENTS.md"), "# Imported agents guide\n", "utf8");
  await writeFile(
    join(sourceDir, "skills", "custom-skill", "SKILL.md"),
    "# Custom skill\n",
    "utf8",
  );
  await writeFile(join(sourceDir, "commands", "lint.md"), "Run lint\n", "utf8");
  await writeFile(
    join(sourceDir, "cli", "config.json"),
    JSON.stringify({
      mcp: {
        servers: {
          "local-docs": { command: "node", args: ["docs.js"] },
        },
      },
      hooks: {
        enabled: true,
        events: {
          PreToolUse: [{ matcher: "Bash", hooks: [] }],
        },
      },
      plugins: {
        enabledPlugins: {
          "custom-helper@local": true,
          "zcode-site-plugin@official": true,
          "image-search@official": true,
        },
      },
    }),
    "utf8",
  );

  await writeFile(
    join(sourceDir, "cli", "memories", "projects", "proj-alpha-123", "MEMORY.md"),
    "# Alpha memory\n",
    "utf8",
  );
  await writeFile(
    join(sourceDir, "cli", "memories", "projects", "proj-alpha-123", "memory", "notes.md"),
    "Remember sandbox isolation\n",
    "utf8",
  );
}

describe("zcodeKeychainReader", () => {
  it("exposes original ZCode service name and deterministic keyring account digest", () => {
    const filePath = join("/tmp", "sample-zcode", "v2", "credentials.json");
    expect(ORIGINAL_ZCODE_KEYCHAIN_SERVICE).toBe("ZCode Credential Encryption");
    expect(computeZCodeCredentialKeyringAccount(filePath)).toBe(
      createHash("sha256").update(resolve(filePath)).digest("hex"),
    );
  });

  it("never calls keyStore when credentials file has only non-portable keys", async () => {
    const dir = await makeTempDir();
    const credsPath = join(dir, "credentials.json");
    await writeFile(
      credsPath,
      JSON.stringify({
        zcodejwttoken: "tok-1",
        "oauth:official": "tok-2",
        "account-provider:main": "tok-3",
        "bot:slack": "tok-4",
      }),
      "utf8",
    );

    const keyStore: OriginalZCodeKeyStore = { get: vi.fn(async () => null) };
    const result = await readOriginalZCodePortableCredentials({
      credentialsFilePath: credsPath,
      keyStore,
    });

    expect(result).toEqual({ credentials: {}, warnings: [] });
    expect(keyStore.get).not.toHaveBeenCalled();
  });

  it("rejects symlinked credentials.json and credential-secret", async () => {
    const dir = await makeTempDir();
    const linkCreds = join(dir, "credentials.json");
    if (process.platform === "win32") {
      const targetDir = join(dir, "real-creds-dir");
      await mkdir(targetDir, { recursive: true });
      await symlink(targetDir, linkCreds, "junction");
    } else {
      const realFile = join(dir, "real.json");
      await writeFile(realFile, JSON.stringify({ "api-key:demo": "sk-synth" }), "utf8");
      await symlink(realFile, linkCreds);
    }

    await expect(
      readOriginalZCodePortableCredentials({ credentialsFilePath: linkCreds }),
    ).rejects.toMatchObject({ code: DATA_PORTABILITY_UNSAFE_PATH });

    const secretDir = await makeTempDir();
    const envSecret = "S".repeat(48);
    const credsPath = join(secretDir, "credentials.json");
    const linkSecret = join(secretDir, "credential-secret");
    if (process.platform === "win32") {
      const targetSecretDir = join(secretDir, "real-secret-dir");
      await mkdir(targetSecretDir, { recursive: true });
      await symlink(targetSecretDir, linkSecret, "junction");
    } else {
      const realSecret = join(secretDir, "real-secret");
      await writeFile(realSecret, envSecret, "utf8");
      await symlink(realSecret, linkSecret);
    }
    await writeFile(
      credsPath,
      JSON.stringify({
        "provider:anthropic:api-key": encryptV2("env", sha256(envSecret), "sk-synth-env"),
      }),
      "utf8",
    );

    await expect(
      readOriginalZCodePortableCredentials({ credentialsFilePath: credsPath }),
    ).rejects.toMatchObject({ code: DATA_PORTABILITY_UNSAFE_PATH });
  });

  it("decrypts enc:v2:env and enc:v1 from credential-secret, ZCODE_CREDENTIAL_SECRET, and fallback while ignoring HARNEX_CREDENTIAL_SECRET", async () => {
    const dir = await makeTempDir();
    const credsPath = join(dir, "credentials.json");
    const fileSecret = "F".repeat(48);
    const zcodeEnvSecret = "Z".repeat(48);
    const harnexEnvSecret = "H".repeat(48);

    await writeFile(join(dir, "credential-secret"), fileSecret, { encoding: "utf8", mode: 0o600 });

    const fileLegacyCipher = createLegacyCredentialCipher({ HARNEX_CREDENTIAL_SECRET: fileSecret });
    const zcodeLegacyCipher = createLegacyCredentialCipher({
      HARNEX_CREDENTIAL_SECRET: zcodeEnvSecret,
    });
    const fallbackLegacyCipher = createLegacyCredentialCipher({});
    const harnexLegacyCipher = createLegacyCredentialCipher({
      HARNEX_CREDENTIAL_SECRET: harnexEnvSecret,
    });

    await writeFile(
      credsPath,
      JSON.stringify({
        "provider:v2-file:api-key": encryptV2("env", sha256(fileSecret), "sk-synth-v2-file"),
        "provider:v2-zcode:api-key": encryptV2("env", sha256(zcodeEnvSecret), "sk-synth-v2-zcode"),
        "provider:v2-harnex:api-key": encryptV2(
          "env",
          sha256(harnexEnvSecret),
          "sk-synth-v2-harnex-blocked",
        ),
        "provider:v1-file:api-key": fileLegacyCipher.encrypt("sk-synth-v1-file"),
        "provider:v1-zcode:api-key": zcodeLegacyCipher.encrypt("sk-synth-v1-zcode"),
        "provider:v1-fallback:api-key": fallbackLegacyCipher.encrypt("sk-synth-v1-fallback"),
        "provider:v1-harnex:api-key": harnexLegacyCipher.encrypt("sk-synth-v1-harnex-blocked"),
      }),
      "utf8",
    );

    const result = await readOriginalZCodePortableCredentials({
      credentialsFilePath: credsPath,
      env: {
        ZCODE_CREDENTIAL_SECRET: zcodeEnvSecret,
        HARNEX_CREDENTIAL_SECRET: harnexEnvSecret,
      },
    });

    expect(result.credentials).toEqual({
      "provider:v2-file:api-key": "sk-synth-v2-file",
      "provider:v2-zcode:api-key": "sk-synth-v2-zcode",
      "provider:v1-file:api-key": "sk-synth-v1-file",
      "provider:v1-zcode:api-key": "sk-synth-v1-zcode",
      "provider:v1-fallback:api-key": "sk-synth-v1-fallback",
    });
    const joinedWarnings = result.warnings.join("\n");
    expect(joinedWarnings).toContain("provider:v2-harnex:api-key");
    expect(joinedWarnings).toContain("provider:v1-harnex:api-key");
    expect(joinedWarnings).not.toContain("sk-synth-v2-harnex-blocked");
    expect(joinedWarnings).not.toContain("sk-synth-v1-harnex-blocked");
    expect(joinedWarnings).not.toContain(harnexEnvSecret);
  });

  it("records controlled warnings without leaking ciphertext or plaintext on decrypt failure", async () => {
    const dir = await makeTempDir();
    const credsPath = join(dir, "credentials.json");
    const wrongKey = randomBytes(32);
    const rightKey = randomBytes(32);
    const secretPlaintext = "sk-synth-must-not-leak-999";
    const ciphertext = encryptV2("os", rightKey, secretPlaintext);
    await writeFile(
      credsPath,
      JSON.stringify({
        "provider:openai:api-key": ciphertext,
        "provider:unknown:api-key": "enc:v9:opaque-value",
      }),
      "utf8",
    );

    const keyStore: OriginalZCodeKeyStore = {
      get: vi.fn(async () => wrongKey.toString("base64url")),
    };
    const result = await readOriginalZCodePortableCredentials({
      credentialsFilePath: credsPath,
      keyStore,
    });

    expect(result.credentials).toEqual({});
    expect(result.warnings.length).toBeGreaterThanOrEqual(2);
    const joinedWarnings = result.warnings.join("\n");
    expect(joinedWarnings).not.toContain(secretPlaintext);
    expect(joinedWarnings).not.toContain(ciphertext);
    expect(joinedWarnings).not.toContain("opaque-value");
    expect(keyStore.get).toHaveBeenCalledTimes(1);
  });
});

describe("zcodeMigrationEngine", () => {
  it("detects default dir, prioritizes custom dataBaseDir, and rejects missing or symlinked dir", async () => {
    const homeDir = await makeTempDir();
    const targetRoot = await makeTempDir("harnex-target-");
    const engine = createZCodeMigrationEngine({
      getTargetPaths: () => createDataPathsFromRoot(targetRoot),
      targetCredentialService: createFakeCredentialService(),
      getDefaultUserHomeDir: () => homeDir,
    });

    const missing = await engine.detectZCodeSource();
    expect(missing).toEqual({
      defaultDir: join(homeDir, ".zcode"),
      detectedDir: null,
      customDataBaseDirFromSettings: null,
      exists: false,
    });

    const defaultZcodeDir = join(homeDir, ".zcode");
    await mkdir(join(defaultZcodeDir, "v2"), { recursive: true });
    const detectedDefault = await engine.detectZCodeSource();
    expect(detectedDefault).toEqual({
      defaultDir: defaultZcodeDir,
      detectedDir: defaultZcodeDir,
      customDataBaseDirFromSettings: null,
      exists: true,
    });

    const customParentDir = await makeTempDir("harnex-custom-zcode-");
    const nestedCustomZcodeDir = join(customParentDir, ".zcode");
    await mkdir(join(nestedCustomZcodeDir, "v2"), { recursive: true });
    await writeFile(
      join(defaultZcodeDir, "v2", "setting.json"),
      JSON.stringify({ dataBaseDir: customParentDir }),
      "utf8",
    );
    const detectedCustom = await engine.detectZCodeSource();
    expect(detectedCustom).toEqual({
      defaultDir: defaultZcodeDir,
      detectedDir: resolve(nestedCustomZcodeDir),
      customDataBaseDirFromSettings: resolve(nestedCustomZcodeDir),
      exists: true,
    });

    const emptyCustomDir = await makeTempDir("harnex-empty-custom-");
    await writeFile(
      join(defaultZcodeDir, "v2", "setting.json"),
      JSON.stringify({ dataBaseDir: emptyCustomDir }),
      "utf8",
    );
    const detectedFallbackDefault = await engine.detectZCodeSource();
    expect(detectedFallbackDefault).toEqual({
      defaultDir: defaultZcodeDir,
      detectedDir: defaultZcodeDir,
      customDataBaseDirFromSettings: null,
      exists: true,
    });

    const legacyDirectDir = await makeTempDir("harnex-legacy-custom-");
    await mkdir(join(legacyDirectDir, "v2"), { recursive: true });
    await writeFile(
      join(defaultZcodeDir, "v2", "setting.json"),
      JSON.stringify({ dataBaseDir: legacyDirectDir }),
      "utf8",
    );
    const detectedLegacyDirect = await engine.detectZCodeSource();
    expect(detectedLegacyDirect).toEqual({
      defaultDir: defaultZcodeDir,
      detectedDir: resolve(legacyDirectDir),
      customDataBaseDirFromSettings: resolve(legacyDirectDir),
      exists: true,
    });

    const symlinkHome = await makeTempDir("harnex-symlink-home-");
    await symlink(
      nestedCustomZcodeDir,
      join(symlinkHome, ".zcode"),
      process.platform === "win32" ? "junction" : undefined,
    );
    const symlinkEngine = createZCodeMigrationEngine({
      getTargetPaths: () => createDataPathsFromRoot(targetRoot),
      targetCredentialService: createFakeCredentialService(),
      getDefaultUserHomeDir: () => symlinkHome,
    });
    const detectedSymlink = await symlinkEngine.detectZCodeSource();
    expect(detectedSymlink).toEqual({
      defaultDir: join(symlinkHome, ".zcode"),
      detectedDir: null,
      customDataBaseDirFromSettings: null,
      exists: false,
    });
  });

  it("scans and previews with zero keyStore access and zero disk writes", async () => {
    const sourceDir = await makeTempDir("harnex-src-zcode-");
    const targetDir = await makeTempDir("harnex-dst-harnex-");
    const homeDir = await makeTempDir("harnex-home-");
    const osKey = randomBytes(32);
    const envSecret = "E".repeat(48);

    await seedRichZCodeSource(sourceDir, { osKey, envSecret });
    await mkdir(join(targetDir, "v2"), { recursive: true });
    await writeFile(
      join(targetDir, "v2", "credentials.json"),
      JSON.stringify({ "api-key:plain-demo": "already-exists" }),
      "utf8",
    );

    const sourceBefore = await snapshotDirectoryContents(sourceDir);
    const targetBefore = await snapshotDirectoryContents(targetDir);
    const keyStoreGet = vi.fn(async () => osKey.toString("base64url"));
    const keyStoreFactory = vi.fn(() => ({ get: keyStoreGet }));
    const credService = createFakeCredentialService();

    const engine = createZCodeMigrationEngine({
      getTargetPaths: () => createDataPathsFromRoot(targetDir),
      targetCredentialService: credService,
      getDefaultUserHomeDir: () => homeDir,
      zcodeKeyStoreFactory: keyStoreFactory,
    });

    const scanResult = await engine.scanZCodeSource({ sourceDir });
    expect(scanResult.sourceDir).toBe(resolve(sourceDir));
    expect(scanResult.hasApiKeys).toBe(true);
    expect(scanResult.summary).toEqual({
      projectCount: 2,
      sessionCount: 2,
      hasSettings: true,
      settingsFieldCount: 2,
      providerCount: 1,
      apiKeyCount: 5,
      agentAssetCount: 7,
      memoryWorkspaceCount: 1,
    });

    const preview = await engine.previewZCodeMigration({
      sourceDir,
      selection: makeFullSelection(true),
      strategy: "merge",
    });
    expect(preview.requiresKeychainConsent).toBe(true);
    expect(preview.strategy).toBe("merge");
    const providersRow = preview.modules.find((row) => row.moduleId === "providers");
    expect(providersRow).toMatchObject({
      includesApiKeys: true,
      apiKeyAddCount: 4,
      apiKeySkipCount: 1,
      apiKeyOverwriteCount: 0,
    });

    expect(keyStoreFactory).not.toHaveBeenCalled();
    expect(keyStoreGet).not.toHaveBeenCalled();
    expect(credService.load).not.toHaveBeenCalled();
    expect(credService.save).not.toHaveBeenCalled();
    expect(await snapshotDirectoryContents(sourceDir)).toEqual(sourceBefore);
    expect(await snapshotDirectoryContents(targetDir)).toEqual(targetBefore);
  });

  it("enforces KEYCHAIN_CONSENT_REQUIRED before keyStore access, snapshot, or writes", async () => {
    const sourceDir = await makeTempDir("harnex-src-consent-");
    const targetDir = await makeTempDir("harnex-dst-consent-");
    const osKey = randomBytes(32);
    await seedRichZCodeSource(sourceDir, { osKey, envSecret: "K".repeat(48) });
    const targetBefore = await snapshotDirectoryContents(targetDir);

    const keyStoreGet = vi.fn(async () => osKey.toString("base64url"));
    const keyStoreFactory = vi.fn(() => ({ get: keyStoreGet }));
    const credService = createFakeCredentialService();
    const engine = createZCodeMigrationEngine({
      getTargetPaths: () => createDataPathsFromRoot(targetDir),
      targetCredentialService: credService,
      zcodeKeyStoreFactory: keyStoreFactory,
    });

    for (const consent of [undefined, false] as const) {
      let thrown: unknown;
      try {
        await engine.applyZCodeMigration({
          sourceDir,
          selection: makeFullSelection(true),
          strategy: "merge",
          keychainConsentConfirmed: consent,
        });
      } catch (error) {
        thrown = error;
      }
      expect(isDataPortabilityError(thrown)).toBe(true);
      expect((thrown as { code?: string }).code).toBe(KEYCHAIN_CONSENT_REQUIRED);
    }

    expect(keyStoreFactory).not.toHaveBeenCalled();
    expect(keyStoreGet).not.toHaveBeenCalled();
    expect(credService.save).not.toHaveBeenCalled();
    expect(await snapshotDirectoryContents(targetDir)).toEqual(targetBefore);
  });

  it("rejects overlapping source and target directories", async () => {
    const parentDir = await makeTempDir("harnex-overlap-");
    const nestedChild = join(parentDir, "nested");
    await mkdir(nestedChild, { recursive: true });
    const credService = createFakeCredentialService();

    const sameEngine = createZCodeMigrationEngine({
      getTargetPaths: () => createDataPathsFromRoot(parentDir),
      targetCredentialService: credService,
    });
    await expect(sameEngine.scanZCodeSource({ sourceDir: parentDir })).rejects.toMatchObject({
      code: DATA_PORTABILITY_UNSAFE_PATH,
    });
    await expect(
      sameEngine.previewZCodeMigration({
        sourceDir: parentDir,
        selection: makeFullSelection(false),
        strategy: "merge",
      }),
    ).rejects.toMatchObject({ code: DATA_PORTABILITY_UNSAFE_PATH });

    const parentSourceEngine = createZCodeMigrationEngine({
      getTargetPaths: () => createDataPathsFromRoot(nestedChild),
      targetCredentialService: credService,
    });
    await expect(
      parentSourceEngine.applyZCodeMigration({
        sourceDir: parentDir,
        selection: makeFullSelection(false),
        strategy: "merge",
      }),
    ).rejects.toMatchObject({ code: DATA_PORTABILITY_UNSAFE_PATH });

    const childSourceEngine = createZCodeMigrationEngine({
      getTargetPaths: () => createDataPathsFromRoot(parentDir),
      targetCredentialService: credService,
    });
    await expect(
      childSourceEngine.scanZCodeSource({ sourceDir: nestedChild }),
    ).rejects.toMatchObject({ code: DATA_PORTABILITY_UNSAFE_PATH });
  });

  it("re-encrypts portable credentials with consent, preserves target state and source dir, and is idempotent", async () => {
    const sourceDir = await makeTempDir("harnex-src-apply-");
    const targetDir = await makeTempDir("harnex-dst-apply-");
    const osKey = randomBytes(32);
    const envSecret = "M".repeat(48);

    await seedRichZCodeSource(sourceDir, { osKey, envSecret });
    const targetPaths = createDataPathsFromRoot(targetDir);

    await createTasksIndexDb(targetPaths.tasksIndexDbPath, {
      projects: [{ project_id: "p-dst-1", host_id: "local", name: "shared-proj", deleted: 0 }],
      tasks: [
        {
          workspace_key: "wk-1",
          task_id: "t-shared",
          project_id: "p-dst-1",
          title: "Target existing title",
        },
      ],
    });
    await createCliDb(targetPaths.cliDbPath, [
      { id: "s-shared", title: "Target existing cli session" },
    ]);
    await mkdir(join(targetDir, "v2"), { recursive: true });
    await writeFile(
      targetPaths.settingsFilePath,
      JSON.stringify({
        dataBaseDir: targetDir,
        desktopZoomLevel: 1,
      }),
      "utf8",
    );

    const sourceBefore = await snapshotDirectoryContents(sourceDir);
    const keyStoreGet = vi.fn(async () => osKey.toString("base64url"));
    const keyStoreFactory = vi.fn(() => ({ get: keyStoreGet }));
    const credService = createFakeCredentialService({
      "api-key:plain-demo": "existing-target-key",
    });

    const engine = createZCodeMigrationEngine({
      getTargetPaths: () => targetPaths,
      targetCredentialService: credService,
      zcodeKeyStoreFactory: keyStoreFactory,
    });

    const firstApply = await engine.applyZCodeMigration({
      sourceDir,
      selection: makeFullSelection(true),
      strategy: "merge",
      keychainConsentConfirmed: true,
    });

    expect(firstApply.restartRecommended).toBe(true);
    expect(firstApply.snapshotDir).toContain("pre-import-");
    const snapshotMeta = JSON.parse(
      await readFile(join(firstApply.snapshotDir, "snapshot-meta.json"), "utf8"),
    ) as { files: string[] };
    expect(snapshotMeta.files).toContain("v2/tasks-index.sqlite");
    expect(snapshotMeta.files).toContain("v2/setting.json");

    expect(keyStoreFactory).toHaveBeenCalledTimes(1);
    expect(keyStoreGet).toHaveBeenCalledTimes(1);
    expect(credService.store.get("provider:openai:api-key")).toBe("sk-synth-os-111");
    expect(credService.store.get("provider:anthropic:apiKey")).toBe("sk-synth-env-222");
    expect(credService.store.get("provider:legacy:api_key")).toBe("sk-synth-legacy-333");
    expect(credService.store.get("api-key:plain-demo")).toBe("existing-target-key");
    expect(credService.store.has("zcodejwttoken")).toBe(false);
    expect(credService.store.has("oauth:github")).toBe(false);
    expect(credService.store.has("account-provider:official")).toBe(false);
    expect(credService.store.has("bot:telegram")).toBe(false);
    expect(credService.store.has("connection-profile:ssh-1")).toBe(false);
    expect(credService.store.has("mcp:remote-oauth")).toBe(false);

    const savedSettings = JSON.parse(
      await readFile(targetPaths.settingsFilePath, "utf8"),
    ) as Record<string, unknown>;
    expect(savedSettings.dataBaseDir).toBe(targetDir);
    expect(savedSettings.desktopZoomLevel).toBe(1);
    expect(savedSettings.locale).toBe("zh-CN");
    expect(savedSettings).not.toHaveProperty("accountConnections");
    expect(savedSettings).not.toHaveProperty("telemetryEnabled");

    const savedCliConfig = JSON.parse(await readFile(targetPaths.cliConfigFilePath, "utf8")) as {
      plugins?: { enabledPlugins?: Record<string, boolean> };
    };
    expect(savedCliConfig.plugins?.enabledPlugins).toEqual({ "custom-helper@local": true });

    const tasksDb = new DatabaseSync(targetPaths.tasksIndexDbPath, { readOnly: true });
    try {
      const existingTask = tasksDb
        .prepare(`SELECT title FROM tasks WHERE task_id = 't-shared'`)
        .get() as { title: string };
      const importedTask = tasksDb
        .prepare(`SELECT title FROM tasks WHERE task_id = 't-new'`)
        .get() as { title: string };
      expect(existingTask.title).toBe("Target existing title");
      expect(importedTask.title).toBe("Imported task");
    } finally {
      tasksDb.close();
    }

    const cliDb = new DatabaseSync(targetPaths.cliDbPath, { readOnly: true });
    try {
      const existingSession = cliDb
        .prepare(`SELECT title FROM session WHERE id = 's-shared'`)
        .get() as { title: string };
      const importedSession = cliDb
        .prepare(`SELECT title FROM session WHERE id = 's-new'`)
        .get() as { title: string };
      expect(existingSession.title).toBe("Target existing cli session");
      expect(importedSession.title).toBe("Imported cli session");
    } finally {
      cliDb.close();
    }

    expect(await snapshotDirectoryContents(sourceDir)).toEqual(sourceBefore);

    const secondApply = await engine.applyZCodeMigration({
      sourceDir,
      selection: makeFullSelection(true),
      strategy: "merge",
      keychainConsentConfirmed: true,
    });
    expect(secondApply.restartRecommended).toBe(false);
    for (const row of secondApply.modules) {
      expect(row.willAdd).toBe(0);
      expect(row.willOverwrite).toBe(0);
    }
    expect(await snapshotDirectoryContents(sourceDir)).toEqual(sourceBefore);

    const overwriteApply = await engine.applyZCodeMigration({
      sourceDir,
      selection: {
        sessions: false,
        settings: false,
        providers: true,
        includeApiKeys: true,
        agentAssets: false,
        memories: false,
      },
      strategy: "overwrite",
      keychainConsentConfirmed: true,
    });
    const overwriteProviders = overwriteApply.modules.find((row) => row.moduleId === "providers");
    expect(overwriteProviders?.apiKeyOverwriteCount).toBeGreaterThanOrEqual(1);
    expect(credService.store.get("api-key:plain-demo")).toBe("sk-synth-plain-444");
    expect(await snapshotDirectoryContents(sourceDir)).toEqual(sourceBefore);
  });

  it("applies without touching keyStore when includeApiKeys is false", async () => {
    const sourceDir = await makeTempDir("harnex-src-nokey-");
    const targetDir = await makeTempDir("harnex-dst-nokey-");
    const homeDir = await makeTempDir("harnex-home-nokey-");
    const osKey = randomBytes(32);

    await seedRichZCodeSource(sourceDir, { osKey, envSecret: "N".repeat(48) });
    await mkdir(join(homeDir, ".zcode", "v2"), { recursive: true });
    await writeFile(
      join(homeDir, ".zcode", "v2", "setting.json"),
      JSON.stringify({ dataBaseDir: sourceDir }),
      "utf8",
    );

    const keyStoreGet = vi.fn(async () => osKey.toString("base64url"));
    const keyStoreFactory = vi.fn(() => ({ get: keyStoreGet }));
    const credService = createFakeCredentialService();
    const engine = createZCodeMigrationEngine({
      getTargetPaths: () => createDataPathsFromRoot(targetDir),
      targetCredentialService: credService,
      getDefaultUserHomeDir: () => homeDir,
      zcodeKeyStoreFactory: keyStoreFactory,
    });

    const autoScanned = await engine.scanZCodeSource({});
    expect(autoScanned.sourceDir).toBe(resolve(sourceDir));

    await engine.applyZCodeMigration({
      sourceDir,
      selection: makeFullSelection(false),
      strategy: "merge",
      keychainConsentConfirmed: false,
    });

    expect(keyStoreFactory).not.toHaveBeenCalled();
    expect(keyStoreGet).not.toHaveBeenCalled();
    expect(credService.save).not.toHaveBeenCalled();
  });

  it("rejects source directory overlapping separated settings or credentials roots", async () => {
    const dataRoot = await makeTempDir("harnex-split-data-");
    const settingsRoot = await makeTempDir("harnex-split-settings-");
    const settingsChild = join(settingsRoot, "nested");
    const credentialsRoot = await makeTempDir("harnex-split-creds-");
    await mkdir(settingsChild, { recursive: true });
    await mkdir(join(settingsRoot, "v2"), { recursive: true });
    await mkdir(join(credentialsRoot, "v2"), { recursive: true });

    const targetPaths = {
      ...createDataPathsFromRoot(dataRoot),
      settingsFilePath: join(settingsRoot, "v2", "setting.json"),
      credentialsFilePath: join(credentialsRoot, "v2", "credentials.json"),
    };
    const engine = createZCodeMigrationEngine({
      getTargetPaths: () => targetPaths,
      targetCredentialService: createFakeCredentialService(),
    });

    await expect(engine.scanZCodeSource({ sourceDir: settingsRoot })).rejects.toMatchObject({
      code: DATA_PORTABILITY_UNSAFE_PATH,
    });
    await expect(
      engine.previewZCodeMigration({
        sourceDir: settingsChild,
        selection: makeFullSelection(false),
        strategy: "merge",
      }),
    ).rejects.toMatchObject({ code: DATA_PORTABILITY_UNSAFE_PATH });
    await expect(
      engine.applyZCodeMigration({
        sourceDir: credentialsRoot,
        selection: makeFullSelection(false),
        strategy: "merge",
      }),
    ).rejects.toMatchObject({ code: DATA_PORTABILITY_UNSAFE_PATH });
  });

  it("resolves parent dataBaseDir to nested .zcode directory for detect, manual scan, preview, and apply", async () => {
    const homeDir = await makeTempDir("harnex-home-nested-");
    const customParent = await makeTempDir("harnex-parent-base-");
    const nestedSource = join(customParent, ".zcode");
    const targetRoot = await makeTempDir("harnex-target-nested-");
    const osKey = randomBytes(32);

    await seedRichZCodeSource(nestedSource, { osKey, envSecret: "P".repeat(48) });
    await mkdir(join(homeDir, ".zcode", "v2"), { recursive: true });
    await writeFile(
      join(homeDir, ".zcode", "v2", "setting.json"),
      JSON.stringify({ dataBaseDir: customParent }),
      "utf8",
    );

    const targetPaths = createDataPathsFromRoot(targetRoot);
    const engine = createZCodeMigrationEngine({
      getTargetPaths: () => targetPaths,
      targetCredentialService: createFakeCredentialService(),
      getDefaultUserHomeDir: () => homeDir,
    });

    const detected = await engine.detectZCodeSource();
    expect(detected).toEqual({
      defaultDir: join(homeDir, ".zcode"),
      detectedDir: resolve(nestedSource),
      customDataBaseDirFromSettings: resolve(nestedSource),
      exists: true,
    });

    // Manually choosing the parent directory auto-resolves to {parent}/.zcode.
    const manualScan = await engine.scanZCodeSource({ sourceDir: customParent });
    expect(manualScan.sourceDir).toBe(resolve(nestedSource));
    expect(manualScan.summary.projectCount).toBe(2);
    expect(manualScan.summary.sessionCount).toBe(2);
    expect(manualScan.summary.settingsFieldCount).toBe(2);

    const preview = await engine.previewZCodeMigration({
      sourceDir: customParent,
      selection: makeFullSelection(false),
      strategy: "merge",
    });
    expect(preview.modules.find((row) => row.moduleId === "sessions")?.willAdd).toBeGreaterThan(0);

    const applied = await engine.applyZCodeMigration({
      sourceDir: customParent,
      selection: makeFullSelection(false),
      strategy: "merge",
    });
    expect(applied.restartRecommended).toBe(true);
    const savedSettings = JSON.parse(await readFile(targetPaths.settingsFilePath, "utf8")) as {
      locale?: string;
    };
    expect(savedSettings.locale).toBe("zh-CN");

    // Symlinked nested .zcode inside a chosen parent must not be followed.
    const symlinkParent = await makeTempDir("harnex-symlink-parent-");
    await symlink(
      nestedSource,
      join(symlinkParent, ".zcode"),
      process.platform === "win32" ? "junction" : undefined,
    );
    const symlinkScan = await engine.scanZCodeSource({ sourceDir: symlinkParent });
    expect(symlinkScan.sourceDir).toBe(resolve(symlinkParent));
    expect(symlinkScan.summary.sessionCount).toBe(0);
    expect(symlinkScan.summary.settingsFieldCount).toBe(0);
  });

  it("leaves target tasks-index.sqlite untouched when cli db merge fails during applyZCodeMigration", async () => {
    const sourceDir = await makeTempDir("harnex-src-rollback-");
    const targetDir = await makeTempDir("harnex-dst-rollback-");
    await seedRichZCodeSource(sourceDir, { osKey: randomBytes(32), envSecret: "R".repeat(48) });

    const targetPaths = createDataPathsFromRoot(targetDir);
    await createTasksIndexDb(targetPaths.tasksIndexDbPath, {
      projects: [{ project_id: "p-dst", host_id: "local", name: "keep-proj", deleted: 0 }],
      tasks: [{ workspace_key: "wk-1", task_id: "t-orig", project_id: "p-dst", title: "Keep Me" }],
    });
    await createCliDb(targetPaths.cliDbPath, [{ id: "s-orig", title: "Existing" }]);
    const beforeTasksBytes = await readFile(targetPaths.tasksIndexDbPath);

    const cliDb = new DatabaseSync(targetPaths.cliDbPath);
    cliDb.exec(`
      CREATE TRIGGER fail_migration_insert BEFORE INSERT ON session
      BEGIN SELECT RAISE(ABORT, 'simulated-migration-cli-failure'); END;
    `);
    cliDb.close();

    const engine = createZCodeMigrationEngine({
      getTargetPaths: () => targetPaths,
      targetCredentialService: createFakeCredentialService(),
    });

    await expect(
      engine.applyZCodeMigration({
        sourceDir,
        selection: {
          sessions: true,
          settings: false,
          providers: false,
          includeApiKeys: false,
          agentAssets: false,
          memories: false,
        },
        strategy: "merge",
      }),
    ).rejects.toThrow("simulated-migration-cli-failure");

    expect((await readFile(targetPaths.tasksIndexDbPath)).equals(beforeTasksBytes)).toBe(true);
    const verifyTasks = new DatabaseSync(targetPaths.tasksIndexDbPath, { readOnly: true });
    expect(verifyTasks.prepare("SELECT task_id FROM tasks").all()).toEqual([{ task_id: "t-orig" }]);
    verifyTasks.close();
  });

  it("ignores an empty nested .zcode directory during auto detection", async () => {
    const homeDir = await makeTempDir("harnex-detect-home-");
    const targetRoot = await makeTempDir("harnex-detect-target-");
    const defaultDir = join(homeDir, ".zcode");
    await mkdir(join(defaultDir, "v2"), { recursive: true });
    const engine = createZCodeMigrationEngine({
      getTargetPaths: () => createDataPathsFromRoot(targetRoot),
      targetCredentialService: createFakeCredentialService(),
      getDefaultUserHomeDir: () => homeDir,
    });

    const baseWithDirectLayout = await makeTempDir("harnex-detect-base-layout-");
    await mkdir(join(baseWithDirectLayout, ".zcode"));
    await mkdir(join(baseWithDirectLayout, "cli"));
    await writeFile(
      join(defaultDir, "v2", "setting.json"),
      JSON.stringify({ dataBaseDir: baseWithDirectLayout }),
      "utf8",
    );
    await expect(engine.detectZCodeSource()).resolves.toEqual({
      defaultDir,
      detectedDir: resolve(baseWithDirectLayout),
      customDataBaseDirFromSettings: resolve(baseWithDirectLayout),
      exists: true,
    });

    const baseWithoutLayout = await makeTempDir("harnex-detect-base-empty-");
    await mkdir(join(baseWithoutLayout, ".zcode"));
    await writeFile(
      join(defaultDir, "v2", "setting.json"),
      JSON.stringify({ dataBaseDir: baseWithoutLayout }),
      "utf8",
    );
    await expect(engine.detectZCodeSource()).resolves.toEqual({
      defaultDir,
      detectedDir: defaultDir,
      customDataBaseDirFromSettings: null,
      exists: true,
    });
  });

  it("materializes symlinked ~/.agents assets without privilege skipping, reports warnings, and emits explicit root/overlap errors", async () => {
    const fakeHome = await makeTempDir("harnex-home-sym-");
    const sourceDir = join(fakeHome, ".zcode");
    const sharedAgentsSkillDir = join(fakeHome, ".agents", "skills", "shared-from-agents");
    const targetDir = await makeTempDir("harnex-dst-sym-");

    await mkdir(join(sourceDir, "v2"), { recursive: true });
    await mkdir(join(sourceDir, "skills"), { recursive: true });
    await mkdir(sharedAgentsSkillDir, { recursive: true });
    const sharedSkillFile = join(sharedAgentsSkillDir, "SKILL.md");
    await writeFile(sharedSkillFile, "# Shared from .agents\n", "utf8");
    const sharedSkillReal = await realpath(sharedSkillFile);

    await symlink(
      sharedAgentsSkillDir,
      join(sourceDir, "skills", "shared-from-agents"),
      process.platform === "win32" ? "junction" : undefined,
    );
    await symlink(
      join(sourceDir, "skills"),
      join(sourceDir, "skills", "loop-back"),
      process.platform === "win32" ? "junction" : undefined,
    );
    if (process.platform === "win32") {
      const doomed = join(fakeHome, "doomed-skill");
      await mkdir(doomed, { recursive: true });
      await symlink(doomed, join(sourceDir, "skills", "broken-skill"), "junction");
      await rm(doomed, { recursive: true, force: true });
    } else {
      await symlink(join(fakeHome, "missing.md"), join(sourceDir, "skills", "broken.md"));
    }

    const engine = createZCodeMigrationEngine({
      getTargetPaths: () => createDataPathsFromRoot(targetDir),
      targetCredentialService: createFakeCredentialService(),
      getDefaultUserHomeDir: () => fakeHome,
    });

    const sourceBefore = await snapshotDirectoryContents(sourceDir);
    const scan = await engine.scanZCodeSource({ sourceDir });
    expect(scan.summary.agentAssetCount).toBe(1);
    expect(scan.warnings.join("\n")).toContain("skills/shared-from-agents/SKILL.md");
    expect(scan.warnings.join("\n")).toContain(sharedSkillReal);
    expect(scan.warnings.join("\n")).toMatch(/cyclic/i);
    expect(scan.warnings.join("\n")).toMatch(/dangling/i);

    const selection = {
      sessions: false,
      settings: false,
      providers: false,
      includeApiKeys: false,
      agentAssets: true,
      memories: false,
    };
    const preview = await engine.previewZCodeMigration({ sourceDir, selection, strategy: "merge" });
    expect(preview.modules[0]?.willAdd).toBe(1);
    expect(preview.modules[0]?.note).toContain("1 symlinked file");
    expect(preview.warnings.join("\n")).toContain(sharedSkillReal);

    const applied = await engine.applyZCodeMigration({ sourceDir, selection, strategy: "merge" });
    expect(applied.warnings.join("\n")).toContain("skills/shared-from-agents/SKILL.md");
    expect(applied.warnings.join("\n")).toContain(sharedSkillReal);
    expect((await lstat(join(targetDir, "skills", "shared-from-agents"))).isSymbolicLink()).toBe(
      false,
    );
    expect(
      (await lstat(join(targetDir, "skills", "shared-from-agents", "SKILL.md"))).isSymbolicLink(),
    ).toBe(false);
    expect(
      await readFile(join(targetDir, "skills", "shared-from-agents", "SKILL.md"), "utf8"),
    ).toBe("# Shared from .agents\n");
    expect(await snapshotDirectoryContents(sourceDir)).toEqual(sourceBefore);

    // Distinct error messages for missing source root, symlinked source root, and overlap.
    const missingDir = join(fakeHome, "no-such-zcode");
    await expect(engine.scanZCodeSource({ sourceDir: missingDir })).rejects.toThrow(
      new RegExp(`does not exist.*${missingDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
    );

    const symlinkSource = join(fakeHome, "symlink-zcode");
    await symlink(sourceDir, symlinkSource, process.platform === "win32" ? "junction" : undefined);
    await expect(engine.scanZCodeSource({ sourceDir: symlinkSource })).rejects.toThrow(
      new RegExp(`symbolic link.*${symlinkSource.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
    );

    const emptyHome = await makeTempDir("harnex-empty-home-");
    const emptyHomeEngine = createZCodeMigrationEngine({
      getTargetPaths: () => createDataPathsFromRoot(targetDir),
      targetCredentialService: createFakeCredentialService(),
      getDefaultUserHomeDir: () => emptyHome,
    });
    await expect(emptyHomeEngine.scanZCodeSource({})).rejects.toThrow(/does not exist/i);

    const symlinkHome = await makeTempDir("harnex-sym-home-");
    await symlink(
      sourceDir,
      join(symlinkHome, ".zcode"),
      process.platform === "win32" ? "junction" : undefined,
    );
    const symlinkHomeEngine = createZCodeMigrationEngine({
      getTargetPaths: () => createDataPathsFromRoot(targetDir),
      targetCredentialService: createFakeCredentialService(),
      getDefaultUserHomeDir: () => symlinkHome,
    });
    await expect(symlinkHomeEngine.scanZCodeSource({})).rejects.toThrow(/symbolic link/i);

    await expect(engine.scanZCodeSource({ sourceDir: targetDir })).rejects.toThrow(
      /overlaps with Harnex data directory/i,
    );
  });
});
