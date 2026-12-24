import { afterEach, describe, expect, it, vi } from "vitest";
import { createStaticProviderEndpointRoutingPort } from "../src/model/official-coding-plan-gateway.js";
import { createProviderEndpointRoutingFetch } from "../src/model/provider-endpoint-routing-fetch.js";

const OFFICIAL_ORIGIN = "https://zcode.z.ai";
const BIGMODEL_MESSAGES = "https://open.bigmodel.cn/api/anthropic/v1/messages";
const ZAI_MESSAGES = "https://api.z.ai/api/anthropic/v1/messages";

afterEach(() => vi.unstubAllGlobals());

describe("static provider endpoint routing", () => {
  it.each([
    BIGMODEL_MESSAGES,
    `${BIGMODEL_MESSAGES}?id=a%2Bb&empty=`,
    "https://OPEN.BIGMODEL.CN:443/api/anthropic/v1/messages/",
    ZAI_MESSAGES,
    `${ZAI_MESSAGES}?id=a%2Bb&empty=`,
  ])("keeps %s direct without configuration IO", async (requestUrl) => {
    const network = vi.fn(() => {
      throw new Error("unexpected configuration request");
    });
    vi.stubGlobal("fetch", network);
    const port = createStaticProviderEndpointRoutingPort(OFFICIAL_ORIGIN);
    await expect(port.resolve(requestUrl)).resolves.toEqual({
      routed: false,
      url: requestUrl,
    });
    expect(network).not.toHaveBeenCalled();
  });

  it.each([
    "http://open.bigmodel.cn/api/anthropic/v1/messages",
    "https://open.bigmodel.cn:444/api/anthropic/v1/messages",
    "https://open.bigmodel.cn/api/anthropic/v1/messages/count_tokens",
    "https://open.bigmodel.cn/api/anthropic/v1/complete",
    "https://sub.open.bigmodel.cn/api/anthropic/v1/messages",
    "https://provider.example.test/api/anthropic/v1/messages",
    "not a URL",
  ])("leaves unmatched endpoint %s unchanged", async (url) => {
    await expect(
      createStaticProviderEndpointRoutingPort(OFFICIAL_ORIGIN).resolve(url),
    ).resolves.toEqual({
      routed: false,
      url,
    });
  });

  it.each(["string", "URL", "Request"])(
    "passes through common transport with %s input",
    async (kind) => {
      const controller = new AbortController();
      const body = JSON.stringify({ stream: true, model: "example" });
      const init = {
        method: "POST",
        body,
        signal: controller.signal,
        headers: {
          Host: "open.bigmodel.cn",
          Authorization: "Bearer example",
          "x-api-key": "example-key",
        },
      };
      const response = new Response("data: first\n\ndata: second\n\n", { status: 200 });
      let sent: Request | undefined;
      const transport = createProviderEndpointRoutingFetch({
        routingPort: createStaticProviderEndpointRoutingPort(OFFICIAL_ORIGIN),
        fetch: async (input, options) => {
          sent = new Request(input, options);
          return response;
        },
      });
      const input =
        kind === "Request"
          ? new Request(BIGMODEL_MESSAGES, init)
          : kind === "URL"
            ? new URL(BIGMODEL_MESSAGES)
            : BIGMODEL_MESSAGES;
      expect(await transport(input, kind === "Request" ? undefined : init)).toBe(response);
      expect(sent?.url).toBe(BIGMODEL_MESSAGES);
      expect(sent?.method).toBe("POST");
      expect(sent?.headers.get("authorization")).toBe("Bearer example");
      expect(sent?.headers.get("x-api-key")).toBe("example-key");
      await expect(sent?.text()).resolves.toBe(body);
      controller.abort();
      expect(sent?.signal.aborted).toBe(true);
      await expect(response.text()).resolves.toBe("data: first\n\ndata: second\n\n");
    },
  );
});
