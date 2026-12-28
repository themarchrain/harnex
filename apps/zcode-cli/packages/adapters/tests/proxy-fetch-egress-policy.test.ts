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

  it.each([
    "https://cdn-zcode.z.ai/zcode/preinstalled-tools/node-24.14.0-darwin-arm64.tar.gz",
    "https://cdn-zcode.z.ai/zcode/official-plugin/marketplace.json",
  ])("rejects non-readonly static asset request on %s", async (url) => {
    const fetchMock = vi.fn(async () => new Response("unexpected", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const fetch = createNetworkProxyFetch({});

    await expect(fetch(url, { method: "POST", body: "payload" })).rejects.toThrow(
      "Official static asset endpoint only allows GET and HEAD",
    );
    await expect(
      fetch(url, { method: "HEAD", headers: { authorization: "Bearer secret" } }),
    ).rejects.toThrow("Official static asset endpoint rejects request header: authorization");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    "authorization",
    "cookie",
    "x-api-key",
    "x-goog-api-key",
    "x-coding-plan-api-key",
    "x-zcode-trace-id",
    "x-request-id",
  ])("rejects static asset request carrying %s header", async (headerName) => {
    const fetchMock = vi.fn(async () => new Response("unexpected", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const fetch = createNetworkProxyFetch({});

    await expect(
      fetch("https://cdn-zcode.z.ai/zcode/official-plugin/marketplace.json", {
        headers: { [headerName]: "sensitive" },
      }),
    ).rejects.toThrow(`Official static asset endpoint rejects request header: ${headerName}`);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([307, 308])(
    "strips provider key headers on %s cross-origin redirect while preserving method and body",
    async (status) => {
      const server = http.createServer((_request, response) => {
        response.writeHead(status, {
          location: "https://api.example.test/v1/upload",
        });
        response.end();
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const realFetch = globalThis.fetch.bind(globalThis);
      const remoteRequests: { init?: RequestInit; url: string }[] = [];
      try {
        const { port } = server.address() as AddressInfo;
        const fetch = createNetworkProxyFetch({
          fetch: async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            if (url === "https://api.example.test/v1/upload") {
              remoteRequests.push({ init: init ?? undefined, url });
              return new Response("ok", { status: 200 });
            }
            return realFetch(input, init);
          },
        });

        const response = await fetch(`http://127.0.0.1:${port}/upload`, {
          body: "payload",
          headers: {
            "content-type": "text/plain",
            "x-api-key": "provider-key",
            "x-coding-plan-api-key": "plan-key",
            "x-goog-api-key": "google-key",
            authorization: "Bearer secret",
          },
          method: "POST",
        });

        expect(response.status).toBe(200);
        expect(remoteRequests).toHaveLength(1);
        const remote = remoteRequests[0]!;
        expect(remote.init?.method).toBe("POST");
        const remoteBody = remote.init?.body;
        expect(
          typeof remoteBody === "string"
            ? remoteBody
            : new TextDecoder().decode(remoteBody as Uint8Array),
        ).toBe("payload");
        const headers = new Headers(remote.init?.headers);
        expect(headers.get("authorization")).toBeNull();
        expect(headers.get("x-api-key")).toBeNull();
        expect(headers.get("x-goog-api-key")).toBeNull();
        expect(headers.get("x-coding-plan-api-key")).toBeNull();
        expect(headers.get("content-type")).toBe("text/plain");
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  );

  it("blocks a static asset redirect pointing to a blocked official path", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: {
            location: "https://cdn-zcode.z.ai/zcode/electron/releases/latest-mac.yml",
          },
        }),
    );
    const fetch = createNetworkProxyFetch({ fetch: fetchMock });

    await expect(
      fetch("https://cdn-zcode.z.ai/zcode/official-plugin/marketplace.json"),
    ).rejects.toThrow("Official platform endpoint is disabled");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: "Go to Go",
      from: "https://opencode.ai/zen/go/v1",
      to: "https://opencode.ai/zen/go/v1/messages",
      expectedSession: "session-1",
    },
    {
      name: "Go to Zen",
      from: "https://opencode.ai/zen/go/v1",
      to: "https://opencode.ai/inference/zen/v1/messages",
      expectedSession: null,
    },
    {
      name: "Go to another provider",
      from: "https://opencode.ai/inference/go/v1/messages",
      to: "https://vendor.example/v1/messages",
      expectedSession: null,
    },
  ])("handles OpenCode Go session headers on $name redirect", async ({ from, to, expectedSession }) => {
    const requests: { url: string; headers: Headers }[] = [];
    const fetch = createNetworkProxyFetch({
      fetch: async (input, init) => {
        const url = input instanceof URL ? input.href : String(input);
        requests.push({ url, headers: new Headers(init?.headers) });
        return requests.length === 1
          ? new Response(null, { status: 307, headers: { location: to } })
          : new Response("ok", { status: 200 });
      },
    });

    const response = await fetch(from, { headers: { "x-opencode-session": "session-1" } });

    expect(response.status).toBe(200);
    expect(requests).toHaveLength(2);
    expect(requests[0]?.headers.get("x-opencode-session")).toBe("session-1");
    expect(requests[1]?.headers.get("x-opencode-session")).toBe(expectedSession);
  });

  it("preserves custom headers for non-Go direct and redirected requests", async () => {
    const requests: { url: string; headers: Headers }[] = [];
    const fetch = createNetworkProxyFetch({
      fetch: async (input, init) => {
        const url = input instanceof URL ? input.href : String(input);
        requests.push({ url, headers: new Headers(init?.headers) });
        return requests.length === 1
          ? new Response(null, { status: 307, headers: { location: "https://vendor.example/final" } })
          : new Response("ok", { status: 200 });
      },
    });

    const response = await fetch("https://vendor.example/start", {
      headers: { "x-custom": "custom-value" },
    });

    expect(response.status).toBe(200);
    expect(requests.every((request) => request.headers.get("x-custom") === "custom-value")).toBe(
      true,
    );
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
