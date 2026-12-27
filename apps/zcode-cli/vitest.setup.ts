import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { vi } from "vitest";

// 测试进程默认使用合成凭据密钥，避免未显式传入 env 的路径访问宿主机钥匙串。
process.env.HARNEX_CREDENTIAL_SECRET =
  process.env.HARNEX_CREDENTIAL_SECRET ?? "harnex-test-credential-secret-0123456789";

// 测试进程的数据根默认落到临时目录：未显式指定 HARNEX_DATA_BASE_DIR 时自动创建并在进程退出后删除，
// 避免单测把插件缓存、会话数据库与日志写进宿主机 ~/.harnex。
const realHome = resolve(userInfo().homedir);
const explicitDataRoot = process.env.HARNEX_DATA_BASE_DIR?.trim();
const dataRoot = explicitDataRoot || mkdtempSync(join(tmpdir(), "harnex-cli-vitest-"));
const staysInRealHome = (value: string | undefined): boolean => {
  if (!value?.trim()) return true;
  const rel = relative(realHome, resolve(value));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};
process.env.HARNEX_DATA_BASE_DIR = dataRoot;
for (const key of ["HOME", "USERPROFILE"] as const) {
  if (staysInRealHome(process.env[key])) process.env[key] = dataRoot;
}
if (staysInRealHome(process.env.XDG_CONFIG_HOME)) {
  process.env.XDG_CONFIG_HOME = join(dataRoot, ".config");
}
if (staysInRealHome(process.env.XDG_DATA_HOME)) {
  process.env.XDG_DATA_HOME = join(dataRoot, ".local", "share");
}
if (!explicitDataRoot) {
  const cleanup = () => rmSync(dataRoot, { recursive: true, force: true });
  // fork worker 结束时由进程池发 SIGTERM 终止，默认不触发 exit 事件，需要接住信号后再清理。
  process.on("exit", cleanup);
  process.on("SIGTERM", () => {
    cleanup();
    process.exit(0);
  });
}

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
