import { dirname, join, resolve } from "node:path";
import {
  getAppConfigDir,
  getCredentialsFilePath,
  getProviderWorkspaceConfigDir,
  getTasksIndexDatabasePath,
  getZCodeDataRootDir,
  resolveAgentUserInstructionsHomeDir,
} from "#src/paths.js";

/**
 * 数据移植操作涉及的全部本地路径集合。
 * 所有底层引擎只读取该对象，不直接依赖模块级默认家目录，便于隔离执行与测试。
 */
export interface LocalDataPaths {
  readonly dataRootDir: string;
  readonly settingsFilePath: string;
  readonly credentialsFilePath: string;
  readonly providerConfigFilePath: string;
  readonly tasksIndexDbPath: string;
  readonly cliDbPath: string;
  readonly cliConfigFilePath: string;
  readonly memoriesProjectsDir: string;
  readonly userHomeRootDir: string;
  readonly backupRootDir: string;
}

/**
 * 根据给定的数据根目录派生完整的隔离路径集合，不读取全局环境变量或默认家目录。
 */
export function createDataPathsFromRoot(
  dataRootDir: string,
  options?: {
    userHomeRootDir?: string;
    backupRootDir?: string;
  },
): LocalDataPaths {
  const root = resolve(dataRootDir);
  const v2Dir = join(root, "v2");
  const cliDir = join(root, "cli");
  return {
    dataRootDir: root,
    settingsFilePath: join(v2Dir, "setting.json"),
    credentialsFilePath: join(v2Dir, "credentials.json"),
    providerConfigFilePath: join(v2Dir, "provider_config.json"),
    tasksIndexDbPath: join(v2Dir, "tasks-index.sqlite"),
    cliDbPath: join(cliDir, "db", "db.sqlite"),
    cliConfigFilePath: join(cliDir, "config.json"),
    memoriesProjectsDir: join(cliDir, "memories", "projects"),
    userHomeRootDir: resolve(options?.userHomeRootDir ?? dirname(root)),
    backupRootDir: resolve(options?.backupRootDir ?? join(v2Dir, "backup")),
  };
}

/**
 * 解析本地数据路径：传入 `dataRootDir` 时全部子路径从该根派生；
 * 未传入的字段回退到宿主既有路径解析函数。
 */
export function createLocalDataPaths(overrides: Partial<LocalDataPaths> = {}): LocalDataPaths {
  if (overrides.dataRootDir) {
    const derived = createDataPathsFromRoot(overrides.dataRootDir, {
      userHomeRootDir: overrides.userHomeRootDir,
      backupRootDir: overrides.backupRootDir,
    });
    return {
      dataRootDir: derived.dataRootDir,
      settingsFilePath: overrides.settingsFilePath
        ? resolve(overrides.settingsFilePath)
        : derived.settingsFilePath,
      credentialsFilePath: overrides.credentialsFilePath
        ? resolve(overrides.credentialsFilePath)
        : derived.credentialsFilePath,
      providerConfigFilePath: overrides.providerConfigFilePath
        ? resolve(overrides.providerConfigFilePath)
        : derived.providerConfigFilePath,
      tasksIndexDbPath: overrides.tasksIndexDbPath
        ? resolve(overrides.tasksIndexDbPath)
        : derived.tasksIndexDbPath,
      cliDbPath: overrides.cliDbPath ? resolve(overrides.cliDbPath) : derived.cliDbPath,
      cliConfigFilePath: overrides.cliConfigFilePath
        ? resolve(overrides.cliConfigFilePath)
        : derived.cliConfigFilePath,
      memoriesProjectsDir: overrides.memoriesProjectsDir
        ? resolve(overrides.memoriesProjectsDir)
        : derived.memoriesProjectsDir,
      userHomeRootDir: derived.userHomeRootDir,
      backupRootDir: derived.backupRootDir,
    };
  }

  const dataRootDir = resolve(getZCodeDataRootDir());
  const appConfigDir = resolve(getAppConfigDir());
  const cliDir = resolve(getProviderWorkspaceConfigDir());
  // 与 settingService 保持一致：显式指定设置目录时，setting.json 与业务数据根分离解析。
  const settingsHome = process.env.HARNEX_DESKTOP_SETTINGS_HOME_DIR?.trim();
  const defaultSettingsFilePath = settingsHome
    ? join(settingsHome, ".harnex", "v2", "setting.json")
    : join(appConfigDir, "setting.json");
  return {
    dataRootDir,
    settingsFilePath: resolve(overrides.settingsFilePath ?? defaultSettingsFilePath),
    credentialsFilePath: resolve(overrides.credentialsFilePath ?? getCredentialsFilePath()),
    providerConfigFilePath: resolve(
      overrides.providerConfigFilePath ?? join(appConfigDir, "provider_config.json"),
    ),
    tasksIndexDbPath: resolve(overrides.tasksIndexDbPath ?? getTasksIndexDatabasePath()),
    cliDbPath: resolve(overrides.cliDbPath ?? join(cliDir, "db", "db.sqlite")),
    cliConfigFilePath: resolve(overrides.cliConfigFilePath ?? join(cliDir, "config.json")),
    memoriesProjectsDir: resolve(
      overrides.memoriesProjectsDir ?? join(cliDir, "memories", "projects"),
    ),
    userHomeRootDir: resolve(overrides.userHomeRootDir ?? resolveAgentUserInstructionsHomeDir()),
    backupRootDir: resolve(overrides.backupRootDir ?? join(appConfigDir, "backup")),
  };
}
