import { DatabaseSync } from "node:sqlite";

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

const CLI_SESSION_PURGE_TABLES: ReadonlySet<string> = new Set<string>(CLI_DB_MERGE_TABLES);

export interface TableColumnInfo {
  name: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

export function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

export function escapeSqlString(value: string): string {
  return value.replaceAll("'", "''");
}

export function toCount(value: unknown): number {
  if (typeof value === "bigint") {
    return Number(value);
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  return 0;
}

export function listTables(db: DatabaseSync, schema: "main" | "src"): Set<string> {
  const rows = db
    .prepare(
      `SELECT name FROM ${schema}.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
    )
    .all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

export function readTableColumns(
  db: DatabaseSync,
  schema: "main" | "src",
  table: string,
): TableColumnInfo[] {
  return db
    .prepare(`PRAGMA ${schema}.table_info(${quoteIdentifier(table)})`)
    .all() as unknown as TableColumnInfo[];
}

export function hasColumns(
  db: DatabaseSync,
  schema: "main" | "src",
  table: string,
  requiredColumns: readonly string[],
): boolean {
  const existing = new Set(readTableColumns(db, schema, table).map((col) => col.name));
  return requiredColumns.every((column) => existing.has(column));
}

export function buildPurgeGuardPredicate(
  table: string,
  targetTables: ReadonlySet<string>,
  commonColumnSet: ReadonlySet<string>,
  hasSessionPurgeSessionId: boolean,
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
  if (hasSessionPurgeSessionId) {
    const quotedTable = quoteIdentifier(table);
    const guards: string[] = [];
    if (table === "session") {
      if (commonColumnSet.has("id")) {
        guards.push(
          `NOT EXISTS (SELECT 1 FROM main."session_purge" AS sp WHERE sp."session_id" = src."session"."id")`,
        );
      }
      if (commonColumnSet.has("parent_id")) {
        guards.push(
          `NOT EXISTS (SELECT 1 FROM main."session_purge" AS sp WHERE sp."session_id" = src."session"."parent_id")`,
        );
      }
    } else if (CLI_SESSION_PURGE_TABLES.has(table)) {
      if (commonColumnSet.has("session_id")) {
        guards.push(
          `NOT EXISTS (SELECT 1 FROM main."session_purge" AS sp WHERE sp."session_id" = src.${quotedTable}."session_id")`,
        );
      }
      if (commonColumnSet.has("parent_session_id")) {
        guards.push(
          `NOT EXISTS (SELECT 1 FROM main."session_purge" AS sp WHERE sp."session_id" = src.${quotedTable}."parent_session_id")`,
        );
      }
    }
    if (guards.length > 0) {
      return guards.join(" AND ");
    }
  }
  return null;
}

export function remapConflictingProjectsInSnapshot(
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
    const targetHasProjectRoots = targetTables.has("project_roots");
    const shouldDemotePrimary =
      canRemapProjectRoots &&
      targetHasProjectRoots &&
      hasColumns(targetDb, "main", "project_roots", ["project_id", "is_primary"]) &&
      hasColumns(snapshotDb, "main", "project_roots", ["is_primary"]);
    const shouldShiftPosition =
      canRemapProjectRoots &&
      targetHasProjectRoots &&
      hasColumns(targetDb, "main", "project_roots", ["project_id", "position"]) &&
      hasColumns(snapshotDb, "main", "project_roots", ["position"]);
    const snapshotHasRootPath =
      canRemapProjectRoots && hasColumns(snapshotDb, "main", "project_roots", ["root_path"]);
    const canRemapTasks =
      sourceTables.has("tasks") && hasColumns(snapshotDb, "main", "tasks", ["project_id"]);
    const canRemapAutomations =
      sourceTables.has("automations") &&
      hasColumns(snapshotDb, "main", "automations", ["project_id"]);

    const hasPrimaryByTarget = new Map<string, boolean>();
    const nextPosByTarget = new Map<string, number | null>();
    if (shouldDemotePrimary) {
      const stmt = targetDb.prepare(
        `SELECT 1 AS found FROM main."project_roots" WHERE "project_id" = ? AND "is_primary" = 1 LIMIT 1`,
      );
      for (const { toProjectId } of remaps) {
        if (!hasPrimaryByTarget.has(toProjectId)) {
          hasPrimaryByTarget.set(toProjectId, Boolean(stmt.get(toProjectId)));
        }
      }
    }
    if (shouldShiftPosition) {
      const stmt = targetDb.prepare(
        `SELECT MAX("position") AS max_pos FROM main."project_roots" WHERE "project_id" = ?`,
      );
      for (const { toProjectId } of remaps) {
        if (!nextPosByTarget.has(toProjectId)) {
          const row = stmt.get(toProjectId) as { max_pos: number | bigint | null } | undefined;
          const hasMax = row?.max_pos !== null && row?.max_pos !== undefined;
          nextPosByTarget.set(toProjectId, hasMax ? toCount(row!.max_pos) + 1 : null);
        }
      }
    }

    snapshotDb.exec("PRAGMA foreign_keys = OFF");
    snapshotDb.exec("BEGIN IMMEDIATE");
    try {
      const demotePrimary = shouldDemotePrimary
        ? snapshotDb.prepare(`UPDATE "project_roots" SET "is_primary" = 0 WHERE "project_id" = ?`)
        : null;
      const checkSrcPrimary = shouldDemotePrimary
        ? snapshotDb.prepare(
            `SELECT 1 AS found FROM "project_roots" WHERE "project_id" = ? AND "is_primary" = 1 LIMIT 1`,
          )
        : null;
      const listSrcRoots =
        shouldShiftPosition && snapshotHasRootPath
          ? snapshotDb.prepare(
              `SELECT "root_path" FROM "project_roots" WHERE "project_id" = ? ORDER BY "position" ASC, "root_path" ASC`,
            )
          : null;
      const updateRootPosition =
        shouldShiftPosition && snapshotHasRootPath
          ? snapshotDb.prepare(
              `UPDATE "project_roots" SET "position" = ? WHERE "project_id" = ? AND "root_path" = ?`,
            )
          : null;
      const getSrcPosBounds =
        shouldShiftPosition && !snapshotHasRootPath
          ? snapshotDb.prepare(
              `SELECT MIN("position") AS min_pos, MAX("position") AS max_pos FROM "project_roots" WHERE "project_id" = ?`,
            )
          : null;
      const shiftRootPositions =
        shouldShiftPosition && !snapshotHasRootPath
          ? snapshotDb.prepare(
              `UPDATE "project_roots" SET "position" = "position" + ? WHERE "project_id" = ?`,
            )
          : null;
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
        if (demotePrimary && checkSrcPrimary) {
          if (hasPrimaryByTarget.get(toProjectId)) {
            demotePrimary.run(fromProjectId);
          } else if (checkSrcPrimary.get(fromProjectId)) {
            hasPrimaryByTarget.set(toProjectId, true);
          }
        }
        const nextPos = nextPosByTarget.get(toProjectId) ?? null;
        if (nextPos !== null) {
          if (listSrcRoots && updateRootPosition) {
            const srcRoots = listSrcRoots.all(fromProjectId) as Array<{ root_path: string }>;
            let cursor = nextPos;
            for (const rootRow of srcRoots) {
              updateRootPosition.run(cursor, fromProjectId, rootRow.root_path);
              cursor += 1;
            }
            nextPosByTarget.set(toProjectId, cursor);
          } else if (getSrcPosBounds && shiftRootPositions) {
            const bounds = getSrcPosBounds.get(fromProjectId) as
              | { min_pos: number | bigint | null; max_pos: number | bigint | null }
              | undefined;
            if (
              bounds?.min_pos !== null &&
              bounds?.min_pos !== undefined &&
              bounds?.max_pos !== null &&
              bounds?.max_pos !== undefined
            ) {
              const shift = nextPos - Math.min(0, toCount(bounds.min_pos));
              shiftRootPositions.run(shift, fromProjectId);
              nextPosByTarget.set(toProjectId, toCount(bounds.max_pos) + shift + 1);
            }
          }
        }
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
