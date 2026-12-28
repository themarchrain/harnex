import { describe, expect, it } from "vitest";
import {
  buildCliZCodeSourceHeaders,
  createRuntimeAiSdkModelExecutionConfig,
  resolveClientLanguageForHeaders,
} from "../src/model-config.js";
import { createModelAdapter, type CreateModelAdapterOptions } from "../src/model-factory.js";

describe("createModelAdapter", () => {
  it("缺少执行基础设施配置时拒绝创建 Adapter", () => {
    expect(() => createModelAdapter({ env: {} } as CreateModelAdapterOptions)).toThrow(
      "requires executionConfig",
    );
  });
});

describe("createRuntimeAiSdkModelExecutionConfig", () => {
  it("不附加默认产品来源 Header，保留网络和路由基础设施", () => {
    const endpointRoutingPort = {
      async resolve(url: string) {
        return { routed: false, url };
      },
    };
    const config = createRuntimeAiSdkModelExecutionConfig(
      { ZCODE_APP_VERSION: "3.9.0", ZCODE_ENV: "test" },
      {
        endpointRoutingPort,
        network: {
          caCertFile: "/tmp/test-ca.pem",
          httpProxy: "http://proxy.example.com",
          noProxy: "localhost",
        },
        sourceTitle: "electron",
      },
    );
    expect(config).toMatchObject({
      defaultHeaders: {},
      endpointRoutingPort,
      network: {
        caCertFile: "/tmp/test-ca.pem",
        httpProxy: "http://proxy.example.com",
        noProxy: "localhost",
      },
    });
  });

  it("过滤空网络配置", () => {
    expect(createRuntimeAiSdkModelExecutionConfig({}, { network: {} })).not.toHaveProperty(
      "network",
    );
  });
});

describe("buildCliZCodeSourceHeaders", () => {
  it("返回空对象，不生成产品来源 Header", () => {
    expect(
      buildCliZCodeSourceHeaders(
        { ZCODE_APP_VERSION: "3.9.0", ZCODE_ENV: "production" },
        { sourceTitle: "cli" },
      ),
    ).toEqual({});
  });
});

describe("resolveClientLanguageForHeaders", () => {
  it("优先使用 Desktop 下发的界面语言", () => {
    expect(resolveClientLanguageForHeaders({ ZCODE_CLIENT_LANGUAGE: " ja-JP " })).toBe("ja-JP");
  });

  it("界面语言为空或含非打印字符时回落进程 Intl", () => {
    const intlLocale = Intl.DateTimeFormat().resolvedOptions().locale;
    for (const value of ["", "  ", "ko\u0001KR"]) {
      expect(resolveClientLanguageForHeaders({ ZCODE_CLIENT_LANGUAGE: value })).toBe(intlLocale);
    }
  });
});
