import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import semver from "semver";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CancellationToken as CancellationTokenType } from "electron-updater";

const execFileMock = vi.fn();
const readWindowsAuthenticodeSignatureMock = vi.fn();
const appState = {
  isPackaged: true,
  version: "0.0.1",
  relaunch: vi.fn(),
  exit: vi.fn(),
};
const ipcHandlers = new Map<string, (...args: unknown[]) => unknown>();
const ipcListeners = new Map<string, (...args: unknown[]) => unknown>();
const mockWindows: Array<{
  isDestroyed: () => boolean;
  webContents: { id: number; send: ReturnType<typeof vi.fn> };
}> = [];
const dialogShowMessageBoxMock = vi.fn(async () => ({ response: 0 }));

function createMockNetworkSession() {
  return {
    setProxy: vi.fn(async (_config: unknown) => {}),
    closeAllConnections: vi.fn(async () => {}),
    setCertificateVerifyProc: vi.fn(),
  };
}

class FakeNsisUpdater extends EventEmitter {
  autoDownload = true;
  autoInstallOnAppQuit = true;
  allowPrerelease = false;
  logger: unknown = null;
  currentVersion: semver.SemVer = new semver.SemVer("0.0.1");
  forceDevUpdateConfig = false;
  updateConfigPath: string | null = null;
  installerPath: string | null = null;
  netSession = createMockNetworkSession();
  verifyUpdateCodeSignature:
    | ((publisherNames: string[], path: string) => Promise<string | null>)
    | null = null;
  setFeedURL = vi.fn();
  checkForUpdates = vi.fn(async () => null);
  downloadUpdate = vi.fn(async (_token?: CancellationTokenType) => []);
  quitAndInstall = vi.fn();
}

let fakeAutoUpdater = new FakeNsisUpdater();

class FakeCancellationToken {
  cancelled = false;
  cancel() {
    this.cancelled = true;
  }
  dispose() {}
}

vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:child_process")>();
  return {
    ...original,
    execFile: (...args: unknown[]) => execFileMock(...args),
  };
});

vi.mock("electron", () => ({
  app: {
    get isPackaged() {
      return appState.isPackaged;
    },
    getVersion: () => appState.version,
    relaunch: () => appState.relaunch(),
    exit: (code: number) => appState.exit(code),
  },
  BrowserWindow: {
    getAllWindows: () => mockWindows,
    getFocusedWindow: () => mockWindows[0] ?? null,
  },
  dialog: {
    showMessageBox: (...args: unknown[]) => dialogShowMessageBoxMock(...args),
  },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      ipcHandlers.set(channel, handler);
    },
    on: (channel: string, listener: (...args: unknown[]) => unknown) => {
      ipcListeners.set(channel, listener);
    },
  },
  Menu: {
    getApplicationMenu: () => null,
  },
}));

vi.mock("electron-updater", () => ({
  default: {
    get autoUpdater() {
      return fakeAutoUpdater;
    },
    NsisUpdater: FakeNsisUpdater,
    AppImageUpdater: class FakeAppImageUpdater {},
  },
  CancellationToken: FakeCancellationToken,
}));

vi.mock("../src/main/logger.js", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("../scripts/powershell-command.mjs", () => ({
  readWindowsAuthenticodeSignature: (...args: unknown[]) =>
    readWindowsAuthenticodeSignatureMock(...args),
}));

vi.mock("../src/main/browserDataManager.js", () => ({
  EMBEDDED_BROWSER_PARTITION: "persist:zcode-embedded-browser",
}));

const realPlatformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");
const realResourcesPathDescriptor = Object.getOwnPropertyDescriptor(process, "resourcesPath");
const originalArgv = process.argv;
let tempDir = "";

beforeEach(async () => {
  vi.resetModules();
  tempDir = await mkdtemp(join(tmpdir(), "harnex-auto-updater-test-"));
  Object.defineProperty(process, "resourcesPath", { value: tempDir, configurable: true });
  appState.isPackaged = true;
  appState.version = "0.0.1";
  appState.relaunch.mockClear();
  appState.exit.mockClear();
  execFileMock.mockReset();
  readWindowsAuthenticodeSignatureMock.mockReset();
  dialogShowMessageBoxMock.mockClear();
  ipcHandlers.clear();
  ipcListeners.clear();
  mockWindows.length = 0;
  fakeAutoUpdater = new FakeNsisUpdater();
  process.argv = ["node", "app"];
  vi.stubEnv("HARNEX_UPDATE_FEED_URL", "");
  vi.stubEnv("ZCODE_AUTO_UPDATE_DEV", "");
  vi.stubEnv("ZCODE_AUTO_UPDATE_DEV_VERSION", "");
});

afterEach(async () => {
  process.argv = originalArgv;
  if (realPlatformDescriptor) {
    Object.defineProperty(process, "platform", realPlatformDescriptor);
  }
  if (realResourcesPathDescriptor) {
    Object.defineProperty(process, "resourcesPath", realResourcesPathDescriptor);
  } else {
    delete (process as { resourcesPath?: string }).resourcesPath;
  }
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
    tempDir = "";
  }
});

async function flushAsync() {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((done) => setTimeout(done, 0));
}

function createSettingService(initial: Record<string, unknown> = {}) {
  const state = { ...initial };
  return {
    state,
    get: vi.fn(async () => ({ ...state })),
    update: vi.fn(async (patch: Record<string, unknown>) => {
      Object.assign(state, patch);
    }),
  };
}

describe("GitHub Releases auto-update contract", () => {
  it("打包态固定绑定 themarchrain/harnex GitHub Releases，并忽略外部更新源覆盖", async () => {
    const autoUpdaterModule = await import("../src/main/autoUpdater.js");
    vi.stubEnv("HARNEX_UPDATE_FEED_URL", "http://127.0.0.1:9999/evil");
    process.argv = ["app", "--harnex-update-feed-url=http://127.0.0.1:9999/evil-arg"];

    expect(autoUpdaterModule.resolveUpdateFeedSourceFromStartupConfig()).toBeUndefined();

    await autoUpdaterModule.initAutoUpdater({
      updateFeedSource: { url: "http://127.0.0.1:9999/direct" },
    });
    await flushAsync();

    expect(fakeAutoUpdater.setFeedURL).toHaveBeenCalledTimes(1);
    expect(fakeAutoUpdater.setFeedURL).toHaveBeenCalledWith({
      provider: "github",
      owner: "themarchrain",
      repo: "harnex",
      releaseType: "release",
    });
    expect(fakeAutoUpdater.autoDownload).toBe(false);
    expect(fakeAutoUpdater.autoInstallOnAppQuit).toBe(false);
    expect(fakeAutoUpdater.allowPrerelease).toBe(false);
  });

  it("未打包开发态保留本地 generic feed 覆盖且在分隔符后停止解析", async () => {
    appState.isPackaged = false;
    vi.stubEnv("ZCODE_AUTO_UPDATE_DEV", "1");
    vi.stubEnv("ZCODE_AUTO_UPDATE_DEV_VERSION", "0.0.1");
    const autoUpdaterModule = await import("../src/main/autoUpdater.js");

    expect(
      autoUpdaterModule.resolveUpdateFeedSourceFromStartupConfig({
        argv: ["app", "--harnex-update-feed-url=http://127.0.0.1:8123/feed"],
        env: {},
      }),
    ).toEqual({ url: "http://127.0.0.1:8123/feed" });
    expect(
      autoUpdaterModule.resolveUpdateFeedSourceFromStartupConfig({
        argv: ["app"],
        env: { HARNEX_UPDATE_FEED_URL: "http://127.0.0.1:8124/feed" },
      }),
    ).toEqual({ url: "http://127.0.0.1:8124/feed" });
    expect(
      autoUpdaterModule.resolveUpdateFeedSourceFromStartupConfig({
        argv: ["app", "--", "harnex://open", "--harnex-update-feed-url=http://127.0.0.1:8125/bad"],
        env: {},
      }),
    ).toBeUndefined();

    await autoUpdaterModule.initAutoUpdater({
      updateFeedSource: { url: "http://127.0.0.1:8123/feed" },
    });
    await flushAsync();

    expect(fakeAutoUpdater.setFeedURL).toHaveBeenCalledWith({
      provider: "generic",
      url: "http://127.0.0.1:8123/feed",
      useMultipleRangeRequest: false,
    });
  });

  it("receivePreviewUpdates 联动 allowPrerelease 并按通道隔离跳过版本", async () => {
    const observedAllowPrerelease: boolean[] = [];
    fakeAutoUpdater.checkForUpdates.mockImplementation(async () => {
      observedAllowPrerelease.push(fakeAutoUpdater.allowPrerelease);
      return null;
    });
    const settingService = createSettingService({
      receivePreviewUpdates: false,
      skippedElectronUpdateVersions: { preview: "0.0.2-beta.1" },
    });
    const autoUpdaterModule = await import("../src/main/autoUpdater.js");

    await autoUpdaterModule.initAutoUpdater({ settingService });
    await flushAsync();
    expect(observedAllowPrerelease).toEqual([false]);

    autoUpdaterModule.refreshAutoUpdaterReleaseChannel(true, "settings toggle on");
    await flushAsync();
    expect(observedAllowPrerelease).toEqual([false, true]);

    settingService.state.receivePreviewUpdates = true;
    fakeAutoUpdater.emit("update-available", { version: "0.0.2-beta.1" });
    await flushAsync();
    expect(autoUpdaterModule.getAutoUpdaterState().kind).toBe("idle");

    mockWindows.push({
      isDestroyed: () => false,
      webContents: { id: 7, send: vi.fn() },
    });
    autoUpdaterModule.checkForUpdateMenuClick(mockWindows[0] as never);
    await flushAsync();
    expect(observedAllowPrerelease).toEqual([false, true, true]);
    expect(settingService.state.skippedElectronUpdateVersions).toEqual({});

    settingService.state.receivePreviewUpdates = false;
    autoUpdaterModule.refreshAutoUpdaterReleaseChannel(false, "settings toggle off");
    await flushAsync();
    expect(observedAllowPrerelease).toEqual([false, true, true, false]);
  });

  it("真实 GitHubProvider 关闭预发布读取 latest，开启预发布读取 pre-release 并回退 latest.yml", async () => {
    const { createRequire } = await import("node:module");
    const require = createRequire(import.meta.url);
    const { GitHubProvider } = require("electron-updater/out/providers/GitHubProvider.js") as {
      GitHubProvider: new (
        options: {
          provider: "github";
          owner: string;
          repo: string;
          releaseType: "release";
        },
        updater: unknown,
        runtimeOptions: { isUseMultipleRangeRequest: boolean; executor: unknown },
      ) => { getLatestVersion(): Promise<{ version: string }> };
    };
    const { HttpError } = require("builder-util-runtime") as {
      HttpError: new (statusCode: number, description: string) => Error;
    };
    const requestedUrls: string[] = [];
    const atomXml = [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<feed xmlns="http://www.w3.org/2005/Atom">',
      '<entry><title>Harnex v0.0.2-beta.1</title><link rel="alternate" href="https://github.com/themarchrain/harnex/releases/tag/v0.0.2-beta.1"/><content>Beta notes</content></entry>',
      '<entry><title>Harnex v0.0.1</title><link rel="alternate" href="https://github.com/themarchrain/harnex/releases/tag/v0.0.1"/><content>Stable notes</content></entry>',
      "</feed>",
    ].join("");
    const makeExecutor = () => ({
      request: vi.fn(async (options: { hostname?: string; path?: string }) => {
        const url = `https://${options.hostname}${options.path}`;
        requestedUrls.push(url);
        if (url.endsWith("/releases.atom")) return atomXml;
        if (url.endsWith("/releases/latest")) return JSON.stringify({ tag_name: "v0.0.1" });
        if (url.endsWith("/v0.0.2-beta.1/beta.yml")) {
          throw new HttpError(404, "Not Found");
        }
        if (url.endsWith("/v0.0.2-beta.1/latest.yml")) {
          return "version: 0.0.2-beta.1\nfiles: []\npath: Harnex-0.0.2-beta.1-win-x64.exe\nsha512: abc\n";
        }
        if (url.endsWith("/v0.0.1/latest.yml")) {
          return "version: 0.0.1\nfiles: []\npath: Harnex-0.0.1-win-x64.exe\nsha512: def\n";
        }
        throw new Error(`unexpected URL: ${url}`);
      }),
    });

    const stableUpdater = {
      allowPrerelease: false,
      channel: null,
      currentVersion: new semver.SemVer("0.0.1"),
      fullChangelog: false,
      httpExecutor: makeExecutor(),
      requestHeaders: null,
    };
    const stableProvider = new GitHubProvider(
      { provider: "github", owner: "themarchrain", repo: "harnex", releaseType: "release" },
      stableUpdater as never,
      { isUseMultipleRangeRequest: false, executor: stableUpdater.httpExecutor as never },
    );
    const stableInfo = await stableProvider.getLatestVersion();
    expect(stableInfo.version).toBe("0.0.1");
    expect(requestedUrls.some((url) => url.endsWith("/releases/latest"))).toBe(true);
    expect(requestedUrls.some((url) => url.includes("v0.0.2-beta.1"))).toBe(false);

    requestedUrls.length = 0;
    const previewUpdater = {
      ...stableUpdater,
      allowPrerelease: true,
      httpExecutor: makeExecutor(),
    };
    const previewProvider = new GitHubProvider(
      { provider: "github", owner: "themarchrain", repo: "harnex", releaseType: "release" },
      previewUpdater as never,
      { isUseMultipleRangeRequest: false, executor: previewUpdater.httpExecutor as never },
    );
    const previewInfo = await previewProvider.getLatestVersion();
    expect(previewInfo.version).toBe("0.0.2-beta.1");
    expect(
      requestedUrls.some((url) => url.endsWith("/releases/download/v0.0.2-beta.1/beta.yml")),
    ).toBe(true);
    expect(
      requestedUrls.some((url) => url.endsWith("/releases/download/v0.0.2-beta.1/latest.yml")),
    ).toBe(true);
    expect(requestedUrls.every((url) => !url.includes("zcode.z.ai"))).toBe(true);
  });

  it("Windows 未签名构建无 publisherName 时跳过 Authenticode 并放行安装", async () => {
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    const configPath = join(tempDir, "app-update.yml");
    await writeFile(
      configPath,
      "provider: github\nowner: themarchrain\nrepo: harnex\nupdaterCacheDirName: harnex-updater\n",
      "utf8",
    );
    fakeAutoUpdater.updateConfigPath = configPath;
    fakeAutoUpdater.installerPath = "C:/updates/Harnex-0.0.2-win-x64.exe";
    const onBeforeQuitAndInstall = vi.fn(async () => {});
    const autoUpdaterModule = await import("../src/main/autoUpdater.js");

    await autoUpdaterModule.initAutoUpdater({ onBeforeQuitAndInstall });
    await flushAsync();
    fakeAutoUpdater.emit("update-downloaded", { version: "0.0.2" });

    const install = ipcHandlers.get("zcode:quit-and-install-update") as () => Promise<void>;
    await install();

    expect(execFileMock).not.toHaveBeenCalled();
    expect(readWindowsAuthenticodeSignatureMock).not.toHaveBeenCalled();
    expect(onBeforeQuitAndInstall).toHaveBeenCalledTimes(1);
    expect(fakeAutoUpdater.quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it("Windows 签名构建存在 publisherName 时强制验签并拦截主体不匹配或无效签名", async () => {
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    const configPath = join(tempDir, "app-update.yml");
    await writeFile(
      configPath,
      [
        "provider: github",
        "owner: themarchrain",
        "repo: harnex",
        "publisherName:",
        '  - "CN=Example Publisher, O=Example Org"',
      ].join("\n"),
      "utf8",
    );
    fakeAutoUpdater.updateConfigPath = configPath;
    fakeAutoUpdater.installerPath = "C:/updates/Harnex-0.0.2-win-x64.exe";
    const onBeforeQuitAndInstall = vi.fn(async () => {});
    const autoUpdaterModule = await import("../src/main/autoUpdater.js");

    await autoUpdaterModule.initAutoUpdater({ onBeforeQuitAndInstall });
    await flushAsync();
    fakeAutoUpdater.emit("update-downloaded", { version: "0.0.2" });

    execFileMock.mockImplementationOnce(
      (
        _file: string,
        _args: string[],
        _opts: unknown,
        cb: (e: Error | null, o: string, s: string) => void,
      ) => {
        cb(
          null,
          JSON.stringify({ result: "valid", subject: "CN=Other Publisher, O=Other Org" }),
          "",
        );
      },
    );

    const install = ipcHandlers.get("zcode:quit-and-install-update") as () => Promise<void>;
    await expect(install()).rejects.toThrow(/signature|签名/i);
    expect(onBeforeQuitAndInstall).not.toHaveBeenCalled();
    expect(fakeAutoUpdater.quitAndInstall).not.toHaveBeenCalled();
    expect(autoUpdaterModule.getAutoUpdaterState()).toMatchObject({
      kind: "update-downloaded",
      installVerification: { kind: "invalid" },
    });
  });

  it("Windows 签名构建校验通过且主体匹配 publisherName 时正常安装", async () => {
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    const configPath = join(tempDir, "app-update.yml");
    await writeFile(
      configPath,
      [
        "provider: github",
        "owner: themarchrain",
        "repo: harnex",
        "publisherName:",
        '  - "CN=Example Publisher, O=Example Org"',
      ].join("\n"),
      "utf8",
    );
    fakeAutoUpdater.updateConfigPath = configPath;
    fakeAutoUpdater.installerPath = "C:/updates/Harnex-0.0.2-win-x64.exe";
    const onBeforeQuitAndInstall = vi.fn(async () => {});
    const autoUpdaterModule = await import("../src/main/autoUpdater.js");

    await autoUpdaterModule.initAutoUpdater({ onBeforeQuitAndInstall });
    await flushAsync();
    fakeAutoUpdater.emit("update-downloaded", { version: "0.0.2" });

    execFileMock.mockImplementationOnce(
      (
        _file: string,
        _args: string[],
        _opts: unknown,
        cb: (e: Error | null, o: string, s: string) => void,
      ) => {
        cb(
          null,
          JSON.stringify({
            result: "valid",
            subject: "O=Example Org, CN=Example Publisher, C=US",
          }),
          "",
        );
      },
    );

    const install = ipcHandlers.get("zcode:quit-and-install-update") as () => Promise<void>;
    await install();
    expect(onBeforeQuitAndInstall).toHaveBeenCalledTimes(1);
    expect(fakeAutoUpdater.quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it("autoUpdater 源码不含 ZCode 用户文案或官方后端更新源依赖，forceUpdateGuard 保持阻断官方端点", async () => {
    const repoRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
    const source = await readFile(
      join(repoRoot, "packages/desktop/src/main/autoUpdater.ts"),
      "utf8",
    );
    expect(source).not.toContain("ManifestUpdateProvider");
    expect(source).not.toContain("deviceMid");
    expect(source).not.toContain("resolveZcodeJwtToken");
    expect(source).not.toContain("resolveEndpointOrigin");
    expect(source).not.toContain("如果你从终端启动 ZCode");
    expect(source).not.toContain("If you started ZCode from a terminal");

    const fetchMock = vi.fn(() => {
      throw new Error("unexpected force update request");
    });
    vi.stubGlobal("fetch", fetchMock);
    const { resolveDesktopForceUpdateRequirement } =
      await import("../src/main/forceUpdateGuard.js");
    const requirement = await resolveDesktopForceUpdateRequirement({
      endpointOrigin: "https://zcode.z.ai",
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    expect(requirement).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("desktopNetworkPolicy auto-updater proxy", () => {
  it("设置页代理留空时 auto-updater 与 embedded-browser 跟随 system，default-session 保持 direct", async () => {
    const defaultSession = createMockNetworkSession();
    const embeddedBrowserSession = createMockNetworkSession();
    const fromPartition = vi.fn(() => embeddedBrowserSession);
    const networkLogger = { info: vi.fn(), warn: vi.fn() };
    const { applyDesktopChromiumNetworkPolicies } =
      await import("../src/main/desktopNetworkPolicy.js");

    for (const settings of [{}, { httpProxy: "   " }]) {
      defaultSession.setProxy.mockClear();
      fakeAutoUpdater.netSession.setProxy.mockClear();
      embeddedBrowserSession.setProxy.mockClear();
      defaultSession.closeAllConnections.mockClear();
      fakeAutoUpdater.netSession.closeAllConnections.mockClear();
      embeddedBrowserSession.closeAllConnections.mockClear();
      fromPartition.mockClear();
      networkLogger.info.mockClear();
      networkLogger.warn.mockClear();

      await applyDesktopChromiumNetworkPolicies(
        { defaultSession, fromPartition } as never,
        settings,
        networkLogger,
      );

      expect(fromPartition).toHaveBeenCalledWith("persist:zcode-embedded-browser");
      expect(defaultSession.setProxy).toHaveBeenCalledWith({ mode: "direct" });
      expect(fakeAutoUpdater.netSession.setProxy).toHaveBeenCalledWith({ mode: "system" });
      expect(embeddedBrowserSession.setProxy).toHaveBeenCalledWith({ mode: "system" });
      expect(defaultSession.closeAllConnections).toHaveBeenCalledTimes(1);
      expect(fakeAutoUpdater.netSession.closeAllConnections).toHaveBeenCalledTimes(1);
      expect(embeddedBrowserSession.closeAllConnections).toHaveBeenCalledTimes(1);
      expect(networkLogger.warn).not.toHaveBeenCalled();
      expect(networkLogger.info).toHaveBeenCalledWith(
        expect.stringContaining("[desktop-network] auto-updater proxy mode=system"),
      );
      expect(networkLogger.info).toHaveBeenCalledWith(
        expect.stringContaining("[desktop-network] default-session proxy mode=direct"),
      );
      expect(networkLogger.info).toHaveBeenCalledWith(
        expect.stringContaining("[desktop-network] embedded-browser proxy mode=system"),
      );
    }
  });

  it("设置页显式配置代理时 auto-updater 优先使用 fixed_servers", async () => {
    const defaultSession = createMockNetworkSession();
    const embeddedBrowserSession = createMockNetworkSession();
    const fromPartition = vi.fn(() => embeddedBrowserSession);
    const networkLogger = { info: vi.fn(), warn: vi.fn() };
    const { applyDesktopChromiumNetworkPolicies } =
      await import("../src/main/desktopNetworkPolicy.js");

    await applyDesktopChromiumNetworkPolicies(
      { defaultSession, fromPartition } as never,
      {
        httpProxy: "http://127.0.0.1:7890",
        httpProxyNoProxy: "localhost, 127.0.0.1",
      },
      networkLogger,
    );

    const expected = {
      mode: "fixed_servers",
      proxyRules: "http://127.0.0.1:7890",
      proxyBypassRules: "localhost,127.0.0.1",
    };
    expect(fakeAutoUpdater.netSession.setProxy).toHaveBeenCalledWith(expected);
    expect(defaultSession.setProxy).toHaveBeenCalledWith(expected);
    expect(embeddedBrowserSession.setProxy).toHaveBeenCalledWith(expected);
    expect(networkLogger.warn).not.toHaveBeenCalled();
    expect(networkLogger.info).toHaveBeenCalledWith(
      expect.stringContaining("[desktop-network] auto-updater proxy mode=fixed_servers"),
    );
  });
});
