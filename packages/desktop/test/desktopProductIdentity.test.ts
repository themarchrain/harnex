import { describe, expect, it } from "vitest";
import {
  desktopProductIdentities,
  resolveDesktopArtifactSuffix,
  resolveDesktopProductFlavor,
  resolveWindowsAppUserModelId,
  resolveWindowsAppUserModelIdForFlavor,
  resolveDesktopProductIdentity,
} from "../scripts/desktop-product-identity.mjs";

describe("desktop product identity", () => {
  it("默认构建与 ZCODE_ENV=test/staging 均使用正式 Harnex 身份", () => {
    for (const env of [{}, { ZCODE_ENV: "test" }, { ZCODE_ENV: "staging" }]) {
      expect(resolveDesktopProductFlavor(env)).toBe("production");
      expect(resolveDesktopProductIdentity(env)).toBe(desktopProductIdentities.production);
    }
  });

  it("仅显式 ZCODE_PREVIEW_IDENTITY=1 时切换为 Preview 身份", () => {
    for (const flag of ["1", " 1 "]) {
      for (const env of [
        { ZCODE_PREVIEW_IDENTITY: flag },
        { ZCODE_ENV: "production", ZCODE_PREVIEW_IDENTITY: flag },
        { ZCODE_ENV: "test", ZCODE_PREVIEW_IDENTITY: flag },
      ]) {
        expect(resolveDesktopProductFlavor(env)).toBe("preview");
        expect(resolveDesktopProductIdentity(env)).toEqual({
          flavor: "preview",
          appId: "dev.harnex.app.preview",
          productName: "Harnex Preview",
          linuxExecutableName: "harnex-preview",
          linuxPackageName: "harnex-preview",
          deepLinkScheme: "harnex-preview",
          cuaHelperInstallVariant: "preview",
        });
      }
    }
    for (const flag of ["", "0"]) {
      expect(
        resolveDesktopProductFlavor({ ZCODE_ENV: "production", ZCODE_PREVIEW_IDENTITY: flag }),
      ).toBe("production");
      expect(resolveDesktopProductFlavor({ ZCODE_ENV: "test", ZCODE_PREVIEW_IDENTITY: flag })).toBe(
        "production",
      );
    }
  });

  it("开关只认 1/0：其它拼写在构建期直接失败", () => {
    for (const flag of ["true", "yes", "on", "false", "no", "off", "2"]) {
      expect(() =>
        resolveDesktopProductFlavor({ ZCODE_ENV: "production", ZCODE_PREVIEW_IDENTITY: flag }),
      ).toThrow(/expected 1 or 0/);
    }
  });

  it("产物后缀仅在显式 ZCODE_ENV=test 时追加 _TEST", () => {
    expect(resolveDesktopArtifactSuffix({ ZCODE_ENV: "test" })).toBe("_TEST");
    expect(resolveDesktopArtifactSuffix({ ZCODE_ENV: " TEST " })).toBe("_TEST");
    expect(resolveDesktopArtifactSuffix({ ZCODE_ENV: "production" })).toBe("");
    expect(
      resolveDesktopArtifactSuffix({ ZCODE_ENV: "production", ZCODE_PREVIEW_IDENTITY: "1" }),
    ).toBe("");
    expect(resolveDesktopArtifactSuffix({})).toBe("");
    expect(resolveDesktopArtifactSuffix({ ZCODE_ENV: "staging" })).toBe("");
  });

  it("ZCODE_ENV=production 完整保留正式包身份", () => {
    expect(resolveDesktopProductIdentity({ ZCODE_ENV: "production" })).toBe(
      desktopProductIdentities.production,
    );
    expect(desktopProductIdentities.production).toEqual({
      flavor: "production",
      appId: "dev.harnex.app",
      productName: "Harnex",
      linuxExecutableName: "harnex",
      linuxPackageName: "harnex",
      deepLinkScheme: "harnex",
      cuaHelperInstallVariant: null,
    });
  });

  it("打包态 Windows AUMID 必须和 NSIS appId 保持一致", () => {
    expect(resolveWindowsAppUserModelId({ ZCODE_ENV: "production" })).toBe(
      desktopProductIdentities.production.appId,
    );
    expect(resolveWindowsAppUserModelId({ ZCODE_ENV: "test" })).toBe(
      desktopProductIdentities.production.appId,
    );
    expect(
      resolveWindowsAppUserModelId({ ZCODE_ENV: "production", ZCODE_PREVIEW_IDENTITY: "1" }),
    ).toBe(desktopProductIdentities.preview.appId);
    expect(resolveWindowsAppUserModelId({ ZCODE_ENV: "test", ZCODE_PREVIEW_IDENTITY: "1" })).toBe(
      desktopProductIdentities.preview.appId,
    );
    // 主进程按编译期 flavor 取 AUMID，不依赖安装后机器上的环境变量。
    expect(resolveWindowsAppUserModelIdForFlavor("preview")).toBe(
      desktopProductIdentities.preview.appId,
    );
    expect(resolveWindowsAppUserModelIdForFlavor("production")).toBe(
      desktopProductIdentities.production.appId,
    );
  });

  it("开发态继续使用独立 AUMID，避免污染打包版 Shell 身份", () => {
    expect(resolveWindowsAppUserModelId({}, { isPackaged: false })).toBe("dev.harnex.app.dev");
  });
});
