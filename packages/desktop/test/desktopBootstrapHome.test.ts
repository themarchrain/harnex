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
  it("prefers desktop home over isolated data dir and real home", () => {
    expect(
      resolveDesktopBootstrapHomeDir({
        HARNEX_DATA_BASE_DIR: " /isolated/data ",
        HARNEX_DESKTOP_HOME_DIR: "/desktop/home",
        HOME: "/real/home",
        USERPROFILE: "/profile",
      }),
    ).toBe("/desktop/home");
  });

  it("falls back through desktop home, isolated data dir, HOME, USERPROFILE, then homedir", () => {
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
    expect(hostEnv.HARNEX_DESKTOP_HOME_DIR).toBe(bootstrapHome);
    expect(hostEnv.HARNEX_DATA_BASE_DIR).toBe(customDataRoot);

    vi.stubEnv("HARNEX_DESKTOP_HOME_DIR", hostEnv.HARNEX_DESKTOP_HOME_DIR ?? "");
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
    expect(hostEnv.HARNEX_DESKTOP_HOME_DIR).toBe(dataRoot);
    expect(hostEnv.HARNEX_DATA_BASE_DIR).toBe(dataRoot);

    vi.stubEnv("HARNEX_DESKTOP_HOME_DIR", hostEnv.HARNEX_DESKTOP_HOME_DIR ?? "");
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
});
