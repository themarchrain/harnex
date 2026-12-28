import { describe, expect, it } from "vitest";
import {
  AccountProviderService,
  ModelConfigRules,
  ProviderConfigMap,
  ProviderTemplateMap,
  createAccountProviderConfigSnapshot,
  type AccountProviderConfigSnapshot,
  type ProviderConfigSnapshot,
} from "@zcode/provider";
import { createProviderRuntimeFromConfigRuntime } from "../src/model-provider/providerRuntime.js";

const configSnapshot: ProviderConfigSnapshot = {
  revision: "config-rev-1",
  zcodeBuiltinRevision: "builtin-rev-1",
  personalRevision: "personal-rev-1",
  zcodeBuiltinProviders: ProviderConfigMap.empty(),
  zcodeBuiltinProviderTemplates: ProviderTemplateMap.empty(),
  personalProviders: ProviderConfigMap.empty(),
  zcodeBuiltinModelRules: new ModelConfigRules(),
  personalModels: new ModelConfigRules(),
  personalProviderOrder: [],
};

function createFakeConfigRuntime() {
  const listeners = new Set<(reason: string) => void>();
  const configSource = {
    async read() {
      return configSnapshot;
    },
    onDidChange(listener: (reason: string) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    addPersonalModel() {
      throw new Error("not used");
    },
  };
  return {
    configService: configSource,
    start: async () => {},
    dispose() {},
    refreshZCodeBuiltin: async () => "skipped" as const,
  };
}

describe("provider startup isolation", () => {
  it("starts and refreshes locally without resolving account or subscription sources", async () => {
    let networkReadCount = 0;
    let localReadCount = 0;
    let refreshCount = 0;
    const accountSnapshot = createAccountProviderConfigSnapshot(
      configSnapshot.zcodeBuiltinRevision,
      ProviderConfigMap.empty(),
    );
    const accountSource = {
      async read() {
        networkReadCount += 1;
        throw new Error("startup must not resolve account over the network");
      },
      async readLocal() {
        localReadCount += 1;
        return accountSnapshot;
      },
      async refresh() {
        refreshCount += 1;
        return accountSnapshot;
      },
      onDidChange() {
        return () => {};
      },
    };
    const runtime = createProviderRuntimeFromConfigRuntime({
      configRuntime: createFakeConfigRuntime() as never,
      accountSource,
    });
    try {
      await runtime.start();
      const view = await runtime.providerSettings.refreshLocal("startup-local");
      expect(view.providers).toEqual([]);
      expect(networkReadCount).toBe(0);
      expect(refreshCount).toBe(0);
      expect(localReadCount).toBeGreaterThan(0);

      await runtime.providerSettings.refresh("explicit-login");
      expect(refreshCount).toBe(1);
      expect(networkReadCount).toBe(0);
    } finally {
      runtime.dispose();
    }
  });

  it("returns a local fail-closed account snapshot before any explicit refresh", async () => {
    const configSource = {
      async read() {
        return configSnapshot;
      },
      onDidChange() {
        return () => {};
      },
    };
    let resolveCount = 0;
    const service = new AccountProviderService({
      configSource,
      resolve: async () => {
        resolveCount += 1;
        return { providers: ProviderConfigMap.empty(), states: {} };
      },
    });
    try {
      const snapshot: AccountProviderConfigSnapshot = await service.readLocal();
      expect(snapshot.basedOnZCodeBuiltinRevision).toBe(configSnapshot.zcodeBuiltinRevision);
      expect(snapshot.providers.toJSON()).toEqual([]);
      expect(resolveCount).toBe(0);

      await service.refresh("manual");
      expect(resolveCount).toBe(1);
    } finally {
      service.dispose();
    }
  });
});
