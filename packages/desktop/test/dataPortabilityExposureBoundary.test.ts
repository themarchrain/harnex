import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMessagePortServiceConnection, RemoteServiceAccess } from "@zcode/client";
import type { IChannel, IChannelClient, IChannelServer, IServerChannel } from "@zcode/rpc";
import { IDataPortabilityService, ServiceCollection, type IServiceAccessor } from "@zcode/services";
import { createDataPathsFromRoot, createDataPortabilityService } from "@zcode/services/node";
import type { DataPortabilityModuleSelection } from "@zcode/shared";
import { REMOTE_WORKSPACE_RPC_REGISTRATIONS } from "../src/host/remoteWorkspaceServiceCollection.js";
import { createSourceSettingsServiceCollection } from "../src/host/sourceSettingsServiceCollection.js";
import {
  exposeWindowHostAttachmentServices,
  resolveWindowHostServiceExposurePolicy,
} from "../src/host/windowHostAttachmentRpcPolicy.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix = "harnex-dp-boundary-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function createMemoryCredentialService() {
  const store = new Map<string, string>();
  return {
    store,
    load: vi.fn(async (key: string) => store.get(key) ?? null),
    save: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
  };
}

function createRecordingChannelServer(): {
  server: IChannelServer;
  channels: string[];
} {
  const channels: string[] = [];
  const server: IChannelServer = {
    registerChannel(channelName: string, _channel: IServerChannel) {
      channels.push(channelName);
    },
  };
  return { server, channels };
}

const ALL_MODULES_NO_KEYS: DataPortabilityModuleSelection = {
  sessions: true,
  settings: true,
  providers: true,
  includeApiKeys: false,
  agentAssets: true,
  memories: true,
};

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("data portability facade and desktop exposure boundary", () => {
  it("composes all 9 service methods end-to-end inside isolated temp directories", async () => {
    const sandbox = await makeTempDir();
    const sourcePaths = createDataPathsFromRoot(join(sandbox, "source-harnex"), {
      userHomeRootDir: join(sandbox, "source-home"),
    });
    const restorePaths = createDataPathsFromRoot(join(sandbox, "restore-target"), {
      userHomeRootDir: join(sandbox, "restore-home"),
    });
    const migrationTargetPaths = createDataPathsFromRoot(join(sandbox, "migration-target"), {
      userHomeRootDir: join(sandbox, "migration-home"),
    });
    const fakeZCodeHome = join(sandbox, "fake-zcode-home");
    const fakeZCodeDir = join(fakeZCodeHome, ".zcode");
    const archivePath = join(sandbox, "out", "portable.zip");

    await writeJson(sourcePaths.settingsFilePath, {
      uiLocale: "zh-CN",
      messageStreamShowTodos: true,
    });
    await writeJson(sourcePaths.providerConfigFilePath, {
      schemaVersion: 1,
      config: {
        providerOrder: ["custom"],
        providerConfigRules: {
          providerRules: [
            {
              providerId: "custom",
              enabled: true,
              config: {
                name: "Synthetic Provider",
                baseUrl: "https://example.invalid/v1",
              },
            },
          ],
        },
        modelConfigRules: {
          providerModelRules: [],
        },
      },
    });
    await writeJson(sourcePaths.cliConfigFilePath, {
      mcp: {
        demo: {
          command: "node",
          args: ["server.js"],
        },
      },
    });
    await mkdir(sourcePaths.dataRootDir, { recursive: true });
    await writeFile(join(sourcePaths.dataRootDir, "AGENTS.md"), "# Rules\n", "utf8");
    const sourceMemoryFile = join(sourcePaths.memoriesProjectsDir, "proj-a", "MEMORY.md");
    await mkdir(dirname(sourceMemoryFile), { recursive: true });
    await writeFile(sourceMemoryFile, "memory content\n", "utf8");

    const sourceCreds = createMemoryCredentialService();
    const sourceService = createDataPortabilityService({
      credentialService: sourceCreds,
      appVersion: "0.0.1-test",
      getPaths: () => sourcePaths,
      now: () => 1_700_000_000_000,
    });

    const summary = await sourceService.getLocalSummary();
    expect(summary.settingsFieldCount).toBeGreaterThanOrEqual(1);
    expect(summary.providerCount).toBe(1);
    expect(summary.agentAssetCount).toBeGreaterThanOrEqual(1);
    expect(summary.memoryWorkspaceCount).toBe(1);

    const exported = await sourceService.exportBackup({
      outputPath: archivePath,
      selection: ALL_MODULES_NO_KEYS,
    });
    expect(exported.encrypted).toBe(false);
    expect(exported.outputPath).toBe(archivePath);
    expect(exported.byteSize).toBeGreaterThan(0);

    const restoreService = createDataPortabilityService({
      credentialService: createMemoryCredentialService(),
      appVersion: "0.0.1-test",
      getPaths: () => restorePaths,
      now: () => 1_700_000_001_000,
    });

    const inspected = await restoreService.inspectBackup({ archivePath });
    expect(inspected.status).toBe("ready");
    expect(inspected.encrypted).toBe(false);

    const dryRun = await restoreService.previewBackupRestore({
      archivePath,
      selection: ALL_MODULES_NO_KEYS,
      strategy: "merge",
    });
    expect(dryRun.modules.length).toBeGreaterThan(0);

    const applied = await restoreService.applyBackupRestore({
      archivePath,
      selection: ALL_MODULES_NO_KEYS,
      strategy: "merge",
    });
    expect(applied.snapshotDir).toContain("pre-import-");
    const restoredSettings = JSON.parse(await readFile(restorePaths.settingsFilePath, "utf8")) as {
      messageStreamShowTodos?: boolean;
    };
    expect(restoredSettings.messageStreamShowTodos).toBe(true);

    const zcodeSettingsPath = join(fakeZCodeDir, "v2", "setting.json");
    const zcodeSettingsRaw = `${JSON.stringify({ messageStreamShowTodos: true }, null, 2)}\n`;
    await mkdir(dirname(zcodeSettingsPath), { recursive: true });
    await writeFile(zcodeSettingsPath, zcodeSettingsRaw, "utf8");

    const migrationService = createDataPortabilityService({
      credentialService: createMemoryCredentialService(),
      appVersion: "0.0.1-test",
      getPaths: () => migrationTargetPaths,
      getDefaultUserHomeDir: () => fakeZCodeHome,
      now: () => 1_700_000_002_000,
    });

    const detected = await migrationService.detectZCodeSource();
    expect(detected.exists).toBe(true);
    expect(detected.defaultDir).toBe(fakeZCodeDir);

    const scanned = await migrationService.scanZCodeSource({ sourceDir: fakeZCodeDir });
    expect(scanned.summary.settingsFieldCount).toBeGreaterThanOrEqual(1);

    const migrationPreview = await migrationService.previewZCodeMigration({
      sourceDir: fakeZCodeDir,
      selection: { ...ALL_MODULES_NO_KEYS, settings: true, includeApiKeys: false },
      strategy: "merge",
    });
    expect(migrationPreview.modules.length).toBeGreaterThan(0);

    const migrationApplied = await migrationService.applyZCodeMigration({
      sourceDir: fakeZCodeDir,
      selection: { ...ALL_MODULES_NO_KEYS, settings: true, includeApiKeys: false },
      strategy: "merge",
      keychainConsentConfirmed: false,
    });
    expect(migrationApplied.snapshotDir).toContain("pre-import-");
    expect(await readFile(zcodeSettingsPath, "utf8")).toBe(zcodeSettingsRaw);
  });

  it("exposes data-portability only to desktop-continuous local attachments", () => {
    const webPolicy = resolveWindowHostServiceExposurePolicy("web-remote-replayable");
    expect(webPolicy).toBeDefined();
    expect(webPolicy?.allowedChannels.has(IDataPortabilityService.channelName)).toBe(false);

    const fakeService = {} as IDataPortabilityService;
    const services = new ServiceCollection().register(IDataPortabilityService, fakeService);

    const desktopServer = createRecordingChannelServer();
    exposeWindowHostAttachmentServices({
      server: desktopServer.server,
      services,
      clientMode: "desktop-continuous",
      attachmentScope: { kind: "local" },
    });
    expect(desktopServer.channels).toContain(IDataPortabilityService.channelName);

    const webRemoteServer = createRecordingChannelServer();
    exposeWindowHostAttachmentServices({
      server: webRemoteServer.server,
      services,
      clientMode: "web-remote-replayable",
      attachmentScope: { kind: "local" },
    });
    expect(webRemoteServer.channels).not.toContain(IDataPortabilityService.channelName);

    expect(
      REMOTE_WORKSPACE_RPC_REGISTRATIONS.some(
        ([accessorKey, descriptor]) =>
          accessorKey === "dataPortabilityService" ||
          descriptor.channelName === IDataPortabilityService.channelName,
      ),
    ).toBe(false);

    const fakeCredentialService = {
      load: async () => null,
      save: async () => {},
      delete: async () => {},
      inspectStore: async () => ({}),
      recoverStore: async () => ({}),
    };
    const sourceSettingsAccessor = new Proxy({} as IServiceAccessor, {
      get: (_target, key) => {
        if (key === "dataPortabilityService") return fakeService;
        if (key === "credentialService") return fakeCredentialService;
        return {};
      },
    });
    const sourceSettingsCollection = createSourceSettingsServiceCollection(sourceSettingsAccessor);
    expect(sourceSettingsCollection.getOptional(IDataPortabilityService)).toBeUndefined();
    const sourceSettingsServer = createRecordingChannelServer();
    sourceSettingsCollection.exposeOnChannelServer(sourceSettingsServer.server);
    expect(sourceSettingsServer.channels).not.toContain(IDataPortabilityService.channelName);
  });

  it("creates RemoteServiceAccess and MessagePort proxy only when explicitly enabled", () => {
    const requestedChannels: string[] = [];
    const fakeClient: IChannelClient = {
      getChannel(channelName: string): IChannel {
        requestedChannels.push(channelName);
        return {
          call: async () => undefined,
          listen: () => ({ dispose: () => {} }),
        };
      },
    };

    const defaultAccess = new RemoteServiceAccess(fakeClient);
    expect(defaultAccess.dataPortabilityService).toBeUndefined();
    expect(requestedChannels).not.toContain(IDataPortabilityService.channelName);

    const disabledAccess = new RemoteServiceAccess(fakeClient, { dataPortabilityService: false });
    expect(disabledAccess.dataPortabilityService).toBeUndefined();
    expect(requestedChannels).not.toContain(IDataPortabilityService.channelName);

    const enabledAccess = new RemoteServiceAccess(fakeClient, { dataPortabilityService: true });
    expect(enabledAccess.dataPortabilityService).toBeDefined();
    expect(requestedChannels).toContain(IDataPortabilityService.channelName);

    const defaultChannel = new MessageChannel();
    const defaultConn = createMessagePortServiceConnection(defaultChannel.port1);
    expect(defaultConn.services.dataPortabilityService).toBeUndefined();
    defaultConn.dispose();
    defaultChannel.port2.close();

    const enabledChannel = new MessageChannel();
    const enabledConn = createMessagePortServiceConnection(enabledChannel.port1, {
      dataPortabilityService: true,
    });
    expect(enabledConn.services.dataPortabilityService).toBeDefined();
    enabledConn.dispose();
    enabledChannel.port2.close();
  });
});
