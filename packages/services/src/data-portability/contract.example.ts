/**
 * data-portability-service 标准调用示例：先检视归档，再预演合并统计，确认后执行还原。
 */
import type {
  DataPortabilityConflictStrategy,
  DataPortabilityModuleSelection,
} from "@zcode/shared";
import type { IDataPortabilityService } from "./contract.js";

export async function exampleRestoreBackup(params: {
  service: IDataPortabilityService;
  archivePath: string;
  password?: string;
  selection: DataPortabilityModuleSelection;
  strategy: DataPortabilityConflictStrategy;
}): Promise<void> {
  const inspectResult = await params.service.inspectBackup({
    archivePath: params.archivePath,
    password: params.password,
  });
  if (inspectResult.status !== "ready") {
    throw new Error(`backup inspect failed: ${inspectResult.status}`);
  }
  await params.service.previewBackupRestore({
    archivePath: params.archivePath,
    password: params.password,
    selection: params.selection,
    strategy: params.strategy,
  });
  await params.service.applyBackupRestore({
    archivePath: params.archivePath,
    password: params.password,
    selection: params.selection,
    strategy: params.strategy,
  });
}
