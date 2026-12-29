import type {
  BackupExportRequest,
  BackupExportResult,
  BackupInspectRequest,
  BackupInspectResult,
  BackupRestoreRequest,
  DataPortabilityApplyResult,
  DataPortabilityDryRunReport,
  DataPortabilityLocalSummary,
  ZCodeMigrationRequest,
  ZCodeSourceDetectionResult,
  ZCodeSourceScanRequest,
  ZCodeSourceScanResult,
} from "@zcode/shared";
import { createServiceDescriptor } from "#src/descriptors.js";

/**
 * 本机数据备份、还原与外部 ZCode 数据迁移服务契约。
 * 仅由桌面本机 Host 注册，不进入远程 workspace RPC 合同或手机白名单。
 */
export interface IDataPortabilityService {
  getLocalSummary(): Promise<DataPortabilityLocalSummary>;
  exportBackup(request: BackupExportRequest): Promise<BackupExportResult>;
  inspectBackup(request: BackupInspectRequest): Promise<BackupInspectResult>;
  previewBackupRestore(request: BackupRestoreRequest): Promise<DataPortabilityDryRunReport>;
  applyBackupRestore(request: BackupRestoreRequest): Promise<DataPortabilityApplyResult>;
  detectZCodeSource(): Promise<ZCodeSourceDetectionResult>;
  scanZCodeSource(request: ZCodeSourceScanRequest): Promise<ZCodeSourceScanResult>;
  previewZCodeMigration(request: ZCodeMigrationRequest): Promise<DataPortabilityDryRunReport>;
  applyZCodeMigration(request: ZCodeMigrationRequest): Promise<DataPortabilityApplyResult>;
}

export const IDataPortabilityService =
  createServiceDescriptor<IDataPortabilityService>("data-portability");
