import { vi } from "vitest";

// 测试进程默认使用合成凭据密钥，避免未显式传入 env 的路径访问宿主机钥匙串。
process.env.ZCODE_CREDENTIAL_SECRET =
  process.env.ZCODE_CREDENTIAL_SECRET ?? "harnex-test-credential-secret-0123456789";

// 显式传入空 env 的用例会走默认系统密钥路径；在测试进程内用内存实现阻断真实原生钥匙串。
vi.mock("@napi-rs/keyring", () => {
  const values = new Map<string, string>();
  class AsyncEntry {
    readonly __harnexSyntheticKeyringEntry = true;
    private readonly key: string;

    constructor(service: string, account: string) {
      this.key = `${service}\u0000${account}`;
    }

    async getPassword(): Promise<string | null> {
      return values.get(this.key) ?? null;
    }

    async setPassword(password: string): Promise<void> {
      values.set(this.key, password);
    }
  }
  return {
    AsyncEntry,
    __harnexSyntheticKeyringMock: true,
  };
});
