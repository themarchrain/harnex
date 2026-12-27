import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { createSystemCredentialCipher } from "@zcode/shared/credential-security";
import { createSharedZCodeCredentialStore } from "../src/auth/shared-credentials.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "zcode-keychain-isolation-"));
  dirs.push(dir);
  return { dir, filePath: join(dir, "credentials.json") };
}

describe("test credential storage isolation", () => {
  it("replaces the native keyring module with the in-memory test double", async () => {
    const keyring = (await import("@napi-rs/keyring")) as unknown as {
      __harnexSyntheticKeyringMock?: boolean;
      AsyncEntry: new (
        service: string,
        account: string,
      ) => {
        __harnexSyntheticKeyringEntry?: boolean;
      };
    };
    expect(keyring.__harnexSyntheticKeyringMock).toBe(true);
    const entry = new keyring.AsyncEntry("service", "account");
    expect(entry.__harnexSyntheticKeyringEntry).toBe(true);
  });

  it("isolates default system storage without requiring host environment variables", async () => {
    const { dir, filePath } = await fixture();
    const cipher = createSystemCredentialCipher({ filePath, env: {} });
    const encrypted = await cipher.encrypt("isolated-value");
    expect(encrypted).toMatch(/^enc:v2:os:/);
    expect(await cipher.decrypt(encrypted)).toBe("isolated-value");

    // 只传数据目录、不传受管密钥的调用同样不能回落到宿主机钥匙串。
    const store = createSharedZCodeCredentialStore({
      filePath,
      env: { HARNEX_DATA_BASE_DIR: dir },
    });
    await store.save("token", "isolated-store-value");
    expect(await store.load("token")).toBe("isolated-store-value");
  });
});
