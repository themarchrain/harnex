import http from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createNetworkProxyFetch } from "../src/network/proxy-fetch.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("proxy fetch official egress policy", () => {
  it.each([
    "https://zcode.z.ai/api/v1/zcode-plan/chat/completions",
    "https://cdn-zcode.z.ai/zcode/electron/releases/latest-mac.yml",
    "https://cdn.codegeex.cn/bin/zcode",
  ])("blocks direct request to official endpoint %s before fetch", async (url) => {
    const fetchMock = vi.fn(async () => new Response("unexpected", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const fetch = createNetworkProxyFetch({});

    await expect(fetch(url)).rejects.toThrow("Official platform endpoint is disabled");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    "https://api.openai.com/v1/responses",
    "https://api.anthropic.com/v1/messages",
    "https://open.bigmodel.cn/api/anthropic/v1/messages",
    "https://api.z.ai/api/anthropic/v1/messages",
    "https://cdn-zcode.z.ai/zcode/preinstalled-tools/node-24.14.0-darwin-arm64.tar.gz",
    "https://cdn-zcode.z.ai/zcode/official-plugin/marketplace.json",
  ])("allows direct request to %s", async (url) => {
    const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const fetch = createNetworkProxyFetch({});

    const response = await fetch(url);

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(url);
  });

  it("blocks a 302 redirect whose Location points to a blocked official endpoint", async () => {
    const server = http.createServer((_request, response) => {
      response.writeHead(302, {
        location: "https://zcode.z.ai/api/v1/zcode-plan/chat/completions",
      });
      response.end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const { port } = server.address() as AddressInfo;
      const fetch = createNetworkProxyFetch({});

      await expect(fetch(`http://127.0.0.1:${port}/redirect`)).rejects.toThrow(
        "Official platform endpoint is disabled",
      );
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("follows an allowed redirect on a local endpoint", async () => {
    const server = http.createServer((request, response) => {
      if (request.url === "/redirect") {
        response.writeHead(302, { location: "/final" });
        response.end();
        return;
      }
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("final");
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const { port } = server.address() as AddressInfo;
      const fetch = createNetworkProxyFetch({});

      const response = await fetch(`http://127.0.0.1:${port}/redirect`);

      expect(response.status).toBe(200);
      expect(await response.text()).toBe("final");
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
