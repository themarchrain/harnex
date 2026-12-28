import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveDesktopBootstrapHomeDir } from "../src/main/desktopBootstrapHome.js";
import { resolveApplicationLocaleBootstrapSettingsFile } from "../src/main/desktopApplicationLocaleBootstrap.js";
import { resolveBootstrapSettingsFile } from "../src/main/desktopDataBaseDirBootstrap.js";
import { resolveChromiumHardwareAccelerationSettingsFile } from "../src/main/desktopChromiumHardwareAccelerationBootstrap.js";

afterEach(() => vi.unstubAllEnvs());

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
    expect(
      resolveDesktopBootstrapHomeDir({ HOME: " /real/home ", USERPROFILE: "/profile" }),
    ).toBe("/real/home");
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
});
