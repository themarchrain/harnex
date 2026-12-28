import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSettingService } from "@zcode/services/node";
import { resolveDesktopBootstrapHomeDir } from "../src/main/desktopBootstrapHome.js";
import { resolveApplicationLocaleBootstrapSettingsFile } from "../src/main/desktopApplicationLocaleBootstrap.js";
import { resolveBootstrapSettingsFile } from "../src/main/desktopDataBaseDirBootstrap.js";
import { resolveChromiumHardwareAccelerationSettingsFile } from "../src/main/desktopChromiumHardwareAccelerationBootstrap.js";

const tempDirs: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("resolveDesktopBootstrapHomeDir", () => {
  it("prefers isolated data dir over desktop home and real home", () => {
    expect(
      resolveDesktopBootstrapHomeDir({
        HARNEX_DATA_BASE_DIR: " /isolated/data ",
        ZCODE_DESKTOP_HOME_DIR: "/desktop/home",
        HOME: "/real/home",
        USERPROFILE: "/profile",
      }),
    ).toBe("/isolated/data");
  });

  it("falls back through desktop home, HOME, USERPROFILE, then homedir", () => {
    expect(
      resolveDesktopBootstrapHomeDir({
        ZCODE_DESKTOP_HOME_DIR: " /desktop/home ",
        HOME: "/real/home",
        USERPROFILE: "/profile",
      }),
    ).toBe("/desktop/home");
    expect(resolveDesktopBootstrapHomeDir({ HOME: " /real/home ", USERPROFILE: "/profile" })).toBe(
      "/real/home",
    );
    expect(resolveDesktopBootstrapHomeDir({ USERPROFILE: " /profile " })).toBe("/profile");
    expect(resolveDesktopBootstrapHomeDir({})).toBe(homedir());
    expect(
      resolveDesktopBootstrapHomeDir({
        HARNEX_DATA_BASE_DIR: "  ",
        ZCODE_DESKTOP_HOME_DIR: "",
        HOME: "\t",
        USERPROFILE: " ",
      }),
    ).toBe(homedir());
  });

  it("resolves all early settings files under the isolated home without touching real home", () => {
    const isolatedHome = "/tmp/harnex-bootstrap-isolated-home";
    vi.stubEnv("HARNEX_DATA_BASE_DIR", isolatedHome);
    vi.stubEnv("ZCODE_DESKTOP_HOME_DIR", "/tmp/desktop-home-ignored");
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
    vi.stubEnv("ZCODE_DESKTOP_HOME_DIR", "");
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
});
