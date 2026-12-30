import { lstat, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  BACKUP_INVALID_ARCHIVE,
  BACKUP_PASSWORD_REQUIRED,
  DATA_PORTABILITY_MODULE_IDS,
  DATA_PORTABILITY_UNSAFE_PATH,
  normalizeDataPortabilitySelection,
  type BackupArchiveManifest,
  type DataPortabilityLocalSummary,
  type DataPortabilityModuleId,
  type DataPortabilityModuleSelection,
} from "@zcode/shared";
import {
  JsonObjectFileUnreadableError,
  readJsonObjectFileForUpdate,
  writeFileAtomically,
} from "#src/fs/atomicFileUtils.js";
import { collectPortableAssetFiles, extractPortableCliConfig } from "./agentAssetsAndMemories.js";
import {
  MIN_BACKUP_PASSWORD_LENGTH,
  decryptArchiveBuffer,
  isEncryptedArchiveEnvelope,
} from "./archiveCrypto.js";
import { DataPortabilityError } from "./errors.js";
import type { LocalDataPaths } from "./paths.js";
import {
  isPortableProviderApiKeyCredentialKey,
  sanitizeProviderConfigObject,
} from "./providerConfigPortability.js";
import { sanitizeSettingsObject } from "./settingsWhitelist.js";
import { createConsistentSqliteSnapshot } from "./sqliteMerge.js";
import {
  DEFAULT_ZIP_MAX_TOTAL_BYTES,
  inspectZipEntries,
  normalizeSafeZipPath,
  readZipEntryBuffer,
} from "./zipArchive.js";

export const MANIFEST_PATH = "manifest.json";
export const TASKS_INDEX_PATH = "v2/tasks-index.sqlite";
export const CLI_DB_PATH = "cli/db/db.sqlite";
export const SETTINGS_PATH = "v2/setting.json";
export const PROVIDER_CONFIG_PATH = "v2/provider_config.json";
export const CLI_CONFIG_PATH = "cli/config.json";
export const PORTABLE_API_KEYS_PATH = "credentials/portable-api-keys.json";
// 预留加密信封与 ZIP 头开销，同时限制单次读取大小防止超大文件耗尽内存。
const MAX_ARCHIVE_FILE_BYTES = DEFAULT_ZIP_MAX_TOTAL_BYTES + 16 * 1024 * 1024;
const VALID_MODULES: ReadonlySet<string> = new Set(DATA_PORTABILITY_MODULE_IDS);

export interface DecodedBackupArchive {
  encrypted: boolean;
  manifest: BackupArchiveManifest;
  zipBuffer: Buffer;
  hasPortableApiKeysEntry: boolean;
}

export const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isNotFound = (error: unknown): boolean =>
  typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT";

const isNonNegativeFinite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

const toCount = (value: unknown): number =>
  typeof value === "bigint"
    ? Number(value)
    : typeof value === "number" && Number.isFinite(value)
      ? value
      : 0;

export const joinArchivePath = (root: string, archivePath: string): string =>
  join(root, ...archivePath.split("/"));

export const hasAnySelectedModule = (selection: DataPortabilityModuleSelection): boolean =>
  DATA_PORTABILITY_MODULE_IDS.some((id) => selection[id]);

export function assertValidBackupPassword(
  password: string | undefined,
): asserts password is string {
  if (
    typeof password !== "string" ||
    password.length < MIN_BACKUP_PASSWORD_LENGTH ||
    password.trim().length === 0
  ) {
    throw new DataPortabilityError(
      BACKUP_PASSWORD_REQUIRED,
      `Backup password must be at least ${MIN_BACKUP_PASSWORD_LENGTH} characters`,
    );
  }
}

export async function assertRegularFileIfExists(filePath: string): Promise<boolean> {
  try {
    const info = await lstat(filePath);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new DataPortabilityError(
        DATA_PORTABILITY_UNSAFE_PATH,
        `Refusing non-regular file: ${filePath}`,
      );
    }
    return true;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}

export async function readJsonOrNull(
  filePath: string,
  allowCorrupt = false,
): Promise<Record<string, unknown> | null> {
  if (!(await assertRegularFileIfExists(filePath))) return null;
  try {
    return await readJsonObjectFileForUpdate(filePath);
  } catch (error) {
    if (allowCorrupt && error instanceof JsonObjectFileUnreadableError) return null;
    throw error;
  }
}

export async function writeJsonAtomically(
  filePath: string,
  value: Record<string, unknown>,
): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFileAtomically(
    filePath,
    Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf-8"),
    0o600,
  );
}

export function readTasksIndexCounts(dbPath: string): {
  projectCount: number;
  sessionCount: number;
} {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const rows = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>;
    const tables = new Set(rows.map((row) => row.name));
    const readCols = (table: string): Set<string> => {
      if (!tables.has(table)) return new Set();
      const cols = db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>;
      return new Set(cols.map((col) => col.name));
    };

    let projectCount = 0;
    if (tables.has("projects")) {
      const where = readCols("projects").has("deleted") ? ' WHERE "deleted" = 0' : "";
      const row = db.prepare(`SELECT COUNT(*) AS count FROM "projects"${where}`).get() as
        | { count: number | bigint }
        | undefined;
      projectCount = toCount(row?.count);
    }

    let sessionCount = 0;
    if (tables.has("tasks")) {
      const taskCols = readCols("tasks");
      const purgeCols = readCols("task_purge");
      const conditions: string[] = [];
      if (taskCols.has("deleted")) {
        conditions.push('"tasks"."deleted" = 0');
      }
      // 与 sqliteMerge 保持一致：概要统计同步排除已永久删除的 task_purge 记录。
      if (
        taskCols.has("workspace_key") &&
        taskCols.has("task_id") &&
        purgeCols.has("workspace_key") &&
        purgeCols.has("task_id") &&
        purgeCols.has("state")
      ) {
        conditions.push(
          `NOT EXISTS (SELECT 1 FROM "task_purge" AS tp WHERE tp."workspace_key" = "tasks"."workspace_key" AND tp."task_id" = "tasks"."task_id" AND tp."state" = 'deleted')`,
        );
      }
      const where = conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
      const row = db.prepare(`SELECT COUNT(*) AS count FROM "tasks"${where}`).get() as
        | { count: number | bigint }
        | undefined;
      sessionCount = toCount(row?.count);
    }

    return { projectCount, sessionCount };
  } finally {
    db.close();
  }
}

async function summarizeTasksIndexDb(
  tasksIndexDbPath: string,
): Promise<{ projectCount: number; sessionCount: number }> {
  if (!(await assertRegularFileIfExists(tasksIndexDbPath))) {
    return { projectCount: 0, sessionCount: 0 };
  }
  const tempDir = await mkdtemp(join(tmpdir(), "harnex-backup-summary-"));
  const snapshotPath = join(tempDir, "tasks-index.sqlite");
  try {
    await createConsistentSqliteSnapshot(tasksIndexDbPath, snapshotPath);
    return readTasksIndexCounts(snapshotPath);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

export function countCliConfigAssets(rawCliConfig: Record<string, unknown> | null): number {
  if (!rawCliConfig) return 0;
  const { extracted } = extractPortableCliConfig(rawCliConfig);
  const mcpCount =
    extracted.mcp && isPlainRecord(extracted.mcp.servers)
      ? Object.keys(extracted.mcp.servers).length
      : 0;
  const hookCount =
    extracted.hooks && isPlainRecord(extracted.hooks.events)
      ? Object.keys(extracted.hooks.events).length
      : 0;
  return mcpCount + hookCount + Object.keys(extracted.enabledPlugins).length;
}

export function countMemoryWorkspaces(memoryFiles: readonly string[]): number {
  const workspaces = new Set<string>();
  for (const relPath of memoryFiles) {
    const parts = relPath.split("/");
    if (
      parts.length >= 4 &&
      parts[0] === "cli" &&
      parts[1] === "memories" &&
      parts[2] === "projects"
    ) {
      workspaces.add(parts[3]!);
    }
  }
  return workspaces.size;
}

export async function listPortableCredentialKeys(
  path: string,
  allowCorrupt = false,
): Promise<string[]> {
  const raw = await readJsonOrNull(path, allowCorrupt);
  return raw ? Object.keys(raw).filter(isPortableProviderApiKeyCredentialKey).sort() : [];
}

export async function computeLocalSummary(
  paths: LocalDataPaths,
): Promise<DataPortabilityLocalSummary> {
  const [sessions, settingsRaw, providerRaw, credKeys, agentFiles, cliConfigRaw, memoryFiles] =
    await Promise.all([
      summarizeTasksIndexDb(paths.tasksIndexDbPath),
      readJsonOrNull(paths.settingsFilePath, true),
      readJsonOrNull(paths.providerConfigFilePath, true),
      listPortableCredentialKeys(paths.credentialsFilePath, true),
      collectPortableAssetFiles(paths.dataRootDir, "agentAssets"),
      readJsonOrNull(paths.cliConfigFilePath, true),
      collectPortableAssetFiles(paths.dataRootDir, "memories"),
    ]);
  const settingsFieldCount = settingsRaw
    ? Object.keys(sanitizeSettingsObject(settingsRaw).sanitized).length
    : 0;
  const providers = providerRaw
    ? sanitizeProviderConfigObject(providerRaw, { includeApiKeys: true })
    : { providerCount: 0, apiKeyCount: 0 };
  return {
    projectCount: sessions.projectCount,
    sessionCount: sessions.sessionCount,
    hasSettings: settingsFieldCount > 0,
    settingsFieldCount,
    providerCount: providers.providerCount,
    apiKeyCount: providers.apiKeyCount + credKeys.length,
    agentAssetCount: agentFiles.length + countCliConfigAssets(cliConfigRaw),
    memoryWorkspaceCount: countMemoryWorkspaces(memoryFiles),
  };
}

export function buildPortableCliConfigPayload(
  raw: Record<string, unknown>,
): Record<string, unknown> | null {
  const { extracted } = extractPortableCliConfig(raw);
  const payload: Record<string, unknown> = {};
  if (extracted.mcp) payload.mcp = extracted.mcp;
  if (extracted.hooks) payload.hooks = extracted.hooks;
  if (Object.keys(extracted.enabledPlugins).length > 0) {
    payload.plugins = { enabledPlugins: extracted.enabledPlugins };
  }
  return Object.keys(payload).length > 0 ? payload : null;
}

export async function readArchiveFile(archivePath: string): Promise<Buffer> {
  if (typeof archivePath !== "string" || archivePath.trim().length === 0) {
    throw new DataPortabilityError(BACKUP_INVALID_ARCHIVE, "Backup archive path is empty");
  }
  const resolved = resolve(archivePath);
  let info;
  try {
    info = await lstat(resolved);
  } catch (error) {
    if (isNotFound(error)) {
      throw new DataPortabilityError(BACKUP_INVALID_ARCHIVE, "Backup archive file does not exist", {
        cause: error,
      });
    }
    throw error;
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new DataPortabilityError(
      BACKUP_INVALID_ARCHIVE,
      "Backup archive path must refer to a regular file",
    );
  }
  if (info.size > MAX_ARCHIVE_FILE_BYTES) {
    throw new DataPortabilityError(
      BACKUP_INVALID_ARCHIVE,
      "Backup archive exceeds maximum supported size",
    );
  }
  return readFile(resolved);
}

export async function readJsonFromZipOrNull(
  zipBuffer: Buffer,
  archivePath: string,
): Promise<Record<string, unknown> | null> {
  const buf = await readZipEntryBuffer(zipBuffer, archivePath);
  if (!buf) return null;
  return parseJsonStrict(buf, `Backup archive entry ${archivePath} is invalid JSON`);
}

function parseJsonStrict(buffer: Buffer, errorMessage: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer)) as unknown;
  } catch (error) {
    throw new DataPortabilityError(BACKUP_INVALID_ARCHIVE, errorMessage, { cause: error });
  }
  if (!isPlainRecord(parsed)) {
    throw new DataPortabilityError(BACKUP_INVALID_ARCHIVE, errorMessage);
  }
  return parsed;
}

export function parseAndValidateManifest(
  manifestBuf: Buffer | null,
  envelopeEncrypted: boolean,
): BackupArchiveManifest {
  if (!manifestBuf) {
    throw new DataPortabilityError(
      BACKUP_INVALID_ARCHIVE,
      "Backup archive is missing manifest.json",
    );
  }
  const parsed = parseJsonStrict(manifestBuf, "Backup manifest.json is invalid");
  if (
    parsed.formatVersion !== 1 ||
    parsed.app !== "harnex" ||
    typeof parsed.appVersion !== "string" ||
    !isNonNegativeFinite(parsed.createdAt) ||
    typeof parsed.encrypted !== "boolean" ||
    typeof parsed.includesApiKeys !== "boolean"
  ) {
    throw new DataPortabilityError(BACKUP_INVALID_ARCHIVE, "Invalid backup manifest metadata");
  }
  // 防止非加密归档通过篡改 manifest 标记降级为敏感包。
  if (parsed.encrypted !== envelopeEncrypted) {
    throw new DataPortabilityError(
      BACKUP_INVALID_ARCHIVE,
      "Backup manifest encryption flag does not match archive envelope",
    );
  }
  if (!envelopeEncrypted && parsed.includesApiKeys) {
    throw new DataPortabilityError(
      BACKUP_INVALID_ARCHIVE,
      "Unencrypted backup archive must not declare API keys",
    );
  }
  if (!Array.isArray(parsed.modules) || parsed.modules.length === 0) {
    throw new DataPortabilityError(
      BACKUP_INVALID_ARCHIVE,
      "Backup manifest modules list is invalid",
    );
  }
  const seen = new Set<string>();
  const modules: DataPortabilityModuleId[] = [];
  for (const item of parsed.modules) {
    if (typeof item !== "string" || !VALID_MODULES.has(item) || seen.has(item)) {
      throw new DataPortabilityError(
        BACKUP_INVALID_ARCHIVE,
        "Backup manifest contains invalid module",
      );
    }
    seen.add(item);
    modules.push(item as DataPortabilityModuleId);
  }
  const s = parsed.summary;
  if (
    !isPlainRecord(s) ||
    !isNonNegativeFinite(s.projectCount) ||
    !isNonNegativeFinite(s.sessionCount) ||
    typeof s.hasSettings !== "boolean" ||
    !isNonNegativeFinite(s.settingsFieldCount) ||
    !isNonNegativeFinite(s.providerCount) ||
    !isNonNegativeFinite(s.apiKeyCount) ||
    !isNonNegativeFinite(s.agentAssetCount) ||
    !isNonNegativeFinite(s.memoryWorkspaceCount)
  ) {
    throw new DataPortabilityError(BACKUP_INVALID_ARCHIVE, "Backup manifest summary is invalid");
  }
  let symlinkSources: Array<{ archivePath: string; targetPath: string }> | undefined;
  if (parsed.symlinkSources !== undefined) {
    if (!Array.isArray(parsed.symlinkSources)) {
      throw new DataPortabilityError(
        BACKUP_INVALID_ARCHIVE,
        "Backup manifest symlinkSources must be an array",
      );
    }
    symlinkSources = parsed.symlinkSources.map((entry) => {
      if (
        !isPlainRecord(entry) ||
        typeof entry.archivePath !== "string" ||
        typeof entry.targetPath !== "string" ||
        entry.targetPath.length === 0 ||
        entry.targetPath.includes("\0")
      ) {
        throw new DataPortabilityError(
          BACKUP_INVALID_ARCHIVE,
          "Backup manifest contains invalid symlinkSources entry",
        );
      }
      const archivePath = normalizeSafeZipPath(entry.archivePath);
      return { archivePath, targetPath: entry.targetPath };
    });
  }
  return {
    formatVersion: 1,
    app: "harnex",
    appVersion: parsed.appVersion,
    createdAt: parsed.createdAt,
    encrypted: parsed.encrypted,
    includesApiKeys: parsed.includesApiKeys,
    modules,
    summary: {
      projectCount: s.projectCount,
      sessionCount: s.sessionCount,
      hasSettings: s.hasSettings,
      settingsFieldCount: s.settingsFieldCount,
      providerCount: s.providerCount,
      apiKeyCount: s.apiKeyCount,
      agentAssetCount: s.agentAssetCount,
      memoryWorkspaceCount: s.memoryWorkspaceCount,
    },
    ...(symlinkSources !== undefined ? { symlinkSources } : {}),
  };
}

export function parsePortableApiKeys(buffer: Buffer): {
  entries: Array<[string, string]>;
  droppedKeys: string[];
} {
  const parsed = parseJsonStrict(buffer, "Portable credentials payload is invalid");
  const entries: Array<[string, string]> = [];
  const droppedKeys: string[] = [];
  for (const key of Object.keys(parsed).sort()) {
    const value = parsed[key];
    if (
      !isPortableProviderApiKeyCredentialKey(key) ||
      typeof value !== "string" ||
      value.length === 0
    ) {
      droppedKeys.push(key);
    } else {
      entries.push([key, value]);
    }
  }
  return { entries, droppedKeys };
}

export async function decodeAndValidateArchive(
  archivePath: string,
  password?: string,
): Promise<DecodedBackupArchive> {
  const rawEnvelope = await readArchiveFile(archivePath);
  const encrypted = isEncryptedArchiveEnvelope(rawEnvelope);
  const zipBuffer = encrypted
    ? (assertValidBackupPassword(password), decryptArchiveBuffer(rawEnvelope, password))
    : rawEnvelope;
  const entries = await inspectZipEntries(zipBuffer);
  const hasPortableApiKeysEntry = entries.some(
    (entry) => !entry.isDirectory && entry.path === PORTABLE_API_KEYS_PATH,
  );
  if (!encrypted && hasPortableApiKeysEntry) {
    throw new DataPortabilityError(
      BACKUP_INVALID_ARCHIVE,
      "Unencrypted backup archive must not contain credentials",
    );
  }
  const manifestBuf = await readZipEntryBuffer(zipBuffer, MANIFEST_PATH);
  return {
    encrypted,
    manifest: parseAndValidateManifest(manifestBuf, encrypted),
    zipBuffer,
    hasPortableApiKeysEntry,
  };
}

export function intersectWithManifest(
  requested: DataPortabilityModuleSelection,
  decoded: DecodedBackupArchive,
): DataPortabilityModuleSelection {
  const normalized = normalizeDataPortabilitySelection(requested);
  const available = new Set(decoded.manifest.modules);
  const providers = normalized.providers && available.has("providers");
  return {
    sessions: normalized.sessions && available.has("sessions"),
    settings: normalized.settings && available.has("settings"),
    providers,
    includeApiKeys:
      providers &&
      normalized.includeApiKeys &&
      decoded.encrypted &&
      decoded.manifest.includesApiKeys,
    agentAssets: normalized.agentAssets && available.has("agentAssets"),
    memories: normalized.memories && available.has("memories"),
  };
}
