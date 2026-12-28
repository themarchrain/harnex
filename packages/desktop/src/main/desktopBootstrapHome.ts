import { homedir } from "node:os";

export function resolveDesktopBootstrapHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  return (
    env.HARNEX_DESKTOP_HOME_DIR?.trim() ||
    env.HARNEX_DATA_BASE_DIR?.trim() ||
    env.HOME?.trim() ||
    env.USERPROFILE?.trim() ||
    homedir()
  );
}
