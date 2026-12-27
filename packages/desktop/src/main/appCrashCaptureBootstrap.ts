import { logger } from "./logger.js";
import { initializeCrashCapture, type CrashCapturePaths } from "./desktopCrashCapture.js";

// 须在窗口创建之前完成：先由 desktopEarlyDataBaseDirBootstrap 注入 dataBaseDir，再配置 crashDumps。
// 关闭远端 crash 上报，仅启动本地 crashReporter 与本地归档。
export const crashCapturePaths: CrashCapturePaths = initializeCrashCapture(logger, false);
