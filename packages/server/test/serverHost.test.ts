import { describe, expect, it } from "vitest";
import { resolveServerHost } from "../src/http.js";

describe("server host resolution", () => {
  it("reads HARNEX_SERVER_HOST and ignores legacy ZCODE_SERVER_HOST", () => {
    expect(
      resolveServerHost({
        HARNEX_SERVER_HOST: " 127.0.0.1 ",
        ZCODE_SERVER_HOST: "0.0.0.0",
      }),
    ).toBe("127.0.0.1");
    expect(resolveServerHost({ ZCODE_SERVER_HOST: "0.0.0.0" })).toBeUndefined();
    expect(resolveServerHost({ HOST: "0.0.0.0" })).toBe("0.0.0.0");
    expect(resolveServerHost({ HARNEX_SERVER_HOST: "127.0.0.1", HOST: "0.0.0.0" })).toBe(
      "127.0.0.1",
    );
  });
});
