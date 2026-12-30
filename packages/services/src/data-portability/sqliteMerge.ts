import { copyFile, lstat, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DATA_PORTABILITY_UNSAFE_PATH } from "@zcode/shared";
import { DataPortabilityError } from "./errors.js";

export const TASKS_INDEX_MERGE_TABLES = [
  "hosts",
  "projects",
  "project_roots",
  "task_groups",
  "tasks",
  "task_group_members",
  "task_group_admissions",
  "task_group_view_node_orders",
  "task_group_workspace_bootstraps",
  "automations",
  "automation_runs",
  "session_creation_commands",
] as const;

export const TASKS_INDEX_EXCLUDED_TABLES: ReadonlySet<string> = new Set([
  "off_peak_tasks",
  "task_purge",
  "schema_migration",
  "tasks_schema_migration",
]);

export const CLI_DB_MERGE_TABLES = [
  "session",
  "message",
  "part",
  "todo",
  "model_usage",
  "input_history",
  "permission",
  "local_setting",
  "session_entry",
  "session_input",
] as const;

export const CLI_DB_EXCLUDED_TABLES: ReadonlySet<string> = new Set(["schema_migration"]);

export interface SqliteMergeOptions {
  readonly tables: readonly string[];
  readonly excludedTables: ReadonlySet<string>;
}

export const TASKS_INDEX_MERGE_OPTIONS: SqliteMergeOptions = {
  tables: TASKS_INDEX_MERGE_TABLES,
  excludedTables: TASKS_INDEX_EXCLUDED_TABLES,
};

export const CLI_DB_MERGE_OPTIONS: SqliteMergeOptions = {
  tables: CLI_DB_MERGE_TABLES,
  excludedTables: CLI_DB_EXCLUDED_TABLES,
};

export interface SqliteTableMergeStat {
  table: string;
  sourceRows: number;
  willAdd: number;
  willSkip: number;
}

export interface SqliteMergeResult {
  tables: SqliteTableMergeStat[];
  totalSourceRows: number;
  totalWillAdd: number;
  totalWillSkip: number;
  warnings: string[];
}

interface TableColumnInfo {
  name: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

interface IndexListRow {
  name: string;
  unique: number;
  partial: number;
}

interface IndexInfoRow {
  seqno: number;
  name: string | null;
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function escapeSqlString(value: string): string {
  return value.replaceAll("'", "''");
}

function toCount(value: unknown): number {
  if (typeof value === "bigint") {
    return Number(value);
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  return 0;
}

async function assertRegularFileIfPresent(filePath: string, required: boolean): Promise<boolean> {
  try {
    const info = await lstat(filePath);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new DataPortabilityError(
        DATA_PORTABILITY_UNSAFE_PATH,
        `Refusing non-regular sqlite file: ${filePath}`,
      );
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      if (required) {
        throw error;
      }
      return false;
    }
    throw error;
  }
}

function vacuumIntoSnapshot(dbPath: string, snapshotPath: string, readOnly: boolean): void {
  const db = new DatabaseSync(dbPath, { readOnly });
  try {
    db.exec(`VACUUM INTO '${escapeSqlString(snapshotPath)}'`);
  } finally {
    db.close();
  }
}

/**
 * 为源 SQLite 数据库生成单文件一致热备快照（`VACUUM INTO`），绝不修改源库。
 * 当源目录只读导致无法直接以只读句柄打开 WAL 库时，回退将主库与 `-wal`/`-shm` 复制到
 * 隔离临时目录后执行 `VACUUM INTO`。
 */
export async function createConsistentSqliteSnapshot(
  sourceDbPath: string,
  snapshotPath: string,
): Promise<void> {
  const resolvedSource = resolve(sourceDbPath);
  const resolvedSnapshot = resolve(snapshotPath);
  await assertRegularFileIfPresent(resolvedSource, true);
  await assertRegularFileIfPresent(`${resolvedSource}-wal`, false);
  await assertRegularFileIfPresent(`${resolvedSource}-shm`, false);

  await mkdir(dirname(resolvedSnapshot), { recursive: true });
  const tempSnapshot = join(
    dirname(resolvedSnapshot),
    `.${basename(resolvedSnapshot)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
  );

  try {
    let succeeded = false;
    try {
      vacuumIntoSnapshot(resolvedSource, tempSnapshot, true);
      succeeded = true;
    } catch {
      await rm(tempSnapshot, { force: true }).catch(() => undefined);
    }

    if (!succeeded) {
      const isolatedDir = await mkdtemp(join(tmpdir(), "harnex-sqlite-snapshot-"));
      try {
        const copiedMain = join(isolatedDir, basename(resolvedSource));
        await copyFile(resolvedSource, copiedMain);
        for (const suffix of ["-wal", "-shm"]) {
          const sidecar = `${resolvedSource}${suffix}`;
          if (await assertRegularFileIfPresent(sidecar, false)) {
            await copyFile(sidecar, `${copiedMain}${suffix}`);
          }
        }
        vacuumIntoSnapshot(copiedMain, tempSnapshot, false);
      } finally {
        await rm(isolatedDir, { recursive: true, force: true });
      }
    }

    await rename(tempSnapshot, resolvedSnapshot);
  } catch (error) {
    await rm(tempSnapshot, { force: true }).catch(() => undefined);
    throw error;
  }
}

function listTables(db: DatabaseSync, schema: "main" | "src"): Set<string> {
  const rows = db
    .prepare(
      `SELECT name FROM ${schema}.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
    )
    .all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

function readTableColumns(
  db: DatabaseSync,
  schema: "main" | "src",
  table: string,
): TableColumnInfo[] {
  return db
    .prepare(`PRAGMA ${schema}.table_info(${quoteIdentifier(table)})`)
    .all() as unknown as TableColumnInfo[];
}

function readUniqueKeySets(
  db: DatabaseSync,
  schema: "main" | "src",
  table: string,
  targetColumns: readonly TableColumnInfo[],
  commonColumnSet: ReadonlySet<string>,
): string[][] {
  const keySets: string[][] = [];
  const pkCols = targetColumns
    .filter((col) => col.pk > 0)
    .sort((left, right) => left.pk - right.pk)
    .map((col) => col.name);
  if (pkCols.length > 0 && pkCols.every((name) => commonColumnSet.has(name))) {
    keySets.push(pkCols);
  }

  const indexes = db
    .prepare(`PRAGMA ${schema}.index_list(${quoteIdentifier(table)})`)
    .all() as unknown as IndexListRow[];
  for (const index of indexes) {
    if (index.unique !== 1 || index.partial === 1) {
      continue;
    }
    const indexCols = (
      db
        .prepare(`PRAGMA ${schema}.index_info(${quoteIdentifier(index.name)})`)
        .all() as unknown as IndexInfoRow[]
    )
      .sort((left, right) => left.seqno - right.seqno)
      .map((row) => row.name)
      .filter((name): name is string => typeof name === "string");
    if (indexCols.length > 0 && indexCols.every((name) => commonColumnSet.has(name))) {
      keySets.push(indexCols);
    }
  }

  return keySets;
}

function buildPurgeGuardPredicate(
  table: string,
  targetTables: ReadonlySet<string>,
  commonColumnSet: ReadonlySet<string>,
): string | null {
  // 目标库 task_purge_insert_guard 会对已永久删除的任务执行 RAISE(ABORT)，
  // 合并 tasks 前过滤掉已永久删除键，避免复活旧会话或中止整笔合并事务。
  if (
    table === "tasks" &&
    targetTables.has("task_purge") &&
    commonColumnSet.has("workspace_key") &&
    commonColumnSet.has("task_id")
  ) {
    return `NOT EXISTS (SELECT 1 FROM main."task_purge" AS tp WHERE tp."workspace_key" = src."tasks"."workspace_key" AND tp."task_id" = src."tasks"."task_id" AND tp."state" = 'deleted')`;
  }
  return null;
}

function summarizeTables(
  tables: readonly SqliteTableMergeStat[],
  warnings: string[],
): SqliteMergeResult {
  let totalSourceRows = 0;
  let totalWillAdd = 0;
  let totalWillSkip = 0;
  for (const row of tables) {
    totalSourceRows += row.sourceRows;
    totalWillAdd += row.willAdd;
    totalWillSkip += row.willSkip;
  }
  return {
    tables: [...tables],
    totalSourceRows,
    totalWillAdd,
    totalWillSkip,
    warnings,
  };
}

function resolveCommonColumns(
  sourceCols: readonly TableColumnInfo[],
  targetCols: readonly TableColumnInfo[],
): { commonCols: string[]; missingRequiredTargetCols: string[] } {
  const sourceColSet = new Set(sourceCols.map((col) => col.name));
  const commonCols = targetCols.map((col) => col.name).filter((name) => sourceColSet.has(name));
  const missingRequiredTargetCols = targetCols
    .filter((col) => !sourceColSet.has(col.name) && col.notnull === 1 && col.dflt_value === null)
    .map((col) => col.name);
  return { commonCols, missingRequiredTargetCols };
}

const MIGRATION_LEDGER_TABLES = ["schema_migration", "tasks_schema_migration"] as const;

function hasColumns(
  db: DatabaseSync,
  schema: "main" | "src",
  table: string,
  requiredColumns: readonly string[],
): boolean {
  const existing = new Set(readTableColumns(db, schema, table).map((col) => col.name));
  return requiredColumns.every((column) => existing.has(column));
}

function copyFullSchemaAndLedgersFromAttachedSource(db: DatabaseSync): void {
  // 全新目标库必须携带完整 DDL（含索引与触发器）以及迁移账本行，
  // 否则后续启动迁移器会在空账本上重复建表并报 table already exists。
  const objectTypes = ["table", "index", "trigger"] as const;
  for (const objectType of objectTypes) {
    const rows = db
      .prepare(
        `SELECT name, sql FROM src.sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL`,
      )
      .all(objectType) as Array<{ name: string; sql: string }>;
    for (const row of rows) {
      db.exec(row.sql);
    }
  }

  const sourceTables = listTables(db, "src");
  const targetTables = listTables(db, "main");
  for (const ledgerTable of MIGRATION_LEDGER_TABLES) {
    if (!sourceTables.has(ledgerTable) || !targetTables.has(ledgerTable)) {
      continue;
    }
    const { commonCols } = resolveCommonColumns(
      readTableColumns(db, "src", ledgerTable),
      readTableColumns(db, "main", ledgerTable),
    );
    if (commonCols.length === 0) {
      continue;
    }
    const quotedTable = quoteIdentifier(ledgerTable);
    const colListSql = commonCols.map(quoteIdentifier).join(", ");
    db.exec(
      `INSERT OR IGNORE INTO main.${quotedTable} (${colListSql}) SELECT ${colListSql} FROM src.${quotedTable}`,
    );
  }
}

function remapConflictingProjectsInSnapshot(
  sourceSnapshotPath: string,
  targetDb: DatabaseSync,
): number {
  const targetTables = listTables(targetDb, "main");
  if (
    !targetTables.has("projects") ||
    !hasColumns(targetDb, "main", "projects", ["project_id", "host_id", "name", "deleted"])
  ) {
    return 0;
  }

  const targetActiveRows = targetDb
    .prepare(`SELECT "project_id", "host_id", "name" FROM main."projects" WHERE "deleted" = 0`)
    .all() as Array<{ project_id: string; host_id: string; name: string }>;
  if (targetActiveRows.length === 0) {
    return 0;
  }

  const targetProjectIdByKey = new Map<string, string>();
  for (const row of targetActiveRows) {
    targetProjectIdByKey.set(JSON.stringify([row.host_id, row.name]), row.project_id);
  }

  const snapshotDb = new DatabaseSync(sourceSnapshotPath);
  try {
    const sourceTables = listTables(snapshotDb, "main");
    if (
      !sourceTables.has("projects") ||
      !hasColumns(snapshotDb, "main", "projects", ["project_id", "host_id", "name", "deleted"])
    ) {
      return 0;
    }

    const sourceActiveRows = snapshotDb
      .prepare(`SELECT "project_id", "host_id", "name" FROM main."projects" WHERE "deleted" = 0`)
      .all() as Array<{ project_id: string; host_id: string; name: string }>;
    const remaps: Array<{ fromProjectId: string; toProjectId: string }> = [];
    for (const row of sourceActiveRows) {
      const targetProjectId = targetProjectIdByKey.get(JSON.stringify([row.host_id, row.name]));
      if (targetProjectId && targetProjectId !== row.project_id) {
        remaps.push({ fromProjectId: row.project_id, toProjectId: targetProjectId });
      }
    }
    if (remaps.length === 0) {
      return 0;
    }

    // 仅改写隔离临时源快照中的引用列，不删除快照 projects 冲突行，确保预览与合入都计入 willSkip。
    const canRemapProjectRoots =
      sourceTables.has("project_roots") &&
      hasColumns(snapshotDb, "main", "project_roots", ["project_id"]);
    const canRemapTasks =
      sourceTables.has("tasks") && hasColumns(snapshotDb, "main", "tasks", ["project_id"]);
    const canRemapAutomations =
      sourceTables.has("automations") &&
      hasColumns(snapshotDb, "main", "automations", ["project_id"]);

    snapshotDb.exec("PRAGMA foreign_keys = OFF");
    snapshotDb.exec("BEGIN IMMEDIATE");
    try {
      const updateProjectRoots = canRemapProjectRoots
        ? snapshotDb.prepare(
            `UPDATE OR IGNORE "project_roots" SET "project_id" = ? WHERE "project_id" = ?`,
          )
        : null;
      const deleteDupProjectRoots = canRemapProjectRoots
        ? snapshotDb.prepare(`DELETE FROM "project_roots" WHERE "project_id" = ?`)
        : null;
      const updateTasks = canRemapTasks
        ? snapshotDb.prepare(`UPDATE "tasks" SET "project_id" = ? WHERE "project_id" = ?`)
        : null;
      const updateAutomations = canRemapAutomations
        ? snapshotDb.prepare(`UPDATE "automations" SET "project_id" = ? WHERE "project_id" = ?`)
        : null;

      for (const { fromProjectId, toProjectId } of remaps) {
        updateProjectRoots?.run(toProjectId, fromProjectId);
        deleteDupProjectRoots?.run(fromProjectId);
        updateTasks?.run(toProjectId, fromProjectId);
        updateAutomations?.run(toProjectId, fromProjectId);
      }
      snapshotDb.exec("COMMIT");
    } catch (error) {
      try {
        snapshotDb.exec("ROLLBACK");
      } catch {
        // ignore rollback errors so original failure surfaces
      }
      throw error;
    }
    return remaps.length;
  } finally {
    snapshotDb.close();
  }
}

async function openReadOnlyTargetHandle(
  targetDbPath: string,
  tempDir: string,
): Promise<DatabaseSync> {
  try {
    return new DatabaseSync(targetDbPath, { readOnly: true });
  } catch {
    const targetSnapshot = join(tempDir, "target-snapshot.sqlite");
    await createConsistentSqliteSnapshot(targetDbPath, targetSnapshot);
    return new DatabaseSync(targetSnapshot, { readOnly: true });
  }
}

/**
 * 只读零写入预演 SQLite 增量合并：通过临时源快照与只读目标句柄估算新增与跳过行数。
 */
export async function previewSqliteMerge(
  sourceDbPath: string,
  targetDbPath: string,
  options: SqliteMergeOptions,
): Promise<SqliteMergeResult> {
  const resolvedSource = resolve(sourceDbPath);
  const resolvedTarget = resolve(targetDbPath);
  const tempDir = await mkdtemp(join(tmpdir(), "harnex-sqlite-preview-"));
  const sourceSnapshotPath = join(tempDir, "source-snapshot.sqlite");
  const warnings: string[] = [];

  try {
    await createConsistentSqliteSnapshot(resolvedSource, sourceSnapshotPath);
    const targetExists = await assertRegularFileIfPresent(resolvedTarget, false);

    if (!targetExists) {
      const sourceDb = new DatabaseSync(sourceSnapshotPath, { readOnly: true });
      try {
        const sourceTables = listTables(sourceDb, "main");
        const stats: SqliteTableMergeStat[] = [];
        for (const table of options.tables) {
          if (options.excludedTables.has(table) || !sourceTables.has(table)) {
            continue;
          }
          const row = sourceDb
            .prepare(`SELECT COUNT(*) AS count FROM main.${quoteIdentifier(table)}`)
            .get() as { count: number | bigint };
          const count = toCount(row?.count);
          stats.push({ table, sourceRows: count, willAdd: count, willSkip: 0 });
        }
        return summarizeTables(stats, warnings);
      } finally {
        sourceDb.close();
      }
    }

    const targetDb = await openReadOnlyTargetHandle(resolvedTarget, tempDir);
    try {
      // 在 ATTACH 前先在隔离临时源快照中重映射同名活跃项目引用，使预览计数与实际合入一致。
      remapConflictingProjectsInSnapshot(sourceSnapshotPath, targetDb);
      targetDb.exec(`ATTACH DATABASE '${escapeSqlString(sourceSnapshotPath)}' AS src`);
      const sourceTables = listTables(targetDb, "src");
      const targetTables = listTables(targetDb, "main");
      const stats: SqliteTableMergeStat[] = [];

      for (const table of options.tables) {
        if (
          options.excludedTables.has(table) ||
          !sourceTables.has(table) ||
          !targetTables.has(table)
        ) {
          continue;
        }
        const sourceCols = readTableColumns(targetDb, "src", table);
        const targetCols = readTableColumns(targetDb, "main", table);
        const { commonCols, missingRequiredTargetCols } = resolveCommonColumns(
          sourceCols,
          targetCols,
        );
        if (commonCols.length === 0) {
          warnings.push(`Skipped table ${table}: no common columns`);
          continue;
        }
        if (missingRequiredTargetCols.length > 0) {
          warnings.push(
            `Skipped table ${table}: missing required target columns (${missingRequiredTargetCols.join(", ")})`,
          );
          continue;
        }

        const quotedTable = quoteIdentifier(table);
        const countRow = targetDb
          .prepare(`SELECT COUNT(*) AS count FROM src.${quotedTable}`)
          .get() as { count: number | bigint };
        const sourceRows = toCount(countRow?.count);
        if (sourceRows === 0) {
          stats.push({ table, sourceRows: 0, willAdd: 0, willSkip: 0 });
          continue;
        }

        const commonColSet = new Set(commonCols);
        const keySets = readUniqueKeySets(targetDb, "main", table, targetCols, commonColSet);
        const conditions: string[] = [];
        const purgeGuard = buildPurgeGuardPredicate(table, targetTables, commonColSet);
        if (purgeGuard) {
          conditions.push(`NOT (${purgeGuard})`);
        }
        if (
          table === "projects" &&
          commonColSet.has("host_id") &&
          commonColSet.has("name") &&
          commonColSet.has("deleted")
        ) {
          conditions.push(
            `(src."projects"."deleted" = 0 AND EXISTS (SELECT 1 FROM main."projects" WHERE main."projects"."deleted" = 0 AND main."projects"."host_id" = src."projects"."host_id" AND main."projects"."name" = src."projects"."name"))`,
          );
        }
        for (const keyCols of keySets) {
          const joinExpr = keyCols
            .map((col) => {
              const qCol = quoteIdentifier(col);
              return `(main.${quotedTable}.${qCol} IS NOT NULL AND src.${quotedTable}.${qCol} IS NOT NULL AND main.${quotedTable}.${qCol} = src.${quotedTable}.${qCol})`;
            })
            .join(" AND ");
          conditions.push(`EXISTS (SELECT 1 FROM main.${quotedTable} WHERE ${joinExpr})`);
        }

        let willSkip = 0;
        if (conditions.length > 0) {
          const skipRow = targetDb
            .prepare(
              `SELECT COUNT(*) AS count FROM src.${quotedTable} WHERE ${conditions.join(" OR ")}`,
            )
            .get() as { count: number | bigint };
          willSkip = toCount(skipRow?.count);
        }
        const willAdd = Math.max(0, sourceRows - willSkip);
        stats.push({ table, sourceRows, willAdd, willSkip });
      }

      targetDb.exec("DETACH DATABASE src");
      return summarizeTables(stats, warnings);
    } finally {
      targetDb.close();
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

/**
 * 在单一写事务内将源库快照按外键顺序与动态列交集 `INSERT OR IGNORE` 合并到目标库。
 * 重复执行幂等，不会覆盖或删除目标库既有行。
 */
export async function applySqliteMerge(
  sourceDbPath: string,
  targetDbPath: string,
  options: SqliteMergeOptions,
): Promise<SqliteMergeResult> {
  const resolvedSource = resolve(sourceDbPath);
  const resolvedTarget = resolve(targetDbPath);
  const tempDir = await mkdtemp(join(tmpdir(), "harnex-sqlite-merge-"));
  const sourceSnapshotPath = join(tempDir, "source-snapshot.sqlite");
  const warnings: string[] = [];

  try {
    await createConsistentSqliteSnapshot(resolvedSource, sourceSnapshotPath);
    const targetExists = await assertRegularFileIfPresent(resolvedTarget, false);
    if (!targetExists) {
      await mkdir(dirname(resolvedTarget), { recursive: true });
    }

    const targetDb = new DatabaseSync(resolvedTarget);
    let attached = false;
    let inTransaction = false;
    try {
      if (targetExists) {
        remapConflictingProjectsInSnapshot(sourceSnapshotPath, targetDb);
      }
      targetDb.exec(`ATTACH DATABASE '${escapeSqlString(sourceSnapshotPath)}' AS src`);
      attached = true;
      targetDb.exec("PRAGMA foreign_keys = ON");
      targetDb.exec("BEGIN IMMEDIATE");
      inTransaction = true;

      if (!targetExists) {
        copyFullSchemaAndLedgersFromAttachedSource(targetDb);
      }

      const sourceTables = listTables(targetDb, "src");
      const targetTables = listTables(targetDb, "main");
      const stats: SqliteTableMergeStat[] = [];

      for (const table of options.tables) {
        if (
          options.excludedTables.has(table) ||
          !sourceTables.has(table) ||
          !targetTables.has(table)
        ) {
          continue;
        }
        const sourceCols = readTableColumns(targetDb, "src", table);
        const targetCols = readTableColumns(targetDb, "main", table);
        const { commonCols, missingRequiredTargetCols } = resolveCommonColumns(
          sourceCols,
          targetCols,
        );
        if (commonCols.length === 0) {
          warnings.push(`Skipped table ${table}: no common columns`);
          continue;
        }
        if (missingRequiredTargetCols.length > 0) {
          warnings.push(
            `Skipped table ${table}: missing required target columns (${missingRequiredTargetCols.join(", ")})`,
          );
          continue;
        }

        const quotedTable = quoteIdentifier(table);
        const countRow = targetDb
          .prepare(`SELECT COUNT(*) AS count FROM src.${quotedTable}`)
          .get() as { count: number | bigint };
        const sourceRows = toCount(countRow?.count);
        const colListSql = commonCols.map(quoteIdentifier).join(", ");
        const commonColSet = new Set(commonCols);
        const purgeGuard = buildPurgeGuardPredicate(table, targetTables, commonColSet);
        const whereSql = purgeGuard ? ` WHERE ${purgeGuard}` : "";
        const result = targetDb
          .prepare(
            `INSERT OR IGNORE INTO main.${quotedTable} (${colListSql}) SELECT ${colListSql} FROM src.${quotedTable}${whereSql}`,
          )
          .run();
        const willAdd = toCount(result.changes);
        const willSkip = Math.max(0, sourceRows - willAdd);
        stats.push({ table, sourceRows, willAdd, willSkip });
      }

      targetDb.exec("COMMIT");
      inTransaction = false;
      targetDb.exec("DETACH DATABASE src");
      attached = false;
      return summarizeTables(stats, warnings);
    } catch (error) {
      if (inTransaction) {
        try {
          targetDb.exec("ROLLBACK");
        } catch {
          // ignore rollback errors so original failure surfaces
        }
      }
      if (attached) {
        try {
          targetDb.exec("DETACH DATABASE src");
        } catch {
          // ignore detach errors during unwind
        }
      }
      throw error;
    } finally {
      targetDb.close();
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
