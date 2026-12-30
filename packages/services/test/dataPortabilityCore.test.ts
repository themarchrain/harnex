import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { crc32, deflateRawSync } from "node:zlib";
import { decodeProviderConfigFile } from "@zcode/provider-node";
import {
  BACKUP_INVALID_ARCHIVE,
  BACKUP_INVALID_PASSWORD,
  BACKUP_PASSWORD_REQUIRED,
  DATA_PORTABILITY_UNSAFE_PATH,
  normalizeDataPortabilitySelection,
} from "@zcode/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BACKUP_ENVELOPE_MAGIC,
  CLI_DB_EXCLUDED_TABLES,
  CLI_DB_MERGE_OPTIONS,
  TASKS_INDEX_MERGE_OPTIONS,
  applyCliConfigMerge,
  applyDirectoryAssetsMerge,
  applySessionsDualDbMerge,
  applySqliteMerge,
  collectPortableAssetEntries,
  createConsistentSqliteSnapshot,
  createDataPathsFromRoot,
  createPreImportLocalSnapshot,
  decryptArchiveBuffer,
  encryptArchiveBuffer,
  extractZipEntriesSafe,
  inspectZipEntries,
  isEncryptedArchiveEnvelope,
  isPortableProviderApiKeyCredentialKey,
  mergeProviderConfigObjects,
  mergeSettingsObject,
  packEntriesToZipBuffer,
  packEntriesToZipFile,
  previewCliConfigMerge,
  previewDirectoryAssetsMerge,
  previewProviderConfigMerge,
  previewSettingsMerge,
  previewSqliteMerge,
  readZipEntryBuffer,
  sanitizeSettingsObject,
} from "../src/data-portability/node.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix = "harnex-portability-test-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    // Ensure read-only test directories can be deleted cleanly.
    await chmod(dir, 0o700).catch(() => undefined);
    await chmod(join(dir, "ro-source"), 0o700).catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
  }
});

interface RawZipEntrySpec {
  name: string;
  data: Buffer;
  mode?: number;
  versionMadeBy?: number;
  compress?: boolean;
  declaredUncompressedSize?: number;
}

/**
 * 构造原始 ZIP 二进制载荷，用于验证路径穿越、绝对路径、盘符、空字节、符号链接
 * 以及伪造解压大小的压缩炸弹拦截。
 */
function buildRawZip(entries: readonly RawZipEntrySpec[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf-8");
    const checksum = crc32(entry.data) >>> 0;
    const compress = Boolean(entry.compress);
    const payload = compress ? deflateRawSync(entry.data) : entry.data;
    const method = compress ? 8 : 0;
    const uncompressedSize = entry.declaredUncompressedSize ?? entry.data.byteLength;
    const versionMadeBy = entry.versionMadeBy ?? (3 << 8) | 20;
    const externalAttrs = ((entry.mode ?? 0o100644) << 16) >>> 0;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.byteLength, 18);
    localHeader.writeUInt32LE(uncompressedSize, 22);
    localHeader.writeUInt16LE(nameBuf.byteLength, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(versionMadeBy, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.byteLength, 20);
    centralHeader.writeUInt32LE(uncompressedSize, 24);
    centralHeader.writeUInt16LE(nameBuf.byteLength, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(externalAttrs, 38);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBuf, payload);
    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.byteLength + nameBuf.byteLength + payload.byteLength;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.byteLength, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function initTasksIndexDb(
  dbPath: string,
  options?: { includeExtraTargetColumn?: boolean; includePurgeTable?: boolean },
): DatabaseSync {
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
      name TEXT NOT NULL
    );
    CREATE TABLE project_roots (
      project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
      root_path TEXT NOT NULL,
      PRIMARY KEY (project_id, root_path)
    );
    CREATE TABLE task_groups (
      group_id TEXT PRIMARY KEY,
      title TEXT NOT NULL
    );
    CREATE TABLE tasks (
      workspace_key TEXT NOT NULL,
      task_id TEXT NOT NULL,
      title TEXT NOT NULL
      ${options?.includeExtraTargetColumn ? ", extra_target_note TEXT DEFAULT 'local-default'" : ""},
      PRIMARY KEY (workspace_key, task_id)
    );
    CREATE TABLE task_group_members (
      group_id TEXT NOT NULL REFERENCES task_groups(group_id) ON DELETE CASCADE,
      workspace_key TEXT NOT NULL,
      task_id TEXT NOT NULL,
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
    CREATE TABLE schema_migration (
      id TEXT PRIMARY KEY,
      checksum TEXT NOT NULL
    );
  `);
  if (options?.includePurgeTable) {
    db.exec(`
      CREATE TABLE task_purge (
        workspace_key TEXT NOT NULL,
        task_id TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('pending', 'deleted')),
        PRIMARY KEY (workspace_key, task_id)
      );
      CREATE TRIGGER task_purge_insert_guard BEFORE INSERT ON tasks
      WHEN EXISTS(SELECT 1 FROM task_purge WHERE workspace_key=new.workspace_key AND task_id=new.task_id AND state='deleted')
      BEGIN SELECT RAISE(ABORT, 'task.permanently-deleted'); END;
    `);
  }
  return db;
}

function initCliDb(
  dbPath: string,
  options?: { includeLegacySourceColumn?: boolean },
): DatabaseSync {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE session (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL
      ${options?.includeLegacySourceColumn ? ", legacy_only_col TEXT" : ""}
    );
    CREATE TABLE message (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
      data TEXT NOT NULL
    );
    CREATE TABLE part (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL REFERENCES message(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL,
      data TEXT NOT NULL
    );
    CREATE TABLE todo (
      session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      content TEXT NOT NULL,
      PRIMARY KEY (session_id, position)
    );
    CREATE TABLE schema_migration (
      id TEXT PRIMARY KEY,
      checksum TEXT NOT NULL
    );
  `);
  return db;
}

describe("data portability shared selection normalization", () => {
  it("forces includeApiKeys to false when providers is unchecked", () => {
    expect(
      normalizeDataPortabilitySelection({
        sessions: true,
        settings: false,
        providers: false,
        includeApiKeys: true,
        agentAssets: true,
        memories: false,
      }),
    ).toEqual({
      sessions: true,
      settings: false,
      providers: false,
      includeApiKeys: false,
      agentAssets: true,
      memories: false,
    });
  });
});

describe("archiveCrypto", () => {
  it("round-trips encrypted payload and detects magic header", () => {
    const plain = Buffer.from("synthetic-zip-payload-1234567890", "utf-8");
    const envelope = encryptArchiveBuffer(plain, "s3cr3t-pass!");
    expect(isEncryptedArchiveEnvelope(envelope)).toBe(true);
    expect(envelope.subarray(0, BACKUP_ENVELOPE_MAGIC.byteLength)).toEqual(BACKUP_ENVELOPE_MAGIC);
    expect(isEncryptedArchiveEnvelope(plain)).toBe(false);
    expect(decryptArchiveBuffer(envelope, "s3cr3t-pass!")).toEqual(plain);
  });

  it("rejects short password, wrong password, invalid archive, and tampered bytes", () => {
    const plain = Buffer.from("payload", "utf-8");
    expect(() => encryptArchiveBuffer(plain, "short7")).toThrowError(
      expect.objectContaining({ code: BACKUP_PASSWORD_REQUIRED }),
    );
    expect(() => encryptArchiveBuffer(plain, "        ")).toThrowError(
      expect.objectContaining({ code: BACKUP_PASSWORD_REQUIRED }),
    );

    const envelope = encryptArchiveBuffer(plain, "correct-horse");
    expect(() => decryptArchiveBuffer(envelope, "1234567")).toThrowError(
      expect.objectContaining({ code: BACKUP_PASSWORD_REQUIRED }),
    );
    expect(() => decryptArchiveBuffer(envelope, "wrong-password")).toThrowError(
      expect.objectContaining({ code: BACKUP_INVALID_PASSWORD }),
    );

    // Tamper header (salt/iv bound by AAD), authTag, and ciphertext.
    const tamperedHeader = Buffer.from(envelope);
    tamperedHeader[BACKUP_ENVELOPE_MAGIC.byteLength] ^= 0xff;
    expect(() => decryptArchiveBuffer(tamperedHeader, "correct-horse")).toThrowError(
      expect.objectContaining({ code: BACKUP_INVALID_PASSWORD }),
    );

    const tamperedTag = Buffer.from(envelope);
    tamperedTag[BACKUP_ENVELOPE_MAGIC.byteLength + 32 + 12] ^= 0x01;
    expect(() => decryptArchiveBuffer(tamperedTag, "correct-horse")).toThrowError(
      expect.objectContaining({ code: BACKUP_INVALID_PASSWORD }),
    );

    const tamperedCipher = Buffer.from(envelope);
    tamperedCipher[tamperedCipher.byteLength - 1] ^= 0x01;
    expect(() => decryptArchiveBuffer(tamperedCipher, "correct-horse")).toThrowError(
      expect.objectContaining({ code: BACKUP_INVALID_PASSWORD }),
    );

    expect(() => decryptArchiveBuffer(Buffer.from("not-an-archive"), "correct-horse")).toThrowError(
      expect.objectContaining({ code: BACKUP_INVALID_ARCHIVE }),
    );
    expect(() =>
      decryptArchiveBuffer(
        BACKUP_ENVELOPE_MAGIC.subarray(0, BACKUP_ENVELOPE_MAGIC.byteLength),
        "correct-horse",
      ),
    ).toThrowError(expect.objectContaining({ code: BACKUP_INVALID_ARCHIVE }));
  });
});

describe("zipArchive", () => {
  it("packs and safely extracts multi-file archives via buffer and file", async () => {
    const root = await makeTempDir();
    const srcFile = join(root, "source.txt");
    await writeFile(srcFile, "from-disk-content", "utf-8");

    const zipPath = join(root, "archive.zip");
    await packEntriesToZipFile(
      [
        { archivePath: "manifest.json", content: JSON.stringify({ formatVersion: 1 }) },
        { archivePath: "nested/source.txt", filePath: srcFile },
      ],
      zipPath,
    );

    const entries = await inspectZipEntries(zipPath);
    expect(entries.map((item) => item.path)).toEqual(["manifest.json", "nested/source.txt"]);
    const manifestBuf = await readZipEntryBuffer(zipPath, "manifest.json");
    expect(manifestBuf?.toString("utf-8")).toBe(JSON.stringify({ formatVersion: 1 }));

    const extractDir = join(root, "extracted");
    const result = await extractZipEntriesSafe(zipPath, extractDir);
    expect(result.fileCount).toBe(2);
    expect(await readFile(join(extractDir, "nested", "source.txt"), "utf-8")).toBe(
      "from-disk-content",
    );

    const zipBuffer = await packEntriesToZipBuffer([{ archivePath: "a/b.txt", content: "ok" }]);
    const bufExtractDir = join(root, "extracted-buf");
    await extractZipEntriesSafe(zipBuffer, bufExtractDir);
    expect(await readFile(join(bufExtractDir, "a", "b.txt"), "utf-8")).toBe("ok");
  });

  it("rejects zip-slip, absolute paths, drive prefixes, null bytes, symlinks, and over-limit bombs", async () => {
    const root = await makeTempDir();
    const outDir = join(root, "out");

    const unsafePayloads = [
      buildRawZip([{ name: "../escape.txt", data: Buffer.from("x") }]),
      buildRawZip([{ name: "/etc/passwd", data: Buffer.from("x") }]),
      buildRawZip([{ name: "C:/Windows/win.ini", data: Buffer.from("x") }]),
      buildRawZip([{ name: "dir\\escape.txt", data: Buffer.from("x") }]),
      buildRawZip([{ name: "bad\0name.txt", data: Buffer.from("x") }]),
      buildRawZip([
        {
          name: "evil-link",
          data: Buffer.from("/etc/hosts"),
          mode: 0o120777,
          versionMadeBy: (3 << 8) | 20,
        },
      ]),
    ];

    for (const payload of unsafePayloads) {
      await expect(extractZipEntriesSafe(payload, outDir)).rejects.toMatchObject({
        code: DATA_PORTABILITY_UNSAFE_PATH,
      });
    }

    // Forged header uncompressedSize smaller than real deflated payload.
    const bigPayload = Buffer.alloc(4096, 0x41);
    const bombZip = buildRawZip([
      {
        name: "bomb.txt",
        data: bigPayload,
        compress: true,
        declaredUncompressedSize: 1,
      },
    ]);
    await expect(
      extractZipEntriesSafe(bombZip, outDir, { maxTotalBytes: 256, maxSingleFileBytes: 256 }),
    ).rejects.toMatchObject({ code: BACKUP_INVALID_ARCHIVE });

    const manyEntriesZip = buildRawZip([
      { name: "f1.txt", data: Buffer.from("1") },
      { name: "f2.txt", data: Buffer.from("2") },
      { name: "f3.txt", data: Buffer.from("3") },
    ]);
    await expect(
      extractZipEntriesSafe(manyEntriesZip, outDir, { maxEntries: 2 }),
    ).rejects.toMatchObject({ code: BACKUP_INVALID_ARCHIVE });
  });

  it("preserves an existing output archive when packEntriesToZipFile fails", async () => {
    const root = await makeTempDir();
    const targetZip = join(root, "existing.zip");
    await writeFile(targetZip, "previous-backup-content", "utf-8");

    await expect(
      packEntriesToZipFile([{ archivePath: "../escape.txt", content: "secret" }], targetZip),
    ).rejects.toMatchObject({ code: DATA_PORTABILITY_UNSAFE_PATH });

    expect(await readFile(targetZip, "utf-8")).toBe("previous-backup-content");

    const missingSource = join(root, "missing-source.txt");
    await expect(
      packEntriesToZipFile([{ archivePath: "missing.txt", filePath: missingSource }], targetZip),
    ).rejects.toMatchObject({ code: "ENOENT" });

    expect(await readFile(targetZip, "utf-8")).toBe("previous-backup-content");
  });

  it("enforces maxEntries, maxSingleFileBytes, and maxTotalBytes when packing zips", async () => {
    const root = await makeTempDir();
    const targetZip = join(root, "existing-limit.zip");
    const bigDiskFile = join(root, "oversized.bin");
    await writeFile(targetZip, "keep-previous-archive", "utf-8");
    await writeFile(bigDiskFile, Buffer.alloc(64, 0x42));

    await expect(
      packEntriesToZipFile(
        [
          { archivePath: "a.txt", content: "1" },
          { archivePath: "b.txt", content: "2" },
        ],
        targetZip,
        { maxEntries: 1 },
      ),
    ).rejects.toMatchObject({ code: BACKUP_INVALID_ARCHIVE });
    await expect(
      packEntriesToZipFile([{ archivePath: "disk.bin", filePath: bigDiskFile }], targetZip, {
        maxSingleFileBytes: 32,
      }),
    ).rejects.toMatchObject({ code: BACKUP_INVALID_ARCHIVE });
    await expect(
      packEntriesToZipFile([{ archivePath: "mem.txt", content: "0123456789abcdef" }], targetZip, {
        maxSingleFileBytes: 8,
      }),
    ).rejects.toMatchObject({ code: BACKUP_INVALID_ARCHIVE });
    await expect(
      packEntriesToZipFile(
        [
          { archivePath: "a.txt", content: "123456" },
          { archivePath: "b.txt", content: "789012" },
        ],
        targetZip,
        { maxTotalBytes: 10 },
      ),
    ).rejects.toMatchObject({ code: BACKUP_INVALID_ARCHIVE });
    expect(await readFile(targetZip, "utf-8")).toBe("keep-previous-archive");

    await expect(
      packEntriesToZipBuffer(
        [
          { archivePath: "a.txt", content: "1" },
          { archivePath: "b.txt", content: "2" },
        ],
        { maxEntries: 1 },
      ),
    ).rejects.toMatchObject({ code: BACKUP_INVALID_ARCHIVE });
    await expect(
      packEntriesToZipBuffer([{ archivePath: "mem.txt", content: "0123456789" }], {
        maxSingleFileBytes: 4,
      }),
    ).rejects.toMatchObject({ code: BACKUP_INVALID_ARCHIVE });
    await expect(
      packEntriesToZipBuffer(
        [
          { archivePath: "a.txt", content: "123456" },
          { archivePath: "b.txt", content: "789012" },
        ],
        { maxTotalBytes: 10 },
      ),
    ).rejects.toMatchObject({ code: BACKUP_INVALID_ARCHIVE });
  });

  it("packs already-resolved symlink entity paths as regular files while rejecting raw symlinks", async () => {
    const root = await makeTempDir();
    const realFile = join(root, "real-entity.md");
    await writeFile(realFile, "entity-body", "utf-8");
    const linkTarget = join(root, "linked-dir");
    await mkdir(linkTarget, { recursive: true });
    await writeFile(join(linkTarget, "SKILL.md"), "linked-skill-body", "utf-8");

    const rawLink = join(root, "raw-link");
    if (process.platform === "win32") {
      await symlink(linkTarget, rawLink, "junction");
    } else {
      await symlink(realFile, rawLink);
    }

    await expect(
      packEntriesToZipBuffer([{ archivePath: "raw-link", filePath: rawLink }]),
    ).rejects.toMatchObject({ code: DATA_PORTABILITY_UNSAFE_PATH });

    const resolvedReal = await realpath(realFile);
    const zipPath = join(root, "resolved-entity.zip");
    await packEntriesToZipFile(
      [{ archivePath: "skills/demo/SKILL.md", filePath: resolvedReal }],
      zipPath,
    );
    const entries = await inspectZipEntries(zipPath);
    expect(entries).toHaveLength(1);
    expect((entries[0]!.mode & 0o170000) === 0o120000).toBe(false);
    expect((entries[0]!.mode & 0o170000) === 0o100000).toBe(true);
    expect((await readZipEntryBuffer(zipPath, "skills/demo/SKILL.md"))?.toString("utf-8")).toBe(
      "entity-body",
    );
  });
});

describe("sqliteMerge", () => {
  it("snapshots WAL databases from writable and read-only directories without mutating source", async () => {
    const root = await makeTempDir();
    const roDir = join(root, "ro-source");
    await mkdir(roDir, { recursive: true });
    const sourcePath = join(roDir, "tasks-index.sqlite");
    const db = initTasksIndexDb(sourcePath);
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA wal_autocheckpoint = 0;");
    db.prepare("INSERT INTO hosts (host_id, kind) VALUES (?, ?)").run("h1", "local");
    db.prepare("INSERT INTO projects (project_id, host_id, name) VALUES (?, ?, ?)").run(
      "p1",
      "h1",
      "Project One",
    );
    db.prepare("INSERT INTO tasks (workspace_key, task_id, title) VALUES (?, ?, ?)").run(
      "/ws/1",
      "t-wal",
      "WAL Task",
    );
    // Keep WAL file active without closing/checkpointing yet.
    const beforeMainStat = await stat(sourcePath);
    const snapshotWritable = join(root, "snap-writable.sqlite");
    await createConsistentSqliteSnapshot(sourcePath, snapshotWritable);
    db.close();

    // Test read-only directory fallback with sidecar WAL present.
    const roDb = new DatabaseSync(sourcePath);
    roDb.exec("PRAGMA wal_autocheckpoint = 0;");
    roDb
      .prepare("INSERT INTO tasks (workspace_key, task_id, title) VALUES (?, ?, ?)")
      .run("/ws/1", "t-ro", "RO WAL Task");
    // Leave the WAL file in place while making the source directory read-only.
    await chmod(roDir, 0o555);
    const snapshotRo = join(root, "snap-ro.sqlite");
    try {
      await createConsistentSqliteSnapshot(sourcePath, snapshotRo);
    } finally {
      roDb.close();
      await chmod(roDir, 0o700);
    }

    const checkWritable = new DatabaseSync(snapshotWritable, { readOnly: true });
    expect(checkWritable.prepare("SELECT task_id FROM tasks ORDER BY task_id").all()).toEqual([
      { task_id: "t-wal" },
    ]);
    checkWritable.close();

    const checkRo = new DatabaseSync(snapshotRo, { readOnly: true });
    expect(checkRo.prepare("SELECT task_id FROM tasks ORDER BY task_id").all()).toEqual([
      { task_id: "t-ro" },
      { task_id: "t-wal" },
    ]);
    checkRo.close();

    const afterMainStat = await stat(sourcePath);
    expect(afterMainStat.size).toBe(beforeMainStat.size);
  });

  it("merges tasks-index.sqlite with FK order, column intersection, purge guard, idempotency, and zero-write dry run", async () => {
    const root = await makeTempDir();
    const sourcePath = join(root, "src-tasks.sqlite");
    const targetPath = join(root, "dst-tasks.sqlite");

    const src = initTasksIndexDb(sourcePath);
    src.prepare("INSERT INTO hosts (host_id, kind) VALUES (?, ?)").run("h1", "local");
    src
      .prepare("INSERT INTO projects (project_id, host_id, name) VALUES (?, ?, ?)")
      .run("p1", "h1", "Source Project");
    src
      .prepare("INSERT INTO project_roots (project_id, root_path) VALUES (?, ?)")
      .run("p1", "/ws/src");
    src.prepare("INSERT INTO task_groups (group_id, title) VALUES (?, ?)").run("g1", "Group 1");
    src
      .prepare("INSERT INTO tasks (workspace_key, task_id, title) VALUES (?, ?, ?)")
      .run("/ws/src", "t-shared", "Source Title Should Not Overwrite");
    src
      .prepare("INSERT INTO tasks (workspace_key, task_id, title) VALUES (?, ?, ?)")
      .run("/ws/src", "t-new", "New Source Task");
    src
      .prepare("INSERT INTO tasks (workspace_key, task_id, title) VALUES (?, ?, ?)")
      .run("/ws/src", "t-purged", "Purged Task Should Stay Deleted");
    src
      .prepare("INSERT INTO task_group_members (group_id, workspace_key, task_id) VALUES (?, ?, ?)")
      .run("g1", "/ws/src", "t-new");
    src
      .prepare("INSERT INTO off_peak_tasks (off_peak_task_id, title) VALUES (?, ?)")
      .run("op-1", "Skip Me");
    src
      .prepare("INSERT INTO tasks_schema_migration (id, checksum) VALUES (?, ?)")
      .run("0001", "src-checksum");
    src
      .prepare("INSERT INTO schema_migration (id, checksum) VALUES (?, ?)")
      .run("0001", "src-schema");
    src.close();

    const dst = initTasksIndexDb(targetPath, {
      includeExtraTargetColumn: true,
      includePurgeTable: true,
    });
    dst
      .prepare("INSERT INTO tasks (workspace_key, task_id, title) VALUES (?, ?, ?)")
      .run("/ws/src", "t-shared", "Existing Local Title");
    dst
      .prepare("INSERT INTO tasks (workspace_key, task_id, title) VALUES (?, ?, ?)")
      .run("/ws/local", "t-local", "Local Only Task");
    dst
      .prepare("INSERT INTO task_purge (workspace_key, task_id, state) VALUES (?, ?, ?)")
      .run("/ws/src", "t-purged", "deleted");
    dst.close();

    const beforeBytes = await readFile(targetPath);
    const preview = await previewSqliteMerge(sourcePath, targetPath, TASKS_INDEX_MERGE_OPTIONS);
    const afterPreviewBytes = await readFile(targetPath);
    expect(afterPreviewBytes.equals(beforeBytes)).toBe(true);

    const tasksPreview = preview.tables.find((row) => row.table === "tasks");
    expect(tasksPreview).toEqual({
      table: "tasks",
      sourceRows: 3,
      willAdd: 1,
      willSkip: 2,
    });
    expect(preview.tables.some((row) => row.table === "off_peak_tasks")).toBe(false);
    expect(preview.tables.some((row) => row.table === "tasks_schema_migration")).toBe(false);
    expect(preview.tables.some((row) => row.table === "schema_migration")).toBe(false);

    const firstApply = await applySqliteMerge(sourcePath, targetPath, TASKS_INDEX_MERGE_OPTIONS);
    expect(firstApply.tables.find((row) => row.table === "tasks")?.willAdd).toBe(1);
    expect(firstApply.tables.find((row) => row.table === "tasks")?.willSkip).toBe(2);

    // Repeating the merge must be strictly idempotent.
    const secondApply = await applySqliteMerge(sourcePath, targetPath, TASKS_INDEX_MERGE_OPTIONS);
    expect(secondApply.totalWillAdd).toBe(0);

    const verify = new DatabaseSync(targetPath, { readOnly: true });
    expect(
      verify.prepare("SELECT task_id, title, extra_target_note FROM tasks ORDER BY task_id").all(),
    ).toEqual([
      { task_id: "t-local", title: "Local Only Task", extra_target_note: "local-default" },
      { task_id: "t-new", title: "New Source Task", extra_target_note: "local-default" },
      {
        task_id: "t-shared",
        title: "Existing Local Title",
        extra_target_note: "local-default",
      },
    ]);
    expect(verify.prepare("SELECT COUNT(*) AS count FROM off_peak_tasks").get()).toEqual({
      count: 0,
    });
    expect(verify.prepare("SELECT COUNT(*) AS count FROM tasks_schema_migration").get()).toEqual({
      count: 0,
    });
    verify.close();
  });

  it("merges cli/db/db.sqlite with FK order and column differences while skipping schema_migration", async () => {
    const root = await makeTempDir();
    const sourcePath = join(root, "src-cli.sqlite");
    const targetPath = join(root, "dst-cli.sqlite");

    const src = initCliDb(sourcePath, { includeLegacySourceColumn: true });
    src
      .prepare("INSERT INTO session (id, project_id, title, legacy_only_col) VALUES (?, ?, ?, ?)")
      .run("s1", "proj", "Shared Source", "legacy");
    src
      .prepare("INSERT INTO session (id, project_id, title, legacy_only_col) VALUES (?, ?, ?, ?)")
      .run("s2", "proj", "New Session", "legacy");
    src
      .prepare("INSERT INTO message (id, session_id, data) VALUES (?, ?, ?)")
      .run("m1", "s2", "{}");
    src
      .prepare("INSERT INTO part (id, message_id, session_id, data) VALUES (?, ?, ?, ?)")
      .run("pt1", "m1", "s2", "{}");
    src
      .prepare("INSERT INTO todo (session_id, position, content) VALUES (?, ?, ?)")
      .run("s2", 0, "do thing");
    src.prepare("INSERT INTO schema_migration (id, checksum) VALUES (?, ?)").run("0001", "skip-me");
    src.close();

    const dst = initCliDb(targetPath);
    dst
      .prepare("INSERT INTO session (id, project_id, title) VALUES (?, ?, ?)")
      .run("s1", "proj", "Existing Local Session");
    dst.close();

    const preview = await previewSqliteMerge(sourcePath, targetPath, CLI_DB_MERGE_OPTIONS);
    expect(preview.tables.find((row) => row.table === "session")).toEqual({
      table: "session",
      sourceRows: 2,
      willAdd: 1,
      willSkip: 1,
    });

    const applied = await applySqliteMerge(sourcePath, targetPath, CLI_DB_MERGE_OPTIONS);
    expect(applied.totalWillAdd).toBe(4);
    expect(applied.tables.some((row) => row.table === "schema_migration")).toBe(false);

    const repeat = await applySqliteMerge(sourcePath, targetPath, CLI_DB_MERGE_OPTIONS);
    expect(repeat.totalWillAdd).toBe(0);

    const verify = new DatabaseSync(targetPath, { readOnly: true });
    expect(verify.prepare("SELECT id, title FROM session ORDER BY id").all()).toEqual([
      { id: "s1", title: "Existing Local Session" },
      { id: "s2", title: "New Session" },
    ]);
    expect(verify.prepare("SELECT COUNT(*) AS count FROM schema_migration").get()).toEqual({
      count: 0,
    });
    verify.close();
  });

  it("copies full DDL and migration ledgers when initializing a brand-new database while keeping excluded tables empty", async () => {
    const root = await makeTempDir();
    const sourcePath = join(root, "src-fresh-tasks.sqlite");
    const targetPath = join(root, "new-dir", "dst-fresh-tasks.sqlite");

    const src = initTasksIndexDb(sourcePath, { includePurgeTable: true });
    src.prepare("INSERT INTO hosts (host_id, kind) VALUES (?, ?)").run("h1", "local");
    src
      .prepare("INSERT INTO projects (project_id, host_id, name) VALUES (?, ?, ?)")
      .run("p1", "h1", "Fresh Project");
    src
      .prepare("INSERT INTO tasks (workspace_key, task_id, title) VALUES (?, ?, ?)")
      .run("/ws/fresh", "t1", "Fresh Task");
    src
      .prepare("INSERT INTO off_peak_tasks (off_peak_task_id, title) VALUES (?, ?)")
      .run("op-1", "Do Not Copy");
    src
      .prepare("INSERT INTO task_purge (workspace_key, task_id, state) VALUES (?, ?, ?)")
      .run("/ws/fresh", "t-del", "deleted");
    src
      .prepare("INSERT INTO tasks_schema_migration (id, checksum) VALUES (?, ?)")
      .run("0001_init", "chk-tasks");
    src
      .prepare("INSERT INTO schema_migration (id, checksum) VALUES (?, ?)")
      .run("0001_cli", "chk-schema");
    src.close();

    const applied = await applySqliteMerge(sourcePath, targetPath, TASKS_INDEX_MERGE_OPTIONS);
    expect(applied.tables.find((row) => row.table === "tasks")?.willAdd).toBe(1);
    expect(applied.tables.some((row) => row.table === "off_peak_tasks")).toBe(false);
    expect(applied.tables.some((row) => row.table === "tasks_schema_migration")).toBe(false);

    const verify = new DatabaseSync(targetPath, { readOnly: true });
    expect(verify.prepare("SELECT id, checksum FROM tasks_schema_migration").all()).toEqual([
      { id: "0001_init", checksum: "chk-tasks" },
    ]);
    expect(verify.prepare("SELECT id, checksum FROM schema_migration").all()).toEqual([
      { id: "0001_cli", checksum: "chk-schema" },
    ]);
    expect(
      verify
        .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = ?")
        .get("task_purge_insert_guard"),
    ).toEqual({ name: "task_purge_insert_guard" });
    expect(verify.prepare("SELECT COUNT(*) AS count FROM off_peak_tasks").get()).toEqual({
      count: 0,
    });
    expect(verify.prepare("SELECT COUNT(*) AS count FROM task_purge").get()).toEqual({
      count: 0,
    });
    expect(verify.prepare("SELECT task_id FROM tasks").all()).toEqual([{ task_id: "t1" }]);
    verify.close();
  });

  it("remaps active same-name projects in isolated temp snapshot without orphan rows or mutating source", async () => {
    const root = await makeTempDir();
    const sourcePath = join(root, "src-proj-conflict.sqlite");
    const targetPath = join(root, "dst-proj-conflict.sqlite");

    const createProjectConflictSchema = (dbPath: string): DatabaseSync => {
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
        CREATE UNIQUE INDEX idx_projects_host_name ON projects(host_id, name) WHERE deleted = 0;
        CREATE TABLE project_roots (
          project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
          root_path TEXT NOT NULL,
          PRIMARY KEY (project_id, root_path)
        );
        CREATE TABLE tasks (
          workspace_key TEXT NOT NULL,
          task_id TEXT NOT NULL,
          project_id TEXT,
          title TEXT NOT NULL,
          PRIMARY KEY (workspace_key, task_id)
        );
        CREATE TABLE automations (
          automation_id TEXT PRIMARY KEY,
          project_id TEXT,
          title TEXT NOT NULL
        );
      `);
      return db;
    };

    const src = createProjectConflictSchema(sourcePath);
    src.prepare("INSERT INTO hosts (host_id, kind) VALUES (?, ?)").run("h-local", "local");
    src
      .prepare("INSERT INTO projects (project_id, host_id, name, deleted) VALUES (?, ?, ?, 0)")
      .run("p-src", "h-local", "SharedApp");
    src
      .prepare("INSERT INTO project_roots (project_id, root_path) VALUES (?, ?)")
      .run("p-src", "/repo/shared");
    src
      .prepare("INSERT INTO project_roots (project_id, root_path) VALUES (?, ?)")
      .run("p-src", "/repo/extra");
    src
      .prepare("INSERT INTO tasks (workspace_key, task_id, project_id, title) VALUES (?, ?, ?, ?)")
      .run("/repo/shared", "t-src", "p-src", "Source Task");
    src
      .prepare("INSERT INTO automations (automation_id, project_id, title) VALUES (?, ?, ?)")
      .run("a-src", "p-src", "Source Automation");
    src.close();

    const dst = createProjectConflictSchema(targetPath);
    dst.prepare("INSERT INTO hosts (host_id, kind) VALUES (?, ?)").run("h-local", "local");
    dst
      .prepare("INSERT INTO projects (project_id, host_id, name, deleted) VALUES (?, ?, ?, 0)")
      .run("p-tgt", "h-local", "SharedApp");
    dst
      .prepare("INSERT INTO project_roots (project_id, root_path) VALUES (?, ?)")
      .run("p-tgt", "/repo/shared");
    dst.close();

    const sourceBytesBefore = await readFile(sourcePath);
    const preview = await previewSqliteMerge(sourcePath, targetPath, TASKS_INDEX_MERGE_OPTIONS);
    expect(preview.tables.find((row) => row.table === "projects")).toEqual({
      table: "projects",
      sourceRows: 1,
      willAdd: 0,
      willSkip: 1,
    });
    expect(preview.tables.find((row) => row.table === "project_roots")).toEqual({
      table: "project_roots",
      sourceRows: 2,
      willAdd: 1,
      willSkip: 1,
    });
    expect(preview.tables.find((row) => row.table === "tasks")).toEqual({
      table: "tasks",
      sourceRows: 1,
      willAdd: 1,
      willSkip: 0,
    });

    const applied = await applySqliteMerge(sourcePath, targetPath, TASKS_INDEX_MERGE_OPTIONS);
    expect(applied.tables.find((row) => row.table === "projects")).toEqual({
      table: "projects",
      sourceRows: 1,
      willAdd: 0,
      willSkip: 1,
    });
    expect(applied.tables.find((row) => row.table === "project_roots")).toEqual({
      table: "project_roots",
      sourceRows: 2,
      willAdd: 1,
      willSkip: 1,
    });
    expect(applied.tables.find((row) => row.table === "tasks")).toEqual({
      table: "tasks",
      sourceRows: 1,
      willAdd: 1,
      willSkip: 0,
    });

    const sourceBytesAfter = await readFile(sourcePath);
    expect(sourceBytesAfter.equals(sourceBytesBefore)).toBe(true);

    const verify = new DatabaseSync(targetPath, { readOnly: true });
    expect(verify.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(verify.prepare("SELECT project_id, name FROM projects").all()).toEqual([
      { project_id: "p-tgt", name: "SharedApp" },
    ]);
    expect(
      verify.prepare("SELECT project_id, root_path FROM project_roots ORDER BY root_path").all(),
    ).toEqual([
      { project_id: "p-tgt", root_path: "/repo/extra" },
      { project_id: "p-tgt", root_path: "/repo/shared" },
    ]);
    expect(verify.prepare("SELECT task_id, project_id FROM tasks").all()).toEqual([
      { task_id: "t-src", project_id: "p-tgt" },
    ]);
    expect(verify.prepare("SELECT automation_id, project_id FROM automations").all()).toEqual([
      { automation_id: "a-src", project_id: "p-tgt" },
    ]);
    verify.close();
  });

  it("preserves target unique is_primary root and appends source root positions on same-name project remap", async () => {
    const root = await makeTempDir();
    const sourcePath = join(root, "src-primary-roots.sqlite");
    const targetPath = join(root, "dst-primary-roots.sqlite");

    const initSchema = (dbPath: string): DatabaseSync => {
      const db = new DatabaseSync(dbPath);
      db.exec(`
        PRAGMA foreign_keys = ON;
        CREATE TABLE hosts (host_id TEXT PRIMARY KEY, kind TEXT NOT NULL);
        CREATE TABLE projects (
          project_id TEXT PRIMARY KEY,
          host_id TEXT NOT NULL REFERENCES hosts(host_id),
          name TEXT NOT NULL,
          deleted INTEGER NOT NULL DEFAULT 0
        );
        CREATE UNIQUE INDEX idx_projects_host_name ON projects(host_id, name) WHERE deleted = 0;
        CREATE TABLE project_roots (
          project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
          root_path TEXT NOT NULL,
          position INTEGER NOT NULL,
          is_primary INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (project_id, root_path)
        );
      `);
      return db;
    };

    const src = initSchema(sourcePath);
    src.prepare("INSERT INTO hosts (host_id, kind) VALUES ('h-local', 'local')").run();
    src
      .prepare(
        "INSERT INTO projects (project_id, host_id, name, deleted) VALUES ('p-src', 'h-local', 'DemoApp', 0)",
      )
      .run();
    src
      .prepare(
        "INSERT INTO project_roots (project_id, root_path, position, is_primary) VALUES (?, ?, ?, ?)",
      )
      .run("p-src", "/alpha", 0, 1);
    src
      .prepare(
        "INSERT INTO project_roots (project_id, root_path, position, is_primary) VALUES (?, ?, ?, ?)",
      )
      .run("p-src", "/beta", 1, 0);
    src.close();

    const dst = initSchema(targetPath);
    dst.prepare("INSERT INTO hosts (host_id, kind) VALUES ('h-local', 'local')").run();
    dst
      .prepare(
        "INSERT INTO projects (project_id, host_id, name, deleted) VALUES ('p-tgt', 'h-local', 'DemoApp', 0)",
      )
      .run();
    dst
      .prepare(
        "INSERT INTO project_roots (project_id, root_path, position, is_primary) VALUES (?, ?, ?, ?)",
      )
      .run("p-tgt", "/zulu", 0, 1);
    dst
      .prepare(
        "INSERT INTO project_roots (project_id, root_path, position, is_primary) VALUES (?, ?, ?, ?)",
      )
      .run("p-tgt", "/middle", 2, 0);
    dst.close();

    const srcBefore = await readFile(sourcePath);
    const preview = await previewSqliteMerge(sourcePath, targetPath, TASKS_INDEX_MERGE_OPTIONS);
    expect(preview.tables.find((row) => row.table === "project_roots")).toEqual({
      table: "project_roots",
      sourceRows: 2,
      willAdd: 2,
      willSkip: 0,
    });

    await applySqliteMerge(sourcePath, targetPath, TASKS_INDEX_MERGE_OPTIONS);
    expect((await readFile(sourcePath)).equals(srcBefore)).toBe(true);

    const verify = new DatabaseSync(targetPath, { readOnly: true });
    expect(
      verify
        .prepare(
          "SELECT root_path, position, is_primary FROM project_roots WHERE project_id = 'p-tgt' ORDER BY position, root_path",
        )
        .all(),
    ).toEqual([
      { root_path: "/zulu", position: 0, is_primary: 1 },
      { root_path: "/middle", position: 2, is_primary: 0 },
      { root_path: "/alpha", position: 3, is_primary: 0 },
      { root_path: "/beta", position: 4, is_primary: 0 },
    ]);
    verify.close();
  });

  it("excludes session_purge and session_runtime_presence and guards purged CLI sessions matching real triggers", async () => {
    expect(CLI_DB_EXCLUDED_TABLES.has("session_purge")).toBe(true);
    expect(CLI_DB_EXCLUDED_TABLES.has("session_runtime_presence")).toBe(true);

    const root = await makeTempDir();
    const sourcePath = join(root, "src-cli-purge.sqlite");
    const targetPath = join(root, "dst-cli-purge.sqlite");
    const freshTargetPath = join(root, "fresh-cli-purge.sqlite");

    const createFullCliSchema = (dbPath: string, withTriggers: boolean): DatabaseSync => {
      const db = new DatabaseSync(dbPath);
      db.exec(`
        PRAGMA foreign_keys = ON;
        CREATE TABLE session (
          id TEXT PRIMARY KEY,
          parent_id TEXT,
          project_id TEXT NOT NULL,
          title TEXT NOT NULL
        );
        CREATE TABLE message (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
          data TEXT NOT NULL
        );
        CREATE TABLE part (
          id TEXT PRIMARY KEY,
          message_id TEXT NOT NULL REFERENCES message(id) ON DELETE CASCADE,
          session_id TEXT NOT NULL,
          data TEXT NOT NULL
        );
        CREATE TABLE todo (
          session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
          position INTEGER NOT NULL,
          content TEXT NOT NULL,
          PRIMARY KEY (session_id, position)
        );
        CREATE TABLE model_usage (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          parent_session_id TEXT,
          tokens INTEGER NOT NULL
        );
        CREATE TABLE input_history (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          text TEXT NOT NULL
        );
        CREATE TABLE permission (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          rule TEXT NOT NULL
        );
        CREATE TABLE session_entry (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          data TEXT NOT NULL
        );
        CREATE TABLE session_input (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          payload TEXT NOT NULL
        );
        CREATE TABLE session_purge (
          session_id TEXT PRIMARY KEY,
          root_id TEXT NOT NULL,
          operation_id TEXT NOT NULL,
          retained_artifacts TEXT NOT NULL,
          workspace_path TEXT NOT NULL,
          workspace_identity TEXT,
          state TEXT NOT NULL CHECK(state IN ('deleting', 'deleted'))
        );
        CREATE TABLE session_runtime_presence (
          session_id TEXT NOT NULL,
          owner_id TEXT NOT NULL,
          process_id INTEGER NOT NULL,
          PRIMARY KEY (session_id, owner_id)
        );
        CREATE TABLE schema_migration (id TEXT PRIMARY KEY, checksum TEXT NOT NULL);
      `);
      if (withTriggers) {
        db.exec(`
          CREATE TRIGGER session_purge_insert_guard BEFORE INSERT ON session
          WHEN EXISTS(SELECT 1 FROM session_purge WHERE session_id=new.id)
          BEGIN SELECT RAISE(ABORT, 'session-data.deleting'); END;
          CREATE TRIGGER session_purge_child_guard BEFORE INSERT ON session
          WHEN EXISTS(SELECT 1 FROM session_purge WHERE session_id=new.parent_id)
          BEGIN SELECT RAISE(ABORT, 'session-data.deleting'); END;
          CREATE TRIGGER session_purge_runtime_guard BEFORE INSERT ON session_runtime_presence
          WHEN EXISTS(SELECT 1 FROM session_purge WHERE session_id=new.session_id)
          BEGIN SELECT RAISE(ABORT, 'session-data.deleting'); END;
        `);
        for (const table of [
          "message",
          "part",
          "session_input",
          "session_entry",
          "todo",
          "model_usage",
          "input_history",
        ]) {
          db.exec(`
            CREATE TRIGGER session_purge_${table}_insert BEFORE INSERT ON ${table}
            WHEN EXISTS(SELECT 1 FROM session_purge WHERE session_id=new.session_id)
            BEGIN SELECT RAISE(ABORT, 'session-data.deleting'); END;
          `);
        }
      }
      return db;
    };

    const src = createFullCliSchema(sourcePath, false);
    src
      .prepare("INSERT INTO session (id, parent_id, project_id, title) VALUES (?, ?, ?, ?)")
      .run("s-ok", null, "p1", "Valid Session");
    src
      .prepare("INSERT INTO session (id, parent_id, project_id, title) VALUES (?, ?, ?, ?)")
      .run("s-purged", null, "p1", "Purged Session");
    src
      .prepare("INSERT INTO session (id, parent_id, project_id, title) VALUES (?, ?, ?, ?)")
      .run("s-child", "s-purged", "p1", "Child Of Purged");
    src.prepare("INSERT INTO message (id, session_id, data) VALUES ('m-ok', 's-ok', '{}')").run();
    src
      .prepare("INSERT INTO message (id, session_id, data) VALUES ('m-purged', 's-purged', '{}')")
      .run();
    src
      .prepare(
        "INSERT INTO part (id, message_id, session_id, data) VALUES ('pt-ok', 'm-ok', 's-ok', '{}')",
      )
      .run();
    src
      .prepare(
        "INSERT INTO part (id, message_id, session_id, data) VALUES ('pt-purged', 'm-purged', 's-purged', '{}')",
      )
      .run();
    src
      .prepare("INSERT INTO todo (session_id, position, content) VALUES ('s-ok', 0, 'keep')")
      .run();
    src
      .prepare("INSERT INTO todo (session_id, position, content) VALUES ('s-purged', 0, 'skip')")
      .run();
    src
      .prepare(
        "INSERT INTO model_usage (id, session_id, parent_session_id, tokens) VALUES ('mu-ok', 's-ok', NULL, 10)",
      )
      .run();
    src
      .prepare(
        "INSERT INTO model_usage (id, session_id, parent_session_id, tokens) VALUES ('mu-purged', 's-purged', NULL, 20)",
      )
      .run();
    src
      .prepare(
        "INSERT INTO model_usage (id, session_id, parent_session_id, tokens) VALUES ('mu-parent-purged', 's-ok', 's-purged', 30)",
      )
      .run();
    src
      .prepare("INSERT INTO input_history (id, session_id, text) VALUES ('ih-ok', 's-ok', 'hi')")
      .run();
    src
      .prepare(
        "INSERT INTO input_history (id, session_id, text) VALUES ('ih-purged', 's-purged', 'bye')",
      )
      .run();
    src
      .prepare("INSERT INTO permission (id, session_id, rule) VALUES ('perm-ok', 's-ok', 'allow')")
      .run();
    src
      .prepare(
        "INSERT INTO permission (id, session_id, rule) VALUES ('perm-purged', 's-purged', 'deny')",
      )
      .run();
    src
      .prepare("INSERT INTO session_entry (id, session_id, data) VALUES ('se-ok', 's-ok', '{}')")
      .run();
    src
      .prepare(
        "INSERT INTO session_entry (id, session_id, data) VALUES ('se-purged', 's-purged', '{}')",
      )
      .run();
    src
      .prepare("INSERT INTO session_input (id, session_id, payload) VALUES ('si-ok', 's-ok', '{}')")
      .run();
    src
      .prepare(
        "INSERT INTO session_input (id, session_id, payload) VALUES ('si-purged', 's-purged', '{}')",
      )
      .run();
    src
      .prepare(
        "INSERT INTO session_purge (session_id, root_id, operation_id, retained_artifacts, workspace_path, state) VALUES ('s-src-purge', 's-src-purge', 'op-1', '[]', '/ws', 'deleted')",
      )
      .run();
    src
      .prepare(
        "INSERT INTO session_runtime_presence (session_id, owner_id, process_id) VALUES ('s-ok', 'owner-1', 123)",
      )
      .run();
    src.close();

    const dst = createFullCliSchema(targetPath, true);
    dst
      .prepare(
        "INSERT INTO session_purge (session_id, root_id, operation_id, retained_artifacts, workspace_path, state) VALUES ('s-purged', 's-purged', 'op-tgt', '[]', '/ws', 'deleted')",
      )
      .run();
    dst.close();

    const preview = await previewSqliteMerge(sourcePath, targetPath, CLI_DB_MERGE_OPTIONS);
    expect(preview.tables.some((row) => row.table === "session_purge")).toBe(false);
    expect(preview.tables.some((row) => row.table === "session_runtime_presence")).toBe(false);
    expect(preview.tables.find((row) => row.table === "session")).toEqual({
      table: "session",
      sourceRows: 3,
      willAdd: 1,
      willSkip: 2,
    });
    expect(preview.tables.find((row) => row.table === "model_usage")).toEqual({
      table: "model_usage",
      sourceRows: 3,
      willAdd: 1,
      willSkip: 2,
    });

    const applied = await applySqliteMerge(sourcePath, targetPath, CLI_DB_MERGE_OPTIONS);
    expect(applied.tables).toEqual(preview.tables);

    const verify = new DatabaseSync(targetPath, { readOnly: true });
    expect(verify.prepare("SELECT id FROM session ORDER BY id").all()).toEqual([{ id: "s-ok" }]);
    expect(verify.prepare("SELECT id FROM message ORDER BY id").all()).toEqual([{ id: "m-ok" }]);
    expect(verify.prepare("SELECT id FROM model_usage ORDER BY id").all()).toEqual([
      { id: "mu-ok" },
    ]);
    expect(verify.prepare("SELECT id FROM permission ORDER BY id").all()).toEqual([
      { id: "perm-ok" },
    ]);
    expect(verify.prepare("SELECT session_id FROM session_purge").all()).toEqual([
      { session_id: "s-purged" },
    ]);
    expect(verify.prepare("SELECT COUNT(*) AS count FROM session_runtime_presence").get()).toEqual({
      count: 0,
    });
    verify.close();

    await applySqliteMerge(sourcePath, freshTargetPath, CLI_DB_MERGE_OPTIONS);
    const freshVerify = new DatabaseSync(freshTargetPath, { readOnly: true });
    expect(freshVerify.prepare("SELECT COUNT(*) AS count FROM session_purge").get()).toEqual({
      count: 0,
    });
    expect(
      freshVerify.prepare("SELECT COUNT(*) AS count FROM session_runtime_presence").get(),
    ).toEqual({ count: 0 });
    freshVerify.close();
  });

  it("leaves target tasks-index.sqlite untouched when cli db merge fails in applySessionsDualDbMerge", async () => {
    const root = await makeTempDir();
    const srcTasksPath = join(root, "src-tasks.sqlite");
    const srcCliPath = join(root, "src-cli.sqlite");
    const existingTasksPath = join(root, "existing-tasks.sqlite");
    const missingTasksPath = join(root, "new-dir", "missing-tasks.sqlite");
    const failingCliPath = join(root, "failing-cli.sqlite");

    const srcTasks = initTasksIndexDb(srcTasksPath);
    srcTasks
      .prepare("INSERT INTO tasks (workspace_key, task_id, title) VALUES ('/ws', 't-new', 'New')")
      .run();
    srcTasks.close();

    const srcCli = initCliDb(srcCliPath);
    srcCli
      .prepare("INSERT INTO session (id, project_id, title) VALUES ('s-boom', 'p1', 'Boom')")
      .run();
    srcCli.close();

    const dstTasks = initTasksIndexDb(existingTasksPath);
    dstTasks
      .prepare(
        "INSERT INTO tasks (workspace_key, task_id, title) VALUES ('/ws', 't-orig', 'Original')",
      )
      .run();
    dstTasks.close();
    const beforeBytes = await readFile(existingTasksPath);

    const dstCli = initCliDb(failingCliPath);
    dstCli.exec(`
      CREATE TRIGGER fail_insert BEFORE INSERT ON session
      BEGIN SELECT RAISE(ABORT, 'simulated-cli-failure'); END;
    `);
    dstCli.close();

    await expect(
      applySessionsDualDbMerge({
        sourceTasksIndexPath: srcTasksPath,
        targetTasksIndexPath: existingTasksPath,
        sourceCliDbPath: srcCliPath,
        targetCliDbPath: failingCliPath,
      }),
    ).rejects.toThrow("simulated-cli-failure");

    expect((await readFile(existingTasksPath)).equals(beforeBytes)).toBe(true);
    const verifyExisting = new DatabaseSync(existingTasksPath, { readOnly: true });
    expect(verifyExisting.prepare("SELECT task_id FROM tasks").all()).toEqual([
      { task_id: "t-orig" },
    ]);
    verifyExisting.close();

    await expect(
      applySessionsDualDbMerge({
        sourceTasksIndexPath: srcTasksPath,
        targetTasksIndexPath: missingTasksPath,
        sourceCliDbPath: srcCliPath,
        targetCliDbPath: failingCliPath,
      }),
    ).rejects.toThrow("simulated-cli-failure");

    await expect(lstat(missingTasksPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(`${missingTasksPath}-wal`)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(`${missingTasksPath}-shm`)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("removes a newly created cli target after a deterministic failure and imports every row on retry", async () => {
    const root = await makeTempDir();
    const srcCli = join(root, "src", "cli", "db", "db.sqlite");
    const srcTasks = join(root, "src", "tasks-index.sqlite");
    const dstCli = join(root, "dst", "cli", "db", "db.sqlite");
    const dstTasks = join(root, "dst", "tasks-index.sqlite");

    await mkdir(dirname(srcCli), { recursive: true });
    const srcCliDb = initCliDb(srcCli);
    srcCliDb.exec(`
      INSERT INTO schema_migration (id, checksum) VALUES ('0001_init', 'abc');
      INSERT INTO session (id, project_id, title) VALUES ('s1', 'p1', 'Session 1');
      INSERT INTO message (id, session_id, data) VALUES ('m1', 's1', '{}');
      PRAGMA foreign_keys = OFF;
      INSERT INTO message (id, session_id, data) VALUES ('m2', 's-missing', '{}');
      PRAGMA foreign_keys = ON;
    `);
    srcCliDb.close();

    const srcTasksDb = initTasksIndexDb(srcTasks);
    srcTasksDb.exec(`
      INSERT INTO tasks (workspace_key, task_id, title) VALUES ('/ws', 't1', 'Task 1');
      INSERT INTO tasks (workspace_key, task_id, title) VALUES ('/ws', 't2', 'Task 2');
    `);
    srcTasksDb.close();

    const input = {
      sourceCliDbPath: srcCli,
      targetCliDbPath: dstCli,
      sourceTasksIndexPath: srcTasks,
      targetTasksIndexPath: dstTasks,
    };

    await expect(applySessionsDualDbMerge(input)).rejects.toThrow(/FOREIGN KEY constraint failed/);
    for (const targetPath of [dstCli, dstTasks]) {
      for (const suffix of ["", "-journal", "-wal", "-shm"]) {
        await expect(lstat(`${targetPath}${suffix}`)).rejects.toMatchObject({ code: "ENOENT" });
      }
    }

    const fixer = new DatabaseSync(srcCli);
    fixer.exec(
      "INSERT INTO session (id, project_id, title) VALUES ('s-missing', 'p1', 'Restored')",
    );
    fixer.close();

    const result = await applySessionsDualDbMerge(input);
    expect(result.cliDb?.totalWillAdd).toBe(4);
    expect(result.tasksIndex?.totalWillAdd).toBe(2);

    const verifyCli = new DatabaseSync(dstCli, { readOnly: true });
    expect(verifyCli.prepare("SELECT id FROM session ORDER BY id").all()).toEqual([
      { id: "s-missing" },
      { id: "s1" },
    ]);
    expect(verifyCli.prepare("SELECT id FROM message ORDER BY id").all()).toEqual([
      { id: "m1" },
      { id: "m2" },
    ]);
    expect(verifyCli.prepare("SELECT COUNT(*) AS count FROM schema_migration").get()).toEqual({
      count: 1,
    });
    verifyCli.close();

    const verifyTasks = new DatabaseSync(dstTasks, { readOnly: true });
    expect(verifyTasks.prepare("SELECT COUNT(*) AS count FROM tasks").get()).toEqual({ count: 2 });
    verifyTasks.close();
  });

  it("treats a pre-existing zero-byte target as fresh and imports schema, ledger and rows", async () => {
    const root = await makeTempDir();
    const srcCli = join(root, "src-cli.sqlite");
    const dstCli = join(root, "dst", "db.sqlite");

    const srcCliDb = initCliDb(srcCli);
    srcCliDb.exec(`
      CREATE INDEX message_session_idx ON message(session_id);
      CREATE TRIGGER session_title_guard BEFORE INSERT ON session
        WHEN NEW.title = '' BEGIN SELECT RAISE(ABORT, 'empty title'); END;
      INSERT INTO schema_migration (id, checksum) VALUES ('0001_init', 'abc');
      INSERT INTO session (id, project_id, title) VALUES ('s1', 'p1', 'One');
      INSERT INTO session (id, project_id, title) VALUES ('s2', 'p1', 'Two');
      INSERT INTO message (id, session_id, data) VALUES ('m1', 's2', '{}');
    `);
    srcCliDb.close();

    await mkdir(dirname(dstCli), { recursive: true });
    await writeFile(dstCli, "");

    const result = await applySqliteMerge(srcCli, dstCli, CLI_DB_MERGE_OPTIONS);
    expect(result.totalWillAdd).toBe(3);

    const verify = new DatabaseSync(dstCli, { readOnly: true });
    expect(verify.prepare("SELECT COUNT(*) AS count FROM session").get()).toEqual({ count: 2 });
    expect(verify.prepare("SELECT COUNT(*) AS count FROM message").get()).toEqual({ count: 1 });
    expect(verify.prepare("SELECT COUNT(*) AS count FROM schema_migration").get()).toEqual({
      count: 1,
    });
    const objects = verify
      .prepare(
        "SELECT type, name FROM sqlite_master WHERE type IN ('index', 'trigger') ORDER BY name",
      )
      .all();
    verify.close();
    expect(objects).toEqual(
      expect.arrayContaining([
        { type: "index", name: "message_session_idx" },
        { type: "trigger", name: "session_title_guard" },
      ]),
    );
  });

  it("leaves a live WAL tasks-index untouched when the cli merge fails", async () => {
    const root = await makeTempDir();
    const srcCli = join(root, "src-cli.sqlite");
    const srcTasks = join(root, "src-tasks.sqlite");
    const dstDir = join(root, "dst");
    await mkdir(dstDir, { recursive: true });
    const dstCli = join(dstDir, "cli.sqlite");
    const dstTasks = join(dstDir, "tasks-index.sqlite");

    const srcCliDb = initCliDb(srcCli);
    srcCliDb.exec("INSERT INTO session (id, project_id, title) VALUES ('s1', 'p1', 'One')");
    srcCliDb.close();

    const srcTasksDb = initTasksIndexDb(srcTasks);
    srcTasksDb.exec(
      "INSERT INTO tasks (workspace_key, task_id, title) VALUES ('/ws', 't-new', 'New')",
    );
    srcTasksDb.close();

    const dstTasksDb = initTasksIndexDb(dstTasks);
    dstTasksDb.exec(`
      PRAGMA journal_mode = WAL;
      INSERT INTO tasks (workspace_key, task_id, title) VALUES ('/ws', 't-orig', 'Original');
    `);
    dstTasksDb.close();

    const dstCliDb = initCliDb(dstCli);
    dstCliDb.exec(`
      CREATE TRIGGER fail_insert BEFORE INSERT ON session
      BEGIN SELECT RAISE(ABORT, 'simulated-cli-failure'); END;
    `);
    dstCliDb.close();

    const holder = new DatabaseSync(dstTasks);
    try {
      holder.exec(
        "INSERT INTO tasks (workspace_key, task_id, title) VALUES ('/ws', 't-live', 'Live')",
      );
      const dirBefore = (await readdir(dstDir)).sort();
      expect(dirBefore).toContain("tasks-index.sqlite-wal");

      let caught: (Error & { code?: unknown }) | undefined;
      try {
        await applySessionsDualDbMerge({
          sourceCliDbPath: srcCli,
          targetCliDbPath: dstCli,
          sourceTasksIndexPath: srcTasks,
          targetTasksIndexPath: dstTasks,
        });
      } catch (error) {
        caught = error as Error & { code?: unknown };
      }
      expect(caught).toBeDefined();
      expect(caught?.message).toContain("simulated-cli-failure");
      expect(caught?.code).not.toBe("EPERM");
      expect(caught?.message).not.toMatch(/EPERM|EBUSY|rename|copyfile/i);

      expect(holder.prepare("SELECT COUNT(*) AS count FROM tasks").get()).toEqual({ count: 2 });
      holder.exec(
        "INSERT INTO tasks (workspace_key, task_id, title) VALUES ('/ws', 't-after', 'After')",
      );
      expect((await readdir(dstDir)).sort()).toEqual(dirBefore);
    } finally {
      holder.close();
    }

    const verifyCli = new DatabaseSync(dstCli, { readOnly: true });
    expect(verifyCli.prepare("SELECT COUNT(*) AS count FROM session").get()).toEqual({ count: 0 });
    verifyCli.close();
  });

  it("completes both databases without duplicates on retry after tasks-index fails post cli commit", async () => {
    const root = await makeTempDir();
    const srcCli = join(root, "src-cli.sqlite");
    const srcTasks = join(root, "src-tasks.sqlite");
    const dstCli = join(root, "dst", "cli.sqlite");
    const dstTasks = join(root, "dst", "tasks-index.sqlite");
    await mkdir(dirname(dstCli), { recursive: true });

    const srcCliDb = initCliDb(srcCli);
    srcCliDb.exec(`
      INSERT INTO session (id, project_id, title) VALUES ('s1', 'p1', 'One');
      INSERT INTO session (id, project_id, title) VALUES ('s2', 'p1', 'Two');
      INSERT INTO message (id, session_id, data) VALUES ('m1', 's1', '{}');
    `);
    srcCliDb.close();

    const srcTasksDb = initTasksIndexDb(srcTasks);
    srcTasksDb.exec(`
      INSERT INTO tasks (workspace_key, task_id, title) VALUES ('/ws', 't1', 'Task 1');
      INSERT INTO tasks (workspace_key, task_id, title) VALUES ('/ws', 't2', 'Task 2');
      INSERT INTO tasks (workspace_key, task_id, title) VALUES ('/ws', 't3', 'Task 3');
    `);
    srcTasksDb.close();

    const dstCliDb = initCliDb(dstCli);
    dstCliDb.exec("INSERT INTO session (id, project_id, title) VALUES ('s-local', 'p1', 'Local')");
    dstCliDb.close();

    const dstTasksDb = initTasksIndexDb(dstTasks);
    dstTasksDb.exec(`
      PRAGMA journal_mode = WAL;
      INSERT INTO tasks (workspace_key, task_id, title) VALUES ('/ws', 't-local', 'Local');
    `);
    dstTasksDb.close();

    const input = {
      sourceCliDbPath: srcCli,
      targetCliDbPath: dstCli,
      sourceTasksIndexPath: srcTasks,
      targetTasksIndexPath: dstTasks,
    };

    const locker = new DatabaseSync(dstTasks);
    try {
      locker.exec("BEGIN IMMEDIATE");
      await expect(applySessionsDualDbMerge(input)).rejects.toThrow(/locked|busy/i);
      locker.exec("ROLLBACK");
    } finally {
      locker.close();
    }

    const afterFailCli = new DatabaseSync(dstCli, { readOnly: true });
    expect(afterFailCli.prepare("SELECT COUNT(*) AS count FROM session").get()).toEqual({
      count: 3,
    });
    expect(afterFailCli.prepare("SELECT COUNT(*) AS count FROM message").get()).toEqual({
      count: 1,
    });
    afterFailCli.close();

    const afterFailTasks = new DatabaseSync(dstTasks, { readOnly: true });
    expect(afterFailTasks.prepare("SELECT COUNT(*) AS count FROM tasks").get()).toEqual({
      count: 1,
    });
    afterFailTasks.close();

    const retry = await applySessionsDualDbMerge(input);
    expect(retry.cliDb?.totalWillAdd).toBe(0);
    expect(retry.cliDb?.totalWillSkip).toBe(3);
    expect(retry.tasksIndex?.totalWillAdd).toBe(3);

    const verifyCli = new DatabaseSync(dstCli, { readOnly: true });
    expect(verifyCli.prepare("SELECT id FROM session ORDER BY id").all()).toEqual([
      { id: "s-local" },
      { id: "s1" },
      { id: "s2" },
    ]);
    expect(verifyCli.prepare("SELECT COUNT(*) AS count FROM message").get()).toEqual({ count: 1 });
    verifyCli.close();

    const verifyTasks = new DatabaseSync(dstTasks, { readOnly: true });
    expect(verifyTasks.prepare("SELECT task_id FROM tasks ORDER BY task_id").all()).toEqual([
      { task_id: "t-local" },
      { task_id: "t1" },
      { task_id: "t2" },
      { task_id: "t3" },
    ]);
    verifyTasks.close();

    const again = await applySessionsDualDbMerge(input);
    expect(again.totalWillAdd).toBe(0);
  });
});

describe("settingsWhitelist and providerConfigPortability", () => {
  it("filters forbidden fields and preserves target dataBaseDir in merge and overwrite modes", () => {
    const sourceRaw = {
      locale: "en-US",
      scrollSentMessageToTopEnabled: false,
      messageStreamShowTodos: true,
      dataBaseDir: "/old/machine/home",
      accountConnections: { active: true },
      activeAccountId: "acct-1",
      providerFamilyConnections: { bigmodel: true },
      providerFamilyDomain: "bigmodel",
      bigmodelToken: "should-drop",
      zaiState: "should-drop",
      codingPlanActive: true,
      telemetryEnabled: true,
      armsRumId: "should-drop",
      "zcode-site-enabled": true,
      "image-search-setting": true,
    };
    const targetRaw = {
      locale: "zh-CN",
      dataBaseDir: "/new/machine/home",
      memoryEnabled: true,
    };

    const previewMerge = previewSettingsMerge(sourceRaw, targetRaw, "merge");
    expect(previewMerge.willAdd).toBe(2);
    expect(previewMerge.willSkip).toBe(1);
    expect(previewMerge.willOverwrite).toBe(0);
    expect(previewMerge.filteredOutKeys).toContain("dataBaseDir");
    expect(previewMerge.filteredOutKeys).toContain("accountConnections");
    expect(previewMerge.filteredOutKeys).toContain("telemetryEnabled");

    const merged = mergeSettingsObject(sourceRaw, targetRaw, "merge");
    expect(merged.merged).toEqual({
      locale: "zh-CN",
      dataBaseDir: "/new/machine/home",
      memoryEnabled: true,
      scrollSentMessageToTopEnabled: false,
      messageStreamShowTodos: true,
    });

    const overwritten = mergeSettingsObject(sourceRaw, targetRaw, "overwrite");
    expect(overwritten.willOverwrite).toBe(1);
    expect(overwritten.merged).toEqual({
      locale: "en-US",
      uiLocale: "en-US",
      dataBaseDir: "/new/machine/home",
      memoryEnabled: true,
      scrollSentMessageToTopEnabled: false,
      messageStreamShowTodos: true,
    });
  });

  it("preserves explicit booleans and normalizes uiLocale without triggering schema migrations", () => {
    const sourceRaw = {
      locale: "en-US",
      uiLocale: "ja-JP",
      localePreference: "en-US",
      uiLocalePreference: "ja-JP",
      closeToTrayOnWindows: false,
      messageStreamShowReasoning: false,
      taskAutoArchiveEnabled: true,
      taskAutoArchiveResetVersion: 1,
    };

    const sanitized = sanitizeSettingsObject(sourceRaw);
    expect(sanitized.sanitized).toEqual({
      locale: "ja-JP",
      localePreference: "ja-JP",
      closeToTrayOnWindows: false,
      messageStreamShowReasoning: false,
      taskAutoArchiveEnabled: true,
      taskAutoArchiveResetVersion: 1,
    });
    expect(sanitizeSettingsObject({ taskAutoArchiveResetVersion: 2 }).filteredOutKeys).toContain(
      "taskAutoArchiveResetVersion",
    );

    const merged = mergeSettingsObject(sourceRaw, { dataBaseDir: "/target/home" }, "merge");
    expect(merged.merged).toEqual({
      dataBaseDir: "/target/home",
      locale: "en-US",
      uiLocale: "ja-JP",
      localePreference: "en-US",
      uiLocalePreference: "ja-JP",
      closeToTrayOnWindows: false,
      messageStreamShowReasoning: false,
      taskAutoArchiveEnabled: true,
      taskAutoArchiveResetVersion: 1,
    });

    const unchanged = previewSettingsMerge(
      sourceRaw,
      {
        locale: "en-US",
        uiLocale: "ja-JP",
        localePreference: "en-US",
        uiLocalePreference: "ja-JP",
      },
      "overwrite",
    );
    expect(unchanged.willOverwrite).toBe(0);
    expect(unchanged.willSkip).toBe(2);
  });

  it("overwrites stale non-zh/en uiLocale when source overrides locale", () => {
    const localeOnly = mergeSettingsObject(
      { locale: "en-US" },
      { uiLocale: "ja-JP", dataBaseDir: "/target/home" },
      "overwrite",
    );
    expect(localeOnly.overwrittenKeys).toEqual(["locale"]);
    expect(localeOnly.merged).toEqual({
      dataBaseDir: "/target/home",
      locale: "en-US",
      uiLocale: "en-US",
    });

    const withPreference = mergeSettingsObject(
      { locale: "en-US", localePreference: "en-US" },
      { uiLocale: "ja-JP", uiLocalePreference: "ja-JP" },
      "overwrite",
    );
    expect(withPreference.overwrittenKeys).toEqual(["locale", "localePreference"]);
    expect(withPreference.merged).toEqual({
      locale: "en-US",
      uiLocale: "en-US",
      localePreference: "en-US",
      uiLocalePreference: "en-US",
    });
  });

  it("separates settingsFilePath, dataRootDir, and userHomeRootDir when env dirs differ", async () => {
    const root = await makeTempDir();
    const settingsHome = join(root, "settings-home");
    const dataBase = join(root, "data-base");
    const userHome = join(root, "user-home");

    const prevSettingsHome = process.env.HARNEX_DESKTOP_SETTINGS_HOME_DIR;
    const prevDataBase = process.env.HARNEX_DATA_BASE_DIR;
    const prevHome = process.env.HOME;
    const prevUserProfile = process.env.USERPROFILE;

    try {
      process.env.HARNEX_DESKTOP_SETTINGS_HOME_DIR = settingsHome;
      process.env.HARNEX_DATA_BASE_DIR = dataBase;
      process.env.HOME = userHome;
      process.env.USERPROFILE = userHome;
      vi.resetModules();
      const { createLocalDataPaths } = await import("../src/data-portability/paths.js");
      const resolved = createLocalDataPaths();
      expect(resolved.settingsFilePath).toBe(join(settingsHome, ".harnex", "v2", "setting.json"));
      expect(resolved.dataRootDir).toBe(join(dataBase, ".harnex"));
      expect(resolved.userHomeRootDir).toBe(userHome);
    } finally {
      if (prevSettingsHome === undefined) delete process.env.HARNEX_DESKTOP_SETTINGS_HOME_DIR;
      else process.env.HARNEX_DESKTOP_SETTINGS_HOME_DIR = prevSettingsHome;
      if (prevDataBase === undefined) delete process.env.HARNEX_DATA_BASE_DIR;
      else process.env.HARNEX_DATA_BASE_DIR = prevDataBase;
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      if (prevUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = prevUserProfile;
      vi.resetModules();
    }
  });

  it("filters provider config account entries, honors includeApiKeys, and classifies credential keys", () => {
    const sourceProviderConfig = {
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
              providerName: "Source OpenAI",
              config: {
                access: { type: "api-key", apiKey: "sk-synth-openai-src" },
                api: { type: "openai-chat-completions", baseUrl: "https://example.invalid/v1" },
              },
            },
            {
              providerId: "custom-anthropic",
              providerName: "Custom Anthropic",
              config: {
                access: { type: "api-key", apiKey: "sk-synth-anthropic-src" },
                api: { type: "anthropic-messages", baseUrl: "https://example.invalid" },
              },
            },
          ],
        },
        modelConfigRules: {
          providerModelRules: [
            { providerId: "account:bigmodel", modelId: "glm-x", config: {} },
            { providerId: "custom-anthropic", modelId: "claude-x", config: {} },
          ],
          manualProviderModelRules: [],
        },
        defaultModelSelection: { providerId: "account:bigmodel", modelId: "glm-x" },
      },
    };
    const targetProviderConfig = {
      schemaVersion: 1,
      config: {
        providerOrder: ["custom-openai"],
        providerConfigRules: {
          providerRules: [
            {
              providerId: "custom-openai",
              providerName: "Target OpenAI",
              config: {
                access: { type: "api-key", apiKey: "sk-synth-openai-target" },
                api: { type: "openai-chat-completions", baseUrl: "https://local.invalid/v1" },
              },
            },
          ],
        },
        modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
      },
    };

    const preview = previewProviderConfigMerge(
      sourceProviderConfig,
      targetProviderConfig,
      "merge",
      { includeApiKeys: false },
    );
    expect(preview.removedProviderIds).toEqual(["account:bigmodel"]);
    expect(preview.apiKeyAddCount).toBe(0);

    const mergedWithoutKeys = mergeProviderConfigObjects(
      sourceProviderConfig,
      targetProviderConfig,
      "merge",
      { includeApiKeys: false },
    );
    const mergedRules = (
      (mergedWithoutKeys.merged.config as Record<string, unknown>).providerConfigRules as Record<
        string,
        unknown
      >
    ).providerRules as Array<Record<string, unknown>>;
    expect(mergedRules.map((item) => item.providerId)).toEqual([
      "custom-openai",
      "custom-anthropic",
    ]);
    const addedAnthropicAccess = (mergedRules[1]!.config as Record<string, unknown>)
      .access as Record<string, unknown>;
    expect(addedAnthropicAccess.apiKey).toBeUndefined();

    const overwrittenWithoutKeys = mergeProviderConfigObjects(
      sourceProviderConfig,
      targetProviderConfig,
      "overwrite",
      { includeApiKeys: false },
    );
    const overwrittenRules = (
      (overwrittenWithoutKeys.merged.config as Record<string, unknown>)
        .providerConfigRules as Record<string, unknown>
    ).providerRules as Array<Record<string, unknown>>;
    expect(
      ((overwrittenRules[0]!.config as Record<string, unknown>).access as Record<string, unknown>)
        .apiKey,
    ).toBe("sk-synth-openai-target");

    const overwrittenWithKeys = mergeProviderConfigObjects(
      sourceProviderConfig,
      targetProviderConfig,
      "overwrite",
      { includeApiKeys: true },
    );
    expect(overwrittenWithKeys.apiKeyOverwriteCount).toBe(1);
    expect(overwrittenWithKeys.apiKeyAddCount).toBe(1);
    expect(() => decodeProviderConfigFile(overwrittenWithKeys.merged)).not.toThrow();

    // When source rule omits access during overwrite without API keys, keep target access intact.
    const sourceWithoutAccess = {
      schemaVersion: 1,
      config: {
        providerOrder: ["custom-openai"],
        providerConfigRules: {
          providerRules: [
            {
              providerId: "custom-openai",
              providerName: "Updated Name Only",
              config: {
                api: { type: "openai-chat-completions", baseUrl: "https://example.invalid/v1" },
              },
            },
          ],
        },
        modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
      },
    };
    const mergedPreservingAccess = mergeProviderConfigObjects(
      sourceWithoutAccess,
      targetProviderConfig,
      "overwrite",
      { includeApiKeys: false },
    );
    expect(() => decodeProviderConfigFile(mergedPreservingAccess.merged)).not.toThrow();
    const preservedRules = (
      (mergedPreservingAccess.merged.config as Record<string, unknown>)
        .providerConfigRules as Record<string, unknown>
    ).providerRules as Array<Record<string, unknown>>;
    expect((preservedRules[0]!.config as Record<string, unknown>).access).toEqual({
      type: "api-key",
      apiKey: "sk-synth-openai-target",
    });

    // Allowed portable provider API key credential keys.
    expect(isPortableProviderApiKeyCredentialKey("provider:openai:api-key")).toBe(true);
    expect(isPortableProviderApiKeyCredentialKey("provider:custom-llm:api_key")).toBe(true);
    expect(isPortableProviderApiKeyCredentialKey("provider-api-key:anthropic")).toBe(true);
    expect(isPortableProviderApiKeyCredentialKey("model-provider:openrouter:apiKey")).toBe(true);
    expect(isPortableProviderApiKeyCredentialKey("api-key:gemini")).toBe(true);

    // Rejected non-portable credential keys.
    expect(isPortableProviderApiKeyCredentialKey("oauth:bigmodel:access_token")).toBe(false);
    expect(isPortableProviderApiKeyCredentialKey("oauth:active_provider")).toBe(false);
    expect(isPortableProviderApiKeyCredentialKey("zcodejwttoken")).toBe(false);
    expect(
      isPortableProviderApiKeyCredentialKey(
        "account-provider:coding-plan:bigmodel:account:user1:api-key",
      ),
    ).toBe(false);
    expect(isPortableProviderApiKeyCredentialKey("provider:account:foo:api-key")).toBe(false);
    expect(isPortableProviderApiKeyCredentialKey("connection-profile:p1:password")).toBe(false);
    expect(
      isPortableProviderApiKeyCredentialKey("connection-profile:p1:private-key-passphrase"),
    ).toBe(false);
    expect(isPortableProviderApiKeyCredentialKey("remote-server:s1:token")).toBe(false);
    expect(isPortableProviderApiKeyCredentialKey("ssh:host:key")).toBe(false);
    expect(isPortableProviderApiKeyCredentialKey("server:srv1:token")).toBe(false);
    expect(isPortableProviderApiKeyCredentialKey("device:d1:token")).toBe(false);
    expect(isPortableProviderApiKeyCredentialKey("relay:c1:token")).toBe(false);
    expect(isPortableProviderApiKeyCredentialKey("mcp:oauth:abc123")).toBe(false);
    expect(isPortableProviderApiKeyCredentialKey("bot:b1:credential")).toBe(false);
    expect(isPortableProviderApiKeyCredentialKey("bot:b1:webhook-secret")).toBe(false);
    expect(isPortableProviderApiKeyCredentialKey("unknown-secret-key")).toBe(false);
  });
});

describe("agentAssetsAndMemories", () => {
  it("excludes plugins/*/data and cache, handles merge vs overwrite, materializes valid symlinks, and guards cycles/dangling links", async () => {
    const root = await makeTempDir();
    const srcRoot = join(root, "src-data");
    const dstRoot = join(root, "dst-data");

    await mkdir(join(srcRoot, "skills", "s1"), { recursive: true });
    await mkdir(join(srcRoot, "commands"), { recursive: true });
    await mkdir(join(srcRoot, "agents"), { recursive: true });
    await mkdir(join(srcRoot, "cli", "plugins", "my-plugin", "data"), { recursive: true });
    await mkdir(join(srcRoot, "cli", "plugins", "my-plugin", "cache"), { recursive: true });
    await mkdir(join(srcRoot, "cli", "memories", "projects", "demo-0123456789abcdef", "memory"), {
      recursive: true,
    });
    await writeFile(join(srcRoot, "AGENTS.md"), "source-agents-md", "utf-8");
    await writeFile(join(srcRoot, "skills", "s1", "SKILL.md"), "skill-src", "utf-8");
    await writeFile(join(srcRoot, "commands", "c1.md"), "cmd-src", "utf-8");
    await writeFile(join(srcRoot, "agents", "a1.md"), "agent-src", "utf-8");
    await writeFile(join(srcRoot, "cli", "plugins", "my-plugin", "plugin.json"), "{}", "utf-8");
    await writeFile(
      join(srcRoot, "cli", "plugins", "my-plugin", "data", "runtime.json"),
      "skip",
      "utf-8",
    );
    await writeFile(
      join(srcRoot, "cli", "plugins", "my-plugin", "cache", "tmp.bin"),
      "skip",
      "utf-8",
    );
    await writeFile(
      join(srcRoot, "cli", "memories", "projects", "demo-0123456789abcdef", "MEMORY.md"),
      "mem-index",
      "utf-8",
    );
    await writeFile(
      join(srcRoot, "cli", "memories", "projects", "demo-0123456789abcdef", "memory", "note.md"),
      "mem-note",
      "utf-8",
    );

    await mkdir(dstRoot, { recursive: true });
    await writeFile(join(dstRoot, "AGENTS.md"), "target-agents-md", "utf-8");

    const previewMerge = await previewDirectoryAssetsMerge(
      srcRoot,
      dstRoot,
      "agentAssets",
      "merge",
    );
    expect(previewMerge.addedPaths).toEqual([
      "agents/a1.md",
      "cli/plugins/my-plugin/plugin.json",
      "commands/c1.md",
      "skills/s1/SKILL.md",
    ]);
    expect(previewMerge.skippedPaths).toEqual(["AGENTS.md"]);

    await applyDirectoryAssetsMerge(srcRoot, dstRoot, "agentAssets", "merge");
    expect(await readFile(join(dstRoot, "AGENTS.md"), "utf-8")).toBe("target-agents-md");
    await expect(
      lstat(join(dstRoot, "cli", "plugins", "my-plugin", "data", "runtime.json")),
    ).rejects.toThrow();
    await expect(
      lstat(join(dstRoot, "cli", "plugins", "my-plugin", "cache", "tmp.bin")),
    ).rejects.toThrow();

    await applyDirectoryAssetsMerge(srcRoot, dstRoot, "agentAssets", "overwrite");
    expect(await readFile(join(dstRoot, "AGENTS.md"), "utf-8")).toBe("source-agents-md");

    await applyDirectoryAssetsMerge(srcRoot, dstRoot, "memories", "merge");
    expect(
      await readFile(
        join(dstRoot, "cli", "memories", "projects", "demo-0123456789abcdef", "memory", "note.md"),
        "utf-8",
      ),
    ).toBe("mem-note");

    // Valid directory symlink/junction, dangling link, and cyclic link inside asset subdirs.
    const outsideDir = join(root, "outside-skill");
    await mkdir(outsideDir, { recursive: true });
    const outsideSkillFile = join(outsideDir, "SKILL.md");
    await writeFile(outsideSkillFile, "shared-skill-body", "utf-8");
    const outsideRealSkillFile = await realpath(outsideSkillFile);
    await symlink(
      outsideDir,
      join(srcRoot, "skills", "linked-skill"),
      process.platform === "win32" ? "junction" : undefined,
    );

    const cycleTarget = join(srcRoot, "skills", "s1");
    await symlink(
      cycleTarget,
      join(srcRoot, "skills", "s1", "self-loop"),
      process.platform === "win32" ? "junction" : undefined,
    );

    if (process.platform === "win32") {
      const doomedTarget = join(root, "doomed-dir");
      await mkdir(doomedTarget, { recursive: true });
      await symlink(doomedTarget, join(srcRoot, "skills", "dangling-link"), "junction");
      await rm(doomedTarget, { recursive: true, force: true });
    } else {
      await symlink(join(root, "does-not-exist.md"), join(srcRoot, "skills", "dangling-link.md"));
      const outsideFile = join(root, "outside-command.md");
      await writeFile(outsideFile, "shared-cmd-body", "utf-8");
      await symlink(outsideFile, join(srcRoot, "commands", "linked-cmd.md"));
    }

    const previewWithLinks = await previewDirectoryAssetsMerge(
      srcRoot,
      dstRoot,
      "agentAssets",
      "merge",
    );
    expect(previewWithLinks.symlinkSources).toEqual(
      expect.arrayContaining([
        { archivePath: "skills/linked-skill/SKILL.md", targetPath: outsideRealSkillFile },
      ]),
    );
    expect(previewWithLinks.warnings.join("\n")).toContain("skills/linked-skill/SKILL.md");
    expect(previewWithLinks.warnings.join("\n")).toContain(outsideRealSkillFile);
    expect(previewWithLinks.warnings.join("\n")).toMatch(/cyclic/i);
    expect(previewWithLinks.warnings.join("\n")).toMatch(/dangling/i);

    await applyDirectoryAssetsMerge(srcRoot, dstRoot, "agentAssets", "merge");
    const dstLinkedSkill = join(dstRoot, "skills", "linked-skill", "SKILL.md");
    expect((await lstat(join(dstRoot, "skills", "linked-skill"))).isSymbolicLink()).toBe(false);
    expect((await lstat(dstLinkedSkill)).isSymbolicLink()).toBe(false);
    expect(await readFile(dstLinkedSkill, "utf-8")).toBe("shared-skill-body");

    if (process.platform !== "win32") {
      const dstLinkedCmd = join(dstRoot, "commands", "linked-cmd.md");
      expect((await lstat(dstLinkedCmd)).isSymbolicLink()).toBe(false);
      expect(await readFile(dstLinkedCmd, "utf-8")).toBe("shared-cmd-body");
    }

    // Collection limits continue to apply to resolved real entity sizes.
    await expect(
      collectPortableAssetEntries(srcRoot, "agentAssets", { maxSingleFileBytes: 4 }),
    ).rejects.toMatchObject({ code: BACKUP_INVALID_ARCHIVE });
    await expect(
      collectPortableAssetEntries(srcRoot, "agentAssets", { maxEntries: 2 }),
    ).rejects.toMatchObject({ code: BACKUP_INVALID_ARCHIVE });
    await expect(
      collectPortableAssetEntries(srcRoot, "agentAssets", { maxTotalBytes: 20 }),
    ).rejects.toMatchObject({ code: BACKUP_INVALID_ARCHIVE });

    // Symlinked root directory must still fail closed with an explicit error message.
    const symlinkRoot = join(root, "symlink-root");
    await symlink(srcRoot, symlinkRoot, process.platform === "win32" ? "junction" : undefined);
    await expect(
      previewDirectoryAssetsMerge(symlinkRoot, dstRoot, "agentAssets", "merge"),
    ).rejects.toThrow(/symbolic link/i);

    // Target directory symlink along write path must still be rejected.
    const targetWithLink = join(root, "dst-with-link");
    await mkdir(join(targetWithLink, "skills"), { recursive: true });
    await symlink(
      outsideDir,
      join(targetWithLink, "skills", "linked-skill"),
      process.platform === "win32" ? "junction" : undefined,
    );
    await expect(
      applyDirectoryAssetsMerge(srcRoot, targetWithLink, "agentAssets", "overwrite"),
    ).rejects.toMatchObject({ code: DATA_PORTABILITY_UNSAFE_PATH });
  });

  it("filters zcode-site and image-search plugin toggles and preserves unrelated cli/config.json keys", async () => {
    const root = await makeTempDir();
    const srcConfig = join(root, "src-config.json");
    const dstConfig = join(root, "dst-config.json");
    await writeFile(
      srcConfig,
      JSON.stringify({
        mcp: { servers: { shared: { command: "src-cmd" }, added: { command: "new-cmd" } } },
        hooks: {
          enabled: true,
          events: { PreToolUse: [{ hooks: [{ type: "command", command: "echo hi" }] }] },
        },
        plugins: {
          enabledPlugins: {
            "my-plugin@inline": true,
            "zcode-site@zcode-plugins-official": true,
            "image-search-plugin@zcode-plugins-official": true,
          },
        },
        unrelatedSourceKey: "should-not-copy",
      }),
      "utf-8",
    );
    await writeFile(
      dstConfig,
      JSON.stringify({
        mcp: { servers: { shared: { command: "dst-cmd" } } },
        unrelatedTargetKey: "keep-me",
      }),
      "utf-8",
    );

    const preview = await previewCliConfigMerge(srcConfig, dstConfig, "merge");
    expect(preview.filteredPluginIds).toEqual([
      "image-search-plugin@zcode-plugins-official",
      "zcode-site@zcode-plugins-official",
    ]);

    await applyCliConfigMerge(srcConfig, dstConfig, "merge");
    const merged = JSON.parse(await readFile(dstConfig, "utf-8")) as Record<string, unknown>;
    expect(merged.unrelatedTargetKey).toBe("keep-me");
    expect(merged.unrelatedSourceKey).toBeUndefined();
    expect(
      ((merged.mcp as Record<string, unknown>).servers as Record<string, Record<string, unknown>>)
        .shared!.command,
    ).toBe("dst-cmd");
    expect(
      ((merged.mcp as Record<string, unknown>).servers as Record<string, Record<string, unknown>>)
        .added!.command,
    ).toBe("new-cmd");
    expect((merged.plugins as Record<string, unknown>).enabledPlugins).toEqual({
      "my-plugin@inline": true,
    });

    await applyCliConfigMerge(srcConfig, dstConfig, "overwrite");
    const overwritten = JSON.parse(await readFile(dstConfig, "utf-8")) as Record<string, unknown>;
    expect(
      (
        (overwritten.mcp as Record<string, unknown>).servers as Record<
          string,
          Record<string, unknown>
        >
      ).shared!.command,
    ).toBe("src-cmd");
  });
});

describe("localSnapshot", () => {
  it("creates timestamped pre-import snapshot containing consistent SQLite and config copies", async () => {
    const root = await makeTempDir();
    const dataRoot = join(root, ".harnex");
    const paths = createDataPathsFromRoot(dataRoot);
    await mkdir(join(dataRoot, "v2"), { recursive: true });
    await mkdir(join(dataRoot, "cli", "db"), { recursive: true });

    const tasksDb = initTasksIndexDb(paths.tasksIndexDbPath);
    tasksDb.exec("PRAGMA journal_mode = WAL;");
    tasksDb
      .prepare("INSERT INTO tasks (workspace_key, task_id, title) VALUES (?, ?, ?)")
      .run("/ws/a", "t1", "Snapshot Task");
    tasksDb.close();

    const cliDb = initCliDb(paths.cliDbPath);
    cliDb.exec("PRAGMA journal_mode = WAL;");
    cliDb
      .prepare("INSERT INTO session (id, project_id, title) VALUES (?, ?, ?)")
      .run("s1", "p1", "Snapshot Session");
    cliDb.close();

    await writeFile(paths.settingsFilePath, JSON.stringify({ locale: "zh-CN" }), "utf-8");
    await writeFile(paths.providerConfigFilePath, JSON.stringify({ schemaVersion: 1 }), "utf-8");
    await writeFile(paths.credentialsFilePath, JSON.stringify({}), "utf-8");

    const snapshotDir = await createPreImportLocalSnapshot(
      paths,
      {
        sessions: true,
        settings: true,
        providers: true,
        includeApiKeys: true,
        agentAssets: false,
        memories: false,
      },
      new Date("2026-12-29T10:20:30.456Z"),
    );

    expect(snapshotDir).toBe(join(paths.backupRootDir, "pre-import-20261229-102030-456"));
    expect(await readFile(join(snapshotDir, "v2", "setting.json"), "utf-8")).toContain("zh-CN");
    const snapTasks = new DatabaseSync(join(snapshotDir, "v2", "tasks-index.sqlite"), {
      readOnly: true,
    });
    expect(snapTasks.prepare("SELECT task_id FROM tasks").all()).toEqual([{ task_id: "t1" }]);
    snapTasks.close();

    const snapCli = new DatabaseSync(join(snapshotDir, "cli", "db", "db.sqlite"), {
      readOnly: true,
    });
    expect(snapCli.prepare("SELECT id FROM session").all()).toEqual([{ id: "s1" }]);
    snapCli.close();

    const meta = JSON.parse(await readFile(join(snapshotDir, "snapshot-meta.json"), "utf-8")) as {
      files: string[];
      includesApiKeys: boolean;
    };
    expect(meta.includesApiKeys).toBe(true);
    expect(meta.files).toEqual([
      "cli/db/db.sqlite",
      "v2/credentials.json",
      "v2/provider_config.json",
      "v2/setting.json",
      "v2/tasks-index.sqlite",
    ]);
  });
});
