import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSettingService, getDataBaseDir, setDataBaseDir } from "@zcode/services/node";
import { resolveDesktopBootstrapHomeDir } from "../src/main/desktopBootstrapHome.js";
import { resolveApplicationLocaleBootstrapSettingsFile } from "../src/main/desktopApplicationLocaleBootstrap.js";
import {
  applyEarlyDataBaseDirBootstrap,
  resolveBootstrapSettingsFile,
} from "../src/main/desktopDataBaseDirBootstrap.js";
import { resolveChromiumHardwareAccelerationSettingsFile } from "../src/main/desktopChromiumHardwareAccelerationBootstrap.js";
import { buildHostProcessEnv } from "../src/main/desktopRuntimeEnv.js";

const tempDirs: string[] = [];
const previousDataBaseDir = getDataBaseDir();

afterEach(() => {
  vi.unstubAllEnvs();
  setDataBaseDir(previousDataBaseDir);
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("resolveDesktopBootstrapHomeDir", () => {
  it("prefers isolated data dir over desktop home and real home", () => {
    expect(
      resolveDesktopBootstrapHomeDir({
        HARNEX_DATA_BASE_DIR: " /isolated/data ",
        HARNEX_DESKTOP_HOME_DIR: "/desktop/home",
        HOME: "/real/home",
        USERPROFILE: "/profile",
      }),
    ).toBe("/isolated/data");
  });

  it("uses desktop home when isolated data dir is not set", () => {
    expect(
      resolveDesktopBootstrapHomeDir({
        HARNEX_DESKTOP_HOME_DIR: " /desktop/home ",
        HOME: "/real/home",
        USERPROFILE: "/profile",
      }),
    ).toBe("/desktop/home");
  });

  it("falls back through isolated data dir, desktop home, HOME, USERPROFILE, then homedir", () => {
    expect(
      resolveDesktopBootstrapHomeDir({
        HARNEX_DESKTOP_HOME_DIR: " /desktop/home ",
        HOME: "/real/home",
        USERPROFILE: "/profile",
      }),
    ).toBe("/desktop/home");
    expect(
      resolveDesktopBootstrapHomeDir({
        HARNEX_DATA_BASE_DIR: " /isolated/data ",
        HOME: "/real/home",
        USERPROFILE: "/profile",
      }),
    ).toBe("/isolated/data");
    expect(resolveDesktopBootstrapHomeDir({ HOME: " /real/home ", USERPROFILE: "/profile" })).toBe(
      "/real/home",
    );
    expect(resolveDesktopBootstrapHomeDir({ USERPROFILE: " /profile " })).toBe("/profile");
    expect(resolveDesktopBootstrapHomeDir({})).toBe(homedir());
    expect(
      resolveDesktopBootstrapHomeDir({
        HARNEX_DATA_BASE_DIR: "  ",
        HARNEX_DESKTOP_HOME_DIR: "",
        HOME: "\t",
        USERPROFILE: " ",
      }),
    ).toBe(homedir());
  });

  it("resolves all early settings files under the isolated home without touching real home", () => {
    const isolatedHome = "/tmp/harnex-bootstrap-isolated-home";
    vi.stubEnv("HARNEX_DATA_BASE_DIR", isolatedHome);
    vi.stubEnv("HARNEX_DESKTOP_HOME_DIR", "");
    vi.stubEnv("HOME", homedir());

    const expected = join(isolatedHome, ".harnex", "v2", "setting.json");
    expect(resolveBootstrapSettingsFile()).toBe(expected);
    expect(resolveApplicationLocaleBootstrapSettingsFile()).toBe(expected);
    expect(resolveChromiumHardwareAccelerationSettingsFile()).toBe(expected);
    expect(expected.startsWith(homedir())).toBe(false);
  });

  it("reads and writes the bootstrap setting file under HARNEX_DATA_BASE_DIR", async () => {
    const dataRoot = mkdtempSync(join(tmpdir(), "harnex-bootstrap-setting-"));
    const decoyHome = mkdtempSync(join(tmpdir(), "harnex-bootstrap-home-"));
    tempDirs.push(dataRoot, decoyHome);
    vi.stubEnv("HARNEX_DATA_BASE_DIR", dataRoot);
    vi.stubEnv("HARNEX_DESKTOP_HOME_DIR", "");
    vi.stubEnv("HOME", decoyHome);
    vi.stubEnv("USERPROFILE", decoyHome);

    const expected = resolveBootstrapSettingsFile();
    expect(expected).toBe(join(dataRoot, ".harnex", "v2", "setting.json"));

    const service = createSettingService();
    await service.update({ fileTreeHtmlClickOpensBrowser: true });

    expect(existsSync(expected)).toBe(true);
    expect(JSON.parse(readFileSync(expected, "utf8"))).toMatchObject({
      fileTreeHtmlClickOpensBrowser: true,
    });
    expect(existsSync(join(decoyHome, ".harnex", "v2", "setting.json"))).toBe(false);
    await expect(service.get()).resolves.toMatchObject({
      fileTreeHtmlClickOpensBrowser: true,
    });
  });

  it("keeps Main and Host on the same setting file while business data uses custom dataBaseDir", async () => {
    const bootstrapHome = mkdtempSync(join(tmpdir(), "harnex-main-setting-"));
    const customDataRoot = mkdtempSync(join(tmpdir(), "harnex-custom-data-"));
    const decoyHome = mkdtempSync(join(tmpdir(), "harnex-host-decoy-"));
    tempDirs.push(bootstrapHome, customDataRoot, decoyHome);
    const mainSettingsFile = join(bootstrapHome, ".harnex", "v2", "setting.json");
    mkdirSync(dirname(mainSettingsFile), { recursive: true });
    writeFileSync(
      mainSettingsFile,
      JSON.stringify({ dataBaseDir: customDataRoot, fileTreeHtmlClickOpensBrowser: true }),
    );
    vi.stubEnv("HARNEX_DESKTOP_HOME_DIR", "");
    vi.stubEnv("HARNEX_DATA_BASE_DIR", "");
    vi.stubEnv("HOME", bootstrapHome);
    vi.stubEnv("USERPROFILE", bootstrapHome);
    setDataBaseDir(null);

    expect(resolveDesktopBootstrapHomeDir()).toBe(bootstrapHome);
    expect(resolveBootstrapSettingsFile()).toBe(mainSettingsFile);
    expect(applyEarlyDataBaseDirBootstrap()).toBe(customDataRoot);
    expect(getDataBaseDir()).toBe(customDataRoot);

    const hostEnv = buildHostProcessEnv({});
    expect(hostEnv.HARNEX_DESKTOP_SETTINGS_HOME_DIR).toBe(bootstrapHome);
    expect(hostEnv.HARNEX_DESKTOP_HOME_DIR).toBe("");
    expect(hostEnv.HARNEX_DATA_BASE_DIR).toBe(customDataRoot);

    vi.stubEnv("HARNEX_DESKTOP_SETTINGS_HOME_DIR", hostEnv.HARNEX_DESKTOP_SETTINGS_HOME_DIR ?? "");
    vi.stubEnv("HARNEX_DATA_BASE_DIR", hostEnv.HARNEX_DATA_BASE_DIR ?? "");
    vi.stubEnv("HOME", decoyHome);
    vi.stubEnv("USERPROFILE", decoyHome);
    setDataBaseDir(hostEnv.HARNEX_DATA_BASE_DIR ?? null);
    expect(getDataBaseDir()).toBe(customDataRoot);

    const service = createSettingService();
    await expect(service.get()).resolves.toMatchObject({
      dataBaseDir: customDataRoot,
      fileTreeHtmlClickOpensBrowser: true,
    });
    await service.update({ fileTreeHtmlClickOpensBrowser: false });

    expect(JSON.parse(readFileSync(mainSettingsFile, "utf8"))).toMatchObject({
      dataBaseDir: customDataRoot,
      fileTreeHtmlClickOpensBrowser: false,
    });
    expect(existsSync(join(decoyHome, ".harnex", "v2", "setting.json"))).toBe(false);
    expect(existsSync(join(customDataRoot, ".harnex", "v2", "setting.json"))).toBe(false);
  });

  it("reads and writes the same setting file for Main and Host with only HARNEX_DESKTOP_HOME_DIR set", async () => {
    const desktopHome = mkdtempSync(join(tmpdir(), "harnex-desktop-home-"));
    const decoyHome = mkdtempSync(join(tmpdir(), "harnex-desktop-decoy-"));
    tempDirs.push(desktopHome, decoyHome);
    const settingsFile = join(desktopHome, ".harnex", "v2", "setting.json");
    vi.stubEnv("HARNEX_DESKTOP_HOME_DIR", desktopHome);
    vi.stubEnv("HARNEX_DATA_BASE_DIR", "");
    vi.stubEnv("HOME", decoyHome);
    vi.stubEnv("USERPROFILE", decoyHome);
    setDataBaseDir(null);

    expect(resolveDesktopBootstrapHomeDir()).toBe(desktopHome);
    expect(resolveBootstrapSettingsFile()).toBe(settingsFile);
    const mainService = createSettingService();
    await mainService.update({ fileTreeHtmlClickOpensBrowser: true });

    const hostEnv = buildHostProcessEnv({});
    expect(hostEnv.HARNEX_DESKTOP_SETTINGS_HOME_DIR).toBe(desktopHome);
    expect(hostEnv.HARNEX_DESKTOP_HOME_DIR).toBe(desktopHome);
    vi.stubEnv("HARNEX_DESKTOP_SETTINGS_HOME_DIR", hostEnv.HARNEX_DESKTOP_SETTINGS_HOME_DIR ?? "");

    const hostService = createSettingService();
    await expect(hostService.get()).resolves.toMatchObject({
      fileTreeHtmlClickOpensBrowser: true,
    });
    await hostService.update({ fileTreeHtmlClickOpensBrowser: false });

    expect(JSON.parse(readFileSync(settingsFile, "utf8"))).toMatchObject({
      fileTreeHtmlClickOpensBrowser: false,
    });
    expect(existsSync(join(decoyHome, ".harnex", "v2", "setting.json"))).toBe(false);
  });

  it("reads and writes the same setting file for Main and Host with only HARNEX_DATA_BASE_DIR set", async () => {
    const dataRoot = mkdtempSync(join(tmpdir(), "harnex-data-root-"));
    const decoyHome = mkdtempSync(join(tmpdir(), "harnex-host-decoy-"));
    tempDirs.push(dataRoot, decoyHome);
    const settingsFile = join(dataRoot, ".harnex", "v2", "setting.json");
    vi.stubEnv("HARNEX_DESKTOP_HOME_DIR", "");
    vi.stubEnv("HARNEX_DATA_BASE_DIR", dataRoot);
    vi.stubEnv("HOME", decoyHome);
    vi.stubEnv("USERPROFILE", decoyHome);
    setDataBaseDir(null);

    expect(resolveDesktopBootstrapHomeDir()).toBe(dataRoot);
    expect(resolveBootstrapSettingsFile()).toBe(settingsFile);
    const mainService = createSettingService();
    await mainService.update({ fileTreeHtmlClickOpensBrowser: true });
    expect(JSON.parse(readFileSync(settingsFile, "utf8"))).toMatchObject({
      fileTreeHtmlClickOpensBrowser: true,
    });
    expect(existsSync(join(decoyHome, ".harnex", "v2", "setting.json"))).toBe(false);

    setDataBaseDir(dataRoot);
    const hostEnv = buildHostProcessEnv({});
    expect(hostEnv.HARNEX_DESKTOP_SETTINGS_HOME_DIR).toBe(dataRoot);
    expect(hostEnv.HARNEX_DESKTOP_HOME_DIR).toBe("");
    expect(hostEnv.HARNEX_DATA_BASE_DIR).toBe(dataRoot);

    vi.stubEnv("HARNEX_DESKTOP_SETTINGS_HOME_DIR", hostEnv.HARNEX_DESKTOP_SETTINGS_HOME_DIR ?? "");
    vi.stubEnv("HARNEX_DATA_BASE_DIR", hostEnv.HARNEX_DATA_BASE_DIR ?? "");
    vi.stubEnv("HOME", decoyHome);
    vi.stubEnv("USERPROFILE", decoyHome);
    const hostService = createSettingService();
    await expect(hostService.get()).resolves.toMatchObject({
      fileTreeHtmlClickOpensBrowser: true,
    });
    await hostService.update({ fileTreeHtmlClickOpensBrowser: false });
    expect(JSON.parse(readFileSync(settingsFile, "utf8"))).toMatchObject({
      fileTreeHtmlClickOpensBrowser: false,
    });
    expect(existsSync(join(decoyHome, ".harnex", "v2", "setting.json"))).toBe(false);
  });

  it("keeps Main, Host, and a child process on data when desktop settings conflict", async () => {
    const dataRoot = mkdtempSync(join(tmpdir(), "harnex-conflict-data-"));
    const desktopHome = mkdtempSync(join(tmpdir(), "harnex-conflict-desktop-"));
    const configuredRoot = mkdtempSync(join(tmpdir(), "harnex-conflict-configured-"));
    const decoyHome = mkdtempSync(join(tmpdir(), "harnex-conflict-decoy-"));
    tempDirs.push(dataRoot, desktopHome, configuredRoot, decoyHome);
    const desktopSettingsFile = join(desktopHome, ".harnex", "v2", "setting.json");
    mkdirSync(dirname(desktopSettingsFile), { recursive: true });
    const desktopSettings = JSON.stringify({ dataBaseDir: configuredRoot });
    writeFileSync(desktopSettingsFile, desktopSettings);
    vi.stubEnv("HARNEX_DATA_BASE_DIR", dataRoot);
    vi.stubEnv("HARNEX_DESKTOP_HOME_DIR", desktopHome);
    vi.stubEnv("HARNEX_DESKTOP_SETTINGS_HOME_DIR", "/stale/external/settings-home");
    vi.stubEnv("HOME", decoyHome);
    vi.stubEnv("USERPROFILE", decoyHome);
    setDataBaseDir(dataRoot);

    expect(resolveDesktopBootstrapHomeDir()).toBe(dataRoot);
    expect(applyEarlyDataBaseDirBootstrap()).toBeNull();
    expect(process.env.HARNEX_DESKTOP_SETTINGS_HOME_DIR).toBeUndefined();
    expect(getDataBaseDir()).toBe(dataRoot);

    const mainService = createSettingService();
    await mainService.update({ fileTreeHtmlClickOpensBrowser: false });
    const hostEnv = buildHostProcessEnv({});
    expect(hostEnv.HARNEX_DATA_BASE_DIR).toBe(dataRoot);
    expect(hostEnv.HARNEX_DESKTOP_HOME_DIR).toBe(desktopHome);
    expect(hostEnv.HARNEX_DESKTOP_SETTINGS_HOME_DIR).toBe(dataRoot);

    vi.stubEnv("HARNEX_DESKTOP_SETTINGS_HOME_DIR", hostEnv.HARNEX_DESKTOP_SETTINGS_HOME_DIR ?? "");
    const hostService = createSettingService();
    await expect(hostService.get()).resolves.toMatchObject({
      fileTreeHtmlClickOpensBrowser: false,
    });
    await hostService.update({ fileTreeHtmlClickOpensBrowser: true });

    const child = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "--eval",
        'import { createSettingService } from "./packages/services/src/node.ts"; const service = createSettingService(); await service.update({ fileTreeHtmlClickOpensBrowser: false });',
      ],
      {
        cwd: process.cwd(),
        encoding: "utf8",
        env: { ...process.env, ...hostEnv, HOME: decoyHome, USERPROFILE: decoyHome },
      },
    );
    expect(child.status, child.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(dataRoot, ".harnex", "v2", "setting.json"), "utf8"))).toMatchObject({
      fileTreeHtmlClickOpensBrowser: false,
    });
    expect(readFileSync(desktopSettingsFile, "utf8")).toBe(desktopSettings);
    expect(existsSync(join(configuredRoot, ".harnex", "v2", "setting.json"))).toBe(false);
    expect(existsSync(join(decoyHome, ".harnex", "v2", "setting.json"))).toBe(false);
  });
});
