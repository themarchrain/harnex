import type { Stats } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  DATA_PORTABILITY_MODULE_IDS,
  DATA_PORTABILITY_UNSAFE_PATH,
  KEYCHAIN_CONSENT_REQUIRED,
  normalizeDataPortabilitySelection,
  type DataPortabilityApplyResult,
  type DataPortabilityConflictStrategy,
  type DataPortabilityDryRunReport,
  type DataPortabilityLocalSummary,
  type DataPortabilityModuleDryRunRow,
  type DataPortabilityModuleSelection,
  type ZCodeMigrationRequest,
  type ZCodeSourceDetectionResult,
  type ZCodeSourceScanRequest,
  type ZCodeSourceScanResult,
} from "@zcode/shared";
import type { ICredentialService } from "#src/credential/credential.js";
import { readJsonObjectFileForUpdate, writeFileAtomically } from "#src/fs/atomicFileUtils.js";
import {
  applyCliConfigMerge,
  applyDirectoryAssetsMerge,
  collectPortableAssetFiles,
  extractPortableCliConfig,
  previewCliConfigMerge,
  previewDirectoryAssetsMerge,
} from "./agentAssetsAndMemories.js";
import type { IDataPortabilityService } from "./contract.js";
import { DataPortabilityError } from "./errors.js";
import { createPreImportLocalSnapshot } from "./localSnapshot.js";
import { createDataPathsFromRoot, type LocalDataPaths } from "./paths.js";
import {
  isPortableProviderApiKeyCredentialKey,
  mergeProviderConfigObjects,
  sanitizeProviderConfigObject,
} from "./providerConfigPortability.js";
import { mergeSettingsObject, sanitizeSettingsObject } from "./settingsWhitelist.js";
import {
  CLI_DB_MERGE_OPTIONS,
  TASKS_INDEX_MERGE_OPTIONS,
  applySqliteMerge,
  createConsistentSqliteSnapshot,
  previewSqliteMerge,
} from "./sqliteMerge.js";
import {
  readOriginalZCodePortableCredentials,
  type OriginalZCodeKeyStore,
} from "./zcodeKeychainReader.js";

export interface ZCodeMigrationEngineDependencies {
  readonly getTargetPaths: () => LocalDataPaths;
  readonly targetCredentialService: Pick<ICredentialService, "load" | "save">;
  readonly getDefaultUserHomeDir?: () => string;
  readonly zcodeKeyStoreFactory?: (credentialsFilePath: string) => OriginalZCodeKeyStore;
}

export type ZCodeMigrationEngine = Pick<
  IDataPortabilityService,
  "detectZCodeSource" | "scanZCodeSource" | "previewZCodeMigration" | "applyZCodeMigration"
>;

type MigrationMode = "preview" | "apply";

function isNotFoundError(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "ENOENT";
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSameOrParentDir(parent: string, child: string): boolean {
  const norm = (p: string) =>
    process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p);
  const rel = relative(norm(parent), norm(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

async function resolveCanonicalPathForOverlap(pathValue: string): Promise<string> {
  let current = resolve(pathValue);
  const trailing: string[] = [];
  while (true) {
    try {
      const base = await realpath(current);
      return trailing.length === 0 ? base : join(base, ...trailing.reverse());
    } catch (error) {
      const parent = dirname(current);
      if (!isNotFoundError(error) || parent === current) return resolve(pathValue);
      trailing.push(current.slice(parent.length).replace(/^[/\\]+/, ""));
      current = parent;
    }
  }
}

async function lstatIfExists(filePath: string): Promise<Stats | null> {
  try {
    return await lstat(filePath);
  } catch (error) {
    if (isNotFoundError(error)) return null;
    throw error;
  }
}

async function assertRegularDirectory(dirPath: string, label: string): Promise<string> {
  const resolvedDir = resolve(dirPath);
  const info = await lstatIfExists(resolvedDir);
  if (!info || info.isSymbolicLink() || !info.isDirectory()) {
    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      `${label} must be an existing regular directory: ${resolvedDir}`,
    );
  }
  return resolvedDir;
}

async function assertRegularFileIfExists(filePath: string, label: string): Promise<boolean> {
  const info = await lstatIfExists(filePath);
  if (!info) return false;
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      `Refusing non-regular ${label}: ${filePath}`,
    );
  }
  return true;
}

async function assertNoPathOverlap(sourceDir: string, targetPaths: LocalDataPaths): Promise<void> {
  const src = resolve(sourceDir);
  const protectedRoots = [
    ...new Set([
      resolve(targetPaths.dataRootDir),
      resolve(dirname(dirname(targetPaths.settingsFilePath))),
      resolve(dirname(dirname(targetPaths.credentialsFilePath))),
    ]),
  ];
  const canonicalSrc = await resolveCanonicalPathForOverlap(src);
  for (const root of protectedRoots) {
    const canonicalRoot = await resolveCanonicalPathForOverlap(root);
    if (
      isSameOrParentDir(src, root) ||
      isSameOrParentDir(root, src) ||
      isSameOrParentDir(canonicalSrc, canonicalRoot) ||
      isSameOrParentDir(canonicalRoot, canonicalSrc)
    ) {
      throw new DataPortabilityError(
        DATA_PORTABILITY_UNSAFE_PATH,
        "Source directory cannot overlap with target data directory",
      );
    }
  }
}

async function readSourceJsonObjectIfExists(
  filePath: string,
  label: string,
  warnings: string[],
): Promise<{ exists: boolean; data: Record<string, unknown> }> {
  if (!(await assertRegularFileIfExists(filePath, label))) return { exists: false, data: {} };
  try {
    const parsed = JSON.parse(await readFile(filePath, "utf8")) as unknown;
    if (!isPlainRecord(parsed)) {
      warnings.push(`Ignored invalid ${label}: expected a JSON object`);
      return { exists: false, data: {} };
    }
    return { exists: true, data: parsed };
  } catch {
    warnings.push(`Ignored unreadable ${label}: invalid JSON`);
    return { exists: false, data: {} };
  }
}

async function readPortableCredentialKeyNames(
  credentialsFilePath: string,
  warnings: string[],
): Promise<string[]> {
  const { exists, data } = await readSourceJsonObjectIfExists(
    credentialsFilePath,
    "source credentials file",
    warnings,
  );
  if (!exists) return [];
  return Object.entries(data)
    .filter(
      ([key, value]) => typeof value === "string" && isPortableProviderApiKeyCredentialKey(key),
    )
    .map(([key]) => key)
    .sort();
}

async function readTargetCredentialKeySet(credentialsFilePath: string): Promise<Set<string>> {
  if (!(await assertRegularFileIfExists(credentialsFilePath, "target credentials file"))) {
    return new Set();
  }
  return new Set(Object.keys(await readJsonObjectFileForUpdate(credentialsFilePath)));
}

function toCount(value: unknown): number {
  if (typeof value === "bigint") return Number(value);
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function listSqliteTables(db: DatabaseSync): Set<string> {
  const rows = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
    .all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

function hasSqliteColumns(db: DatabaseSync, table: string, cols: readonly string[]): boolean {
  const existing = new Set(
    (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map(
      (col) => col.name,
    ),
  );
  return cols.every((column) => existing.has(column));
}

async function countSourceSessions(
  sourcePaths: LocalDataPaths,
  warnings: string[],
): Promise<{ projectCount: number; sessionCount: number }> {
  const hasTasksIndex = await assertRegularFileIfExists(
    sourcePaths.tasksIndexDbPath,
    "source tasks-index database",
  );
  const hasCliDb = await assertRegularFileIfExists(sourcePaths.cliDbPath, "source cli database");
  if (!hasTasksIndex && !hasCliDb) return { projectCount: 0, sessionCount: 0 };

  const tempDir = await mkdtemp(join(tmpdir(), "harnex-zcode-scan-"));
  let projectCount = 0;
  let sessionCount = 0;
  let readTasksFromIndex = false;
  const withSnapshot = async (src: string, name: string, read: (db: DatabaseSync) => void) => {
    const snap = join(tempDir, name);
    await createConsistentSqliteSnapshot(src, snap);
    const db = new DatabaseSync(snap, { readOnly: true });
    try {
      read(db);
    } finally {
      db.close();
    }
  };
  try {
    if (hasTasksIndex) {
      try {
        await withSnapshot(sourcePaths.tasksIndexDbPath, "tasks-index.sqlite", (db) => {
          const tables = listSqliteTables(db);
          if (tables.has("projects")) {
            const sql = hasSqliteColumns(db, "projects", ["deleted"])
              ? `SELECT COUNT(*) AS count FROM "projects" WHERE "deleted" = 0`
              : `SELECT COUNT(*) AS count FROM "projects"`;
            projectCount = toCount((db.prepare(sql).get() as { count: number | bigint })?.count);
          }
          if (tables.has("tasks")) {
            readTasksFromIndex = true;
            const excludePurged =
              tables.has("task_purge") &&
              hasSqliteColumns(db, "tasks", ["workspace_key", "task_id"]) &&
              hasSqliteColumns(db, "task_purge", ["workspace_key", "task_id", "state"]);
            const sql = excludePurged
              ? `SELECT COUNT(*) AS count FROM "tasks" AS t WHERE NOT EXISTS (SELECT 1 FROM "task_purge" AS tp WHERE tp."workspace_key" = t."workspace_key" AND tp."task_id" = t."task_id" AND tp."state" = 'deleted')`
              : `SELECT COUNT(*) AS count FROM "tasks"`;
            sessionCount = toCount((db.prepare(sql).get() as { count: number | bigint })?.count);
          }
        });
      } catch {
        warnings.push("Failed to inspect original ZCode tasks-index.sqlite");
      }
    }
    if (!readTasksFromIndex && hasCliDb) {
      try {
        await withSnapshot(sourcePaths.cliDbPath, "cli-db.sqlite", (db) => {
          if (listSqliteTables(db).has("session")) {
            sessionCount = toCount(
              (
                db.prepare(`SELECT COUNT(*) AS count FROM "session"`).get() as {
                  count: number | bigint;
                }
              )?.count,
            );
          }
        });
      } catch {
        warnings.push("Failed to inspect original ZCode cli/db/db.sqlite");
      }
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
  return { projectCount, sessionCount };
}

function countPortableCliConfigEntries(extracted: {
  mcp?: Record<string, unknown>;
  hooks?: Record<string, unknown>;
  enabledPlugins: Record<string, boolean>;
}): number {
  let count = Object.keys(extracted.enabledPlugins).length;
  if (extracted.mcp && isPlainRecord(extracted.mcp.servers)) {
    count += Object.keys(extracted.mcp.servers).length;
  }
  if (extracted.hooks) {
    if (typeof extracted.hooks.enabled === "boolean") count += 1;
    if (isPlainRecord(extracted.hooks.events)) count += Object.keys(extracted.hooks.events).length;
  }
  return count;
}

function countMemoryWorkspaces(memoryFiles: readonly string[]): number {
  const workspaces = new Set<string>();
  for (const relPath of memoryFiles) {
    const workspace = relPath.split("/")[3];
    if (workspace) workspaces.add(workspace);
  }
  return workspaces.size;
}

async function assertSelectedSourceFilesRegular(
  sourcePaths: LocalDataPaths,
  selection: DataPortabilityModuleSelection,
): Promise<void> {
  const checks: Array<[boolean, string, string]> = [
    [selection.sessions, sourcePaths.tasksIndexDbPath, "source tasks-index database"],
    [selection.sessions, sourcePaths.cliDbPath, "source cli database"],
    [selection.settings, sourcePaths.settingsFilePath, "source settings file"],
    [selection.providers, sourcePaths.providerConfigFilePath, "source provider config file"],
    [selection.includeApiKeys, sourcePaths.credentialsFilePath, "source credentials file"],
    [
      selection.includeApiKeys,
      join(dirname(sourcePaths.credentialsFilePath), "credential-secret"),
      "source credential-secret file",
    ],
    [selection.agentAssets, sourcePaths.cliConfigFilePath, "source cli config file"],
  ];
  for (const [enabled, filePath, label] of checks) {
    if (enabled) await assertRegularFileIfExists(filePath, label);
  }
  if (selection.agentAssets)
    await collectPortableAssetFiles(sourcePaths.dataRootDir, "agentAssets");
  if (selection.memories) await collectPortableAssetFiles(sourcePaths.dataRootDir, "memories");
}

async function writeTargetJsonFile(
  targetPath: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const resolvedTarget = resolve(targetPath);
  await mkdir(dirname(resolvedTarget), { recursive: true });
  await writeFileAtomically(
    resolvedTarget,
    Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, "utf8"),
    0o600,
  );
}

async function runSessionsStep(
  sourcePaths: LocalDataPaths,
  targetPaths: LocalDataPaths,
  mode: MigrationMode,
  warnings: string[],
): Promise<DataPortabilityModuleDryRunRow> {
  const runner = mode === "apply" ? applySqliteMerge : previewSqliteMerge;
  let willAdd = 0;
  let willSkip = 0;
  const pairs = [
    [
      sourcePaths.tasksIndexDbPath,
      targetPaths.tasksIndexDbPath,
      TASKS_INDEX_MERGE_OPTIONS,
      "source tasks-index database",
    ],
    [sourcePaths.cliDbPath, targetPaths.cliDbPath, CLI_DB_MERGE_OPTIONS, "source cli database"],
  ] as const;
  for (const [src, dst, opts, label] of pairs) {
    if (await assertRegularFileIfExists(src, label)) {
      const result = await runner(src, dst, opts);
      willAdd += result.totalWillAdd;
      willSkip += result.totalWillSkip;
      warnings.push(...result.warnings);
    }
  }
  return { moduleId: "sessions", willAdd, willSkip, willOverwrite: 0 };
}

async function runSettingsStep(
  sourcePaths: LocalDataPaths,
  targetPaths: LocalDataPaths,
  strategy: DataPortabilityConflictStrategy,
  mode: MigrationMode,
  warnings: string[],
): Promise<DataPortabilityModuleDryRunRow> {
  const sourceFile = await readSourceJsonObjectIfExists(
    sourcePaths.settingsFilePath,
    "source settings file",
    warnings,
  );
  if (!sourceFile.exists)
    return { moduleId: "settings", willAdd: 0, willSkip: 0, willOverwrite: 0 };
  await assertRegularFileIfExists(targetPaths.settingsFilePath, "target settings file");
  const targetData = await readJsonObjectFileForUpdate(targetPaths.settingsFilePath);
  const result = mergeSettingsObject(sourceFile.data, targetData, strategy);
  if (mode === "apply" && (result.willAdd > 0 || result.willOverwrite > 0)) {
    await writeTargetJsonFile(targetPaths.settingsFilePath, result.merged);
  }
  return {
    moduleId: "settings",
    willAdd: result.willAdd,
    willSkip: result.willSkip,
    willOverwrite: result.willOverwrite,
  };
}

async function runAgentAssetsStep(
  sourcePaths: LocalDataPaths,
  targetPaths: LocalDataPaths,
  strategy: DataPortabilityConflictStrategy,
  mode: MigrationMode,
  warnings: string[],
): Promise<DataPortabilityModuleDryRunRow> {
  const runAssets = mode === "apply" ? applyDirectoryAssetsMerge : previewDirectoryAssetsMerge;
  const assets = await runAssets(
    sourcePaths.dataRootDir,
    targetPaths.dataRootDir,
    "agentAssets",
    strategy,
  );
  let { willAdd, willSkip, willOverwrite } = assets;
  warnings.push(...assets.warnings);
  const sourceCli = await readSourceJsonObjectIfExists(
    sourcePaths.cliConfigFilePath,
    "source cli config file",
    warnings,
  );
  if (sourceCli.exists) {
    const cli = await (mode === "apply" ? applyCliConfigMerge : previewCliConfigMerge)(
      sourcePaths.cliConfigFilePath,
      targetPaths.cliConfigFilePath,
      strategy,
    );
    willAdd += cli.willAdd;
    willSkip += cli.willSkip;
    willOverwrite += cli.willOverwrite;
    if (cli.filteredPluginIds.length > 0) {
      warnings.push(
        `Excluded removed official plugin entries: ${cli.filteredPluginIds.join(", ")}`,
      );
    }
  }
  return { moduleId: "agentAssets", willAdd, willSkip, willOverwrite };
}

async function runMemoriesStep(
  sourcePaths: LocalDataPaths,
  targetPaths: LocalDataPaths,
  strategy: DataPortabilityConflictStrategy,
  mode: MigrationMode,
  warnings: string[],
): Promise<DataPortabilityModuleDryRunRow> {
  const result = await (mode === "apply" ? applyDirectoryAssetsMerge : previewDirectoryAssetsMerge)(
    sourcePaths.dataRootDir,
    targetPaths.dataRootDir,
    "memories",
    strategy,
  );
  warnings.push(...result.warnings);
  return {
    moduleId: "memories",
    willAdd: result.willAdd,
    willSkip: result.willSkip,
    willOverwrite: result.willOverwrite,
  };
}

/**
 * 创建原版 ZCode 只读迁移引擎。
 * 所有路径、凭据存储与默认家目录均可注入，避免与宿主机真实目录隐式耦合。
 */
export function createZCodeMigrationEngine(
  deps: ZCodeMigrationEngineDependencies,
): ZCodeMigrationEngine {
  const getHomeDir = deps.getDefaultUserHomeDir ?? homedir;

  async function detectZCodeSource(): Promise<ZCodeSourceDetectionResult> {
    const defaultDir = join(resolve(getHomeDir()), ".zcode");
    const defaultInfo = await lstatIfExists(defaultDir);
    if (!defaultInfo || defaultInfo.isSymbolicLink() || !defaultInfo.isDirectory()) {
      return { defaultDir, detectedDir: null, customDataBaseDirFromSettings: null, exists: false };
    }

    const settingsPath = join(defaultDir, "v2", "setting.json");
    const settingsInfo = await lstatIfExists(settingsPath);
    if (settingsInfo && !settingsInfo.isSymbolicLink() && settingsInfo.isFile()) {
      try {
        const parsed = JSON.parse(await readFile(settingsPath, "utf8")) as unknown;
        if (isPlainRecord(parsed) && typeof parsed.dataBaseDir === "string") {
          const trimmed = parsed.dataBaseDir.trim();
          if (trimmed.length > 0 && isAbsolute(trimmed)) {
            const resolvedCustom = resolve(trimmed);
            const customInfo = await lstatIfExists(resolvedCustom);
            if (customInfo && !customInfo.isSymbolicLink() && customInfo.isDirectory()) {
              return {
                defaultDir,
                detectedDir: resolvedCustom,
                customDataBaseDirFromSettings: resolvedCustom,
                exists: true,
              };
            }
          }
        }
      } catch {
        // 无法解析旧 setting.json 时回退默认目录。
      }
    }

    return {
      defaultDir,
      detectedDir: defaultDir,
      customDataBaseDirFromSettings: null,
      exists: true,
    };
  }

  async function resolveValidatedSource(rawSourceDir: string) {
    if (typeof rawSourceDir !== "string" || rawSourceDir.trim().length === 0) {
      throw new DataPortabilityError(
        DATA_PORTABILITY_UNSAFE_PATH,
        "Source directory must be a non-empty path",
      );
    }
    const sourceDir = await assertRegularDirectory(rawSourceDir.trim(), "Source directory");
    const targetPaths = deps.getTargetPaths();
    await assertNoPathOverlap(sourceDir, targetPaths);
    return { sourceDir, sourcePaths: createDataPathsFromRoot(sourceDir), targetPaths };
  }

  async function runProvidersStep(
    sourcePaths: LocalDataPaths,
    targetPaths: LocalDataPaths,
    selection: DataPortabilityModuleSelection,
    strategy: DataPortabilityConflictStrategy,
    mode: MigrationMode,
    warnings: string[],
  ): Promise<DataPortabilityModuleDryRunRow> {
    let willAdd = 0;
    let willSkip = 0;
    let willOverwrite = 0;
    let apiKeyAddCount = 0;
    let apiKeySkipCount = 0;
    let apiKeyOverwriteCount = 0;

    const sourceFile = await readSourceJsonObjectIfExists(
      sourcePaths.providerConfigFilePath,
      "source provider config file",
      warnings,
    );
    if (sourceFile.exists) {
      await assertRegularFileIfExists(
        targetPaths.providerConfigFilePath,
        "target provider config file",
      );
      const targetData = await readJsonObjectFileForUpdate(targetPaths.providerConfigFilePath);
      const outcome = mergeProviderConfigObjects(sourceFile.data, targetData, strategy, {
        includeApiKeys: selection.includeApiKeys,
      });
      if (mode === "apply" && (outcome.willAdd > 0 || outcome.willOverwrite > 0)) {
        await writeTargetJsonFile(targetPaths.providerConfigFilePath, outcome.merged);
      }
      ({ willAdd, willSkip, willOverwrite, apiKeyAddCount, apiKeySkipCount, apiKeyOverwriteCount } =
        outcome);
      warnings.push(...outcome.warnings);
    }

    if (selection.includeApiKeys) {
      if (mode === "preview") {
        // 预演仅比对源与目标 credentials.json 键名，绝不解密或触发钥匙串访问。
        const sourceCredKeys = await readPortableCredentialKeyNames(
          sourcePaths.credentialsFilePath,
          warnings,
        );
        if (sourceCredKeys.length > 0) {
          const targetKeySet = await readTargetCredentialKeySet(targetPaths.credentialsFilePath);
          for (const key of sourceCredKeys) {
            if (!targetKeySet.has(key)) apiKeyAddCount += 1;
            else if (strategy === "overwrite") apiKeyOverwriteCount += 1;
            else apiKeySkipCount += 1;
          }
        }
      } else {
        const readResult = await readOriginalZCodePortableCredentials({
          credentialsFilePath: sourcePaths.credentialsFilePath,
          keyStore: deps.zcodeKeyStoreFactory?.(sourcePaths.credentialsFilePath),
        });
        warnings.push(...readResult.warnings);
        for (const [key, plaintext] of Object.entries(readResult.credentials)) {
          if (!isPortableProviderApiKeyCredentialKey(key)) continue;
          const existing = await deps.targetCredentialService.load(key);
          if (existing === null || existing === "") {
            await deps.targetCredentialService.save(key, plaintext);
            apiKeyAddCount += 1;
          } else if (existing === plaintext || strategy === "merge") {
            apiKeySkipCount += 1;
          } else {
            await deps.targetCredentialService.save(key, plaintext);
            apiKeyOverwriteCount += 1;
          }
        }
      }
    }

    return {
      moduleId: "providers",
      willAdd,
      willSkip,
      willOverwrite,
      includesApiKeys: selection.includeApiKeys,
      ...(selection.includeApiKeys
        ? { apiKeyAddCount, apiKeySkipCount, apiKeyOverwriteCount }
        : {}),
    };
  }

  async function scanZCodeSource(request: ZCodeSourceScanRequest): Promise<ZCodeSourceScanResult> {
    let candidateDir = request.sourceDir?.trim();
    if (!candidateDir) {
      const detected = await detectZCodeSource();
      if (!detected.detectedDir) {
        throw new DataPortabilityError(
          DATA_PORTABILITY_UNSAFE_PATH,
          `Original ZCode data directory not found: ${detected.defaultDir}`,
        );
      }
      candidateDir = detected.detectedDir;
    }

    const { sourceDir, sourcePaths } = await resolveValidatedSource(candidateDir);
    const warnings: string[] = [];
    const { projectCount, sessionCount } = await countSourceSessions(sourcePaths, warnings);
    const [
      settingsFile,
      providerFile,
      credentialKeys,
      agentAssetFiles,
      cliConfigFile,
      memoryFiles,
    ] = await Promise.all([
      readSourceJsonObjectIfExists(sourcePaths.settingsFilePath, "source settings file", warnings),
      readSourceJsonObjectIfExists(
        sourcePaths.providerConfigFilePath,
        "source provider config file",
        warnings,
      ),
      // 扫描阶段只读取凭据 JSON 键名统计便携 API Key 数量，绝不解密或访问系统钥匙串。
      readPortableCredentialKeyNames(sourcePaths.credentialsFilePath, warnings),
      collectPortableAssetFiles(sourcePaths.dataRootDir, "agentAssets"),
      readSourceJsonObjectIfExists(
        sourcePaths.cliConfigFilePath,
        "source cli config file",
        warnings,
      ),
      collectPortableAssetFiles(sourcePaths.dataRootDir, "memories"),
    ]);
    const settingsFieldCount = settingsFile.exists
      ? Object.keys(sanitizeSettingsObject(settingsFile.data).sanitized).length
      : 0;
    const sanitizedProviders = providerFile.exists
      ? sanitizeProviderConfigObject(providerFile.data, { includeApiKeys: true })
      : null;
    if (sanitizedProviders) warnings.push(...sanitizedProviders.warnings);
    const apiKeyCount = (sanitizedProviders?.apiKeyCount ?? 0) + credentialKeys.length;
    const extractedCli = cliConfigFile.exists ? extractPortableCliConfig(cliConfigFile.data) : null;
    if (extractedCli && extractedCli.filteredPluginIds.length > 0) {
      warnings.push(
        `Excluded removed official plugin entries: ${extractedCli.filteredPluginIds.join(", ")}`,
      );
    }
    const agentAssetCount =
      agentAssetFiles.length +
      (extractedCli ? countPortableCliConfigEntries(extractedCli.extracted) : 0);
    const summary: DataPortabilityLocalSummary = {
      projectCount,
      sessionCount,
      hasSettings: settingsFieldCount > 0,
      settingsFieldCount,
      providerCount: sanitizedProviders?.providerCount ?? 0,
      apiKeyCount,
      agentAssetCount,
      memoryWorkspaceCount: countMemoryWorkspaces(memoryFiles),
    };
    return { sourceDir, summary, hasApiKeys: apiKeyCount > 0, warnings };
  }

  async function executeModules(
    src: LocalDataPaths,
    dst: LocalDataPaths,
    sel: DataPortabilityModuleSelection,
    strategy: DataPortabilityConflictStrategy,
    mode: MigrationMode,
    warnings: string[],
  ): Promise<DataPortabilityModuleDryRunRow[]> {
    const out: DataPortabilityModuleDryRunRow[] = [];
    if (sel.sessions) out.push(await runSessionsStep(src, dst, mode, warnings));
    if (sel.settings) out.push(await runSettingsStep(src, dst, strategy, mode, warnings));
    if (sel.providers) out.push(await runProvidersStep(src, dst, sel, strategy, mode, warnings));
    if (sel.agentAssets) out.push(await runAgentAssetsStep(src, dst, strategy, mode, warnings));
    if (sel.memories) out.push(await runMemoriesStep(src, dst, strategy, mode, warnings));
    return out;
  }

  async function previewZCodeMigration(
    request: ZCodeMigrationRequest,
  ): Promise<DataPortabilityDryRunReport> {
    const selection = normalizeDataPortabilitySelection(request.selection);
    const { sourcePaths, targetPaths } = await resolveValidatedSource(request.sourceDir);
    const warnings: string[] = [];
    const modules = await executeModules(
      sourcePaths,
      targetPaths,
      selection,
      request.strategy,
      "preview",
      warnings,
    );
    return {
      strategy: request.strategy,
      modules,
      warnings,
      ...(selection.includeApiKeys ? { requiresKeychainConsent: true } : {}),
    };
  }

  async function applyZCodeMigration(
    request: ZCodeMigrationRequest,
  ): Promise<DataPortabilityApplyResult> {
    const selection = normalizeDataPortabilitySelection(request.selection);
    // 显式授权校验必须早于任何钥匙串读取、快照创建与目标目录写入。
    if (selection.includeApiKeys && request.keychainConsentConfirmed !== true) {
      throw new DataPortabilityError(
        KEYCHAIN_CONSENT_REQUIRED,
        "Explicit user consent is required before reading original ZCode credentials",
      );
    }
    const { sourcePaths, targetPaths } = await resolveValidatedSource(request.sourceDir);
    if (!DATA_PORTABILITY_MODULE_IDS.some((id) => selection[id])) {
      throw new Error("At least one module must be selected for migration");
    }
    await assertSelectedSourceFilesRegular(sourcePaths, selection);
    const snapshotDir = await createPreImportLocalSnapshot(targetPaths, selection);
    const warnings: string[] = [];
    const modules = await executeModules(
      sourcePaths,
      targetPaths,
      selection,
      request.strategy,
      "apply",
      warnings,
    );
    const restartRecommended = modules.some(
      (r) =>
        r.willAdd > 0 ||
        r.willOverwrite > 0 ||
        (r.apiKeyAddCount ?? 0) > 0 ||
        (r.apiKeyOverwriteCount ?? 0) > 0,
    );
    return { snapshotDir, modules, warnings, restartRecommended };
  }

  return { detectZCodeSource, scanZCodeSource, previewZCodeMigration, applyZCodeMigration };
}
