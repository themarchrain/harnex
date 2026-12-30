import type { ICredentialService } from "#src/credential/credential.js";
import { createBackupRestoreEngine } from "./backupRestoreEngine.js";
import type { IDataPortabilityService } from "./contract.js";
import { createLocalDataPaths, type LocalDataPaths } from "./paths.js";
import type { OriginalZCodeKeyStore } from "./zcodeKeychainReader.js";
import { createZCodeMigrationEngine } from "./zcodeMigrationEngine.js";

export interface DataPortabilityServiceDependencies {
  readonly credentialService: Pick<ICredentialService, "load" | "save">;
  readonly appVersion: string;
  readonly getPaths?: () => LocalDataPaths;
  readonly getDefaultUserHomeDir?: () => string;
  readonly zcodeKeyStoreFactory?: (credentialsFilePath: string) => OriginalZCodeKeyStore;
  readonly now?: () => number;
}

/**
 * 组合本机备份还原引擎与原版 ZCode 只读迁移引擎，对外暴露完整服务门面。
 * 路径解析与钥匙串读取工厂支持注入，便于桌面 Host 装配及隔离沙箱验证。
 */
export function createDataPortabilityService(
  deps: DataPortabilityServiceDependencies,
): IDataPortabilityService {
  const getPaths = deps.getPaths ?? createLocalDataPaths;
  const backupRestore = createBackupRestoreEngine({
    getPaths,
    credentialService: deps.credentialService,
    appVersion: deps.appVersion,
    ...(deps.now ? { now: deps.now } : {}),
  });
  const zcodeMigration = createZCodeMigrationEngine({
    getTargetPaths: getPaths,
    targetCredentialService: deps.credentialService,
    ...(deps.getDefaultUserHomeDir ? { getDefaultUserHomeDir: deps.getDefaultUserHomeDir } : {}),
    ...(deps.zcodeKeyStoreFactory ? { zcodeKeyStoreFactory: deps.zcodeKeyStoreFactory } : {}),
  });

  return {
    getLocalSummary: () => backupRestore.getLocalSummary(),
    exportBackup: (request) => backupRestore.exportBackup(request),
    inspectBackup: (request) => backupRestore.inspectBackup(request),
    previewBackupRestore: (request) => backupRestore.previewBackupRestore(request),
    applyBackupRestore: (request) => backupRestore.applyBackupRestore(request),
    detectZCodeSource: () => zcodeMigration.detectZCodeSource(),
    scanZCodeSource: (request) => zcodeMigration.scanZCodeSource(request),
    previewZCodeMigration: (request) => zcodeMigration.previewZCodeMigration(request),
    applyZCodeMigration: (request) => zcodeMigration.applyZCodeMigration(request),
  };
}
