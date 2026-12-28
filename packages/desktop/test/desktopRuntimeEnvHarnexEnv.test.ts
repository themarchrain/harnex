import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSettingService, getDataBaseDir, setDataBaseDir } from "@zcode/services/node";
import { DEV_HELPER_APP_NAME } from "@zcode/zcode-cua/broker/helperConstants";
import { resolveDesktopBootstrapHomeDir } from "../src/main/desktopBootstrapHome.js";
import { buildDesktopRemoteProdEnv } from "../../../scripts/dev-desktop-remote-prod.mjs";

vi.mock("electron", () => ({
  app: {
    isPackaged: false,
    getPath: (name: "appData" | "userData") =>
      name === "appData"
        ? "/tmp/harnex-electron-app-data"
        : "/tmp/harnex-electron-user-data",
  },
}));

const execFileAsync = promisify(execFile);
const ELECTRON_APP_DATA = "/tmp/harnex-electron-app-data";
const ELECTRON_USER_DATA = "/tmp/harnex-electron-user-data";
const HARNEX_ENV_KEYS = [
  "HARNEX_DESKTOP_HOME_DIR",
  "HARNEX_DESKTOP_SETTINGS_HOME_DIR",
  "HARNEX_DESKTOP_USER_DATA_DIR",
  "HARNEX_DESKTOP_SESSION_DATA_DIR",
  "HARNEX_DESKTOP_APPLICATION_NAME",
  "HARNEX_DESKTOP_USE_ELECTRON_DEFAULT_USER_DATA",
  "HARNEX_REMOTE_ASSET_CACHE_DIR",
] as const;
const LEGACY_ISOLATION_ENV_KEYS = [
  "ZCODE_DESKTOP_HOME_DIR",
  "ZCODE_DESKTOP_USER_DATA_DIR",
  "ZCODE_DESKTOP_SESSION_DATA_DIR",
  "ZCODE_DESKTOP_APPLICATION_NAME",
  "ZCODE_DESKTOP_USE_ELECTRON_DEFAULT_USER_DATA",
  "ZCODE_REMOTE_ASSET_CACHE_DIR",
] as const;
const tempDirs: string[] = [];
const previousDataBaseDir = getDataBaseDir();

async function importRuntimeEnv() {
  vi.resetModules();
  return import("../src/main/desktopRuntimeEnv.js");
}

async function withPlatform<T>(platform: NodeJS.Platform, run: () => Promise<T>): Promise<T> {
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { configurable: true, value: platform });
  try {
    return await run();
  } finally {
    if (descriptor) {
      Object.defineProperty(process, "platform", descriptor);
    }
  }
}

beforeEach(() => {
  for (const key of [...HARNEX_ENV_KEYS, ...LEGACY_ISOLATION_ENV_KEYS]) {
    vi.stubEnv(key, "");
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  setDataBaseDir(previousDataBaseDir);
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("desktop runtime Harnex environment keys", () => {
  it("reads the six Harnex environment overrides", async () => {
    vi.stubEnv("HARNEX_DESKTOP_HOME_DIR", "/harnex/home");
    vi.stubEnv("HARNEX_DESKTOP_USER_DATA_DIR", "/harnex/user-data");
    vi.stubEnv("HARNEX_DESKTOP_SESSION_DATA_DIR", "/harnex/session");
    vi.stubEnv("HARNEX_DESKTOP_APPLICATION_NAME", "Harnex Test");
    vi.stubEnv("HARNEX_DESKTOP_USE_ELECTRON_DEFAULT_USER_DATA", "1");
    vi.stubEnv("HARNEX_REMOTE_ASSET_CACHE_DIR", "/harnex/remote-cache");

    const runtimeEnv = await importRuntimeEnv();

    expect(runtimeEnv.runtimeHomePath).toBe("/harnex/home");
    expect(runtimeEnv.runtimeApplicationName).toBe("Harnex Test");
    expect(runtimeEnv.shouldUseElectronDefaultUserDataPath).toBe(true);
    expect(runtimeEnv.runtimeUserDataPath).toBe("/harnex/user-data");
    expect(runtimeEnv.runtimeSessionDataPath).toBe("/harnex/session");
    expect(runtimeEnv.resolveRemoteAssetDirs({}, {}).remoteCacheDir).toBe("/harnex/remote-cache");
    expect(runtimeEnv.buildHostProcessEnv({}).HARNEX_DESKTOP_HOME_DIR).toBe("/harnex/home");
    expect(
      buildDesktopRemoteProdEnv(
        { HARNEX_REMOTE_ASSET_CACHE_DIR: "/harnex/remote-cache" },
        "darwin",
        "/Users/alice",
      ).HARNEX_REMOTE_ASSET_CACHE_DIR,
    ).toBe("/harnex/remote-cache");
  });

  it("ignores ZCODE_DESKTOP_HOME_DIR in bootstrap, host, and setting service homes", async () => {
    const safeHome = mkdtempSync(join(tmpdir(), "harnex-safe-home-"));
    const legacyHome = mkdtempSync(join(tmpdir(), "harnex-legacy-home-"));
    tempDirs.push(safeHome, legacyHome);
    vi.stubEnv("HOME", safeHome);
    vi.stubEnv("USERPROFILE", safeHome);
    vi.stubEnv("HARNEX_DATA_BASE_DIR", "");
    vi.stubEnv("ZCODE_DESKTOP_HOME_DIR", legacyHome);

    expect(process.env.HARNEX_DESKTOP_SETTINGS_HOME_DIR).toBe("");
    expect(
      resolveDesktopBootstrapHomeDir({
        ZCODE_DESKTOP_HOME_DIR: legacyHome,
        HOME: safeHome,
      }),
    ).toBe(safeHome);
    expect(resolveDesktopBootstrapHomeDir()).toBe(safeHome);

    const runtimeEnv = await importRuntimeEnv();
    expect(runtimeEnv.runtimeHomePath).toBeUndefined();
    expect(runtimeEnv.buildHostProcessEnv({}).HARNEX_DESKTOP_SETTINGS_HOME_DIR).toBe(safeHome);
    expect(runtimeEnv.buildHostProcessEnv({}).HARNEX_DESKTOP_HOME_DIR).toBe("");

    const service = createSettingService();
    await service.update({ fileTreeHtmlClickOpensBrowser: true });
    expect(existsSync(join(safeHome, ".harnex", "v2", "setting.json"))).toBe(true);
    expect(existsSync(join(legacyHome, ".harnex", "v2", "setting.json"))).toBe(false);
  });

  it("passes the isolated settings home to an external host process", async () => {
    const safeHome = mkdtempSync(join(tmpdir(), "harnex-child-safe-home-"));
    const inheritedSettingsHome = mkdtempSync(join(tmpdir(), "harnex-child-inherited-home-"));
    tempDirs.push(safeHome, inheritedSettingsHome);
    vi.stubEnv("HOME", safeHome);
    vi.stubEnv("USERPROFILE", safeHome);
    vi.stubEnv("HARNEX_DATA_BASE_DIR", "");
    vi.stubEnv("HARNEX_DESKTOP_SETTINGS_HOME_DIR", inheritedSettingsHome);

    const runtimeEnv = await importRuntimeEnv();
    const hostEnv = runtimeEnv.buildHostProcessEnv({});
    expect(hostEnv.HARNEX_DESKTOP_SETTINGS_HOME_DIR).toBe(safeHome);

    const servicesEntry = pathToFileURL(join(process.cwd(), "packages/services/dist/node.js")).href;
    const childScript = `import { createSettingService } from ${JSON.stringify(servicesEntry)}; await createSettingService().update({ fileTreeHtmlClickOpensBrowser: true });`;
    await execFileAsync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", childScript],
      {
        cwd: process.cwd(),
        env: { ...process.env, ...hostEnv },
      },
    );

    expect(existsSync(join(safeHome, ".harnex", "v2", "setting.json"))).toBe(true);
    expect(existsSync(join(inheritedSettingsHome, ".harnex", "v2", "setting.json"))).toBe(false);
  });

  it("ignores ZCODE_DESKTOP_USER_DATA_DIR in the runtime user data path", async () => {
    vi.stubEnv("ZCODE_DESKTOP_USER_DATA_DIR", "/legacy/user-data");

    const runtimeEnv = await importRuntimeEnv();

    expect(runtimeEnv.runtimeUserDataPath).toBe(join(ELECTRON_APP_DATA, "Harnex Dev"));
  });

  it("ignores ZCODE_DESKTOP_SESSION_DATA_DIR in the runtime session data path", async () => {
    vi.stubEnv("ZCODE_DESKTOP_SESSION_DATA_DIR", "/legacy/session-data");

    const runtimeEnv = await importRuntimeEnv();

    expect(runtimeEnv.runtimeSessionDataPath).toBe(
      join(ELECTRON_APP_DATA, "Harnex Dev", "session"),
    );
  });

  it("ignores ZCODE_DESKTOP_APPLICATION_NAME in the runtime application name", async () => {
    vi.stubEnv("ZCODE_DESKTOP_APPLICATION_NAME", "Legacy App");

    const runtimeEnv = await importRuntimeEnv();

    expect(runtimeEnv.runtimeApplicationName).toBe("Harnex Dev");
    expect(runtimeEnv.runtimeUserDataPath).toBe(join(ELECTRON_APP_DATA, "Harnex Dev"));
  });

  it("ignores ZCODE_DESKTOP_USE_ELECTRON_DEFAULT_USER_DATA when selecting the user data path", async () => {
    vi.stubEnv("ZCODE_DESKTOP_USE_ELECTRON_DEFAULT_USER_DATA", "1");

    const runtimeEnv = await importRuntimeEnv();

    expect(runtimeEnv.shouldUseElectronDefaultUserDataPath).toBe(false);
    expect(runtimeEnv.runtimeUserDataPath).toBe(join(ELECTRON_APP_DATA, "Harnex Dev"));
  });

  it("ignores ZCODE_REMOTE_ASSET_CACHE_DIR in runtime and remote-prod script cache resolution", async () => {
    vi.stubEnv("ZCODE_REMOTE_ASSET_CACHE_DIR", "/legacy/remote-cache");

    const runtimeEnv = await importRuntimeEnv();

    expect(runtimeEnv.resolveRemoteAssetDirs({}, {}).remoteCacheDir).toBe(
      join(ELECTRON_USER_DATA, "remote-assets-cache"),
    );
    expect(
      runtimeEnv.resolveRemoteAssetDirs(
        {},
        { ZCODE_REMOTE_ASSET_CACHE_DIR: "/legacy/local-cache" },
      ).remoteCacheDir,
    ).toBe(join(ELECTRON_USER_DATA, "remote-assets-cache"));
    expect(
      buildDesktopRemoteProdEnv(
        { ZCODE_REMOTE_ASSET_CACHE_DIR: "/legacy/script-cache" },
        "darwin",
        "/Users/alice",
      ).HARNEX_REMOTE_ASSET_CACHE_DIR,
    ).toBe("/Users/alice/Library/Application Support/ZCode/remote-assets-cache");
  });

  it("uses HARNEX_HOME for the unsigned local CUA helper dev path", async () => {
    await withPlatform("darwin", async () => {
      vi.stubEnv("ZCODE_CUA_HELPER_ALLOW_UNSIGNED_LOCAL", "1");
      vi.stubEnv("ZCODE_CUA_BUNDLED_HELPER_APP_PATH", "");
      vi.stubEnv("ZCODE_HOME", "/legacy/zcode-home");
      vi.stubEnv("HARNEX_HOME", "/harnex/home");

      const runtimeEnv = await importRuntimeEnv();

      expect(runtimeEnv.buildHostProcessEnv({}).ZCODE_CUA_BUNDLED_HELPER_APP_PATH).toBe(
        join("/harnex/home", "computer-use", "dev", DEV_HELPER_APP_NAME),
      );
    });
  });

  it("ignores ZCODE_HOME for the unsigned local CUA helper dev path", async () => {
    await withPlatform("darwin", async () => {
      vi.stubEnv("HOME", "/expected/home");
      vi.stubEnv("USERPROFILE", "/expected/profile");
      vi.stubEnv("ZCODE_CUA_HELPER_ALLOW_UNSIGNED_LOCAL", "1");
      vi.stubEnv("ZCODE_CUA_BUNDLED_HELPER_APP_PATH", "");
      vi.stubEnv("ZCODE_HOME", "/legacy/zcode-home");
      vi.stubEnv("HARNEX_HOME", "");

      const runtimeEnv = await importRuntimeEnv();

      expect(runtimeEnv.buildHostProcessEnv({}).ZCODE_CUA_BUNDLED_HELPER_APP_PATH).toBe(
        join("/expected/home", ".harnex", "computer-use", "dev", DEV_HELPER_APP_NAME),
      );
    });
  });
});
