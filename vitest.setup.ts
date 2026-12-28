import { afterEach, vi } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";

process.env.GIT_CONFIG_COUNT = "2";

// Bugfix: Git Bash 会把 /usr/bin（GNU tar 1.35）注入 PATH 最前，子进程 spawn "tar"
// 解析到 GNU tar 后会把归档参数里的 `C:` 当远程主机（"Cannot connect to C"），
// zcode-server-cli 打包/发布与 native-search 归档类测试因此在 Windows 开发机整批失败。
// 真实 Windows 用户 PATH 中 System32 本就靠前、产品环境一直用 bsdtar；这里恢复同样顺序。
if (process.platform === "win32") {
  const system32 = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  if (existsSync(join(system32, "tar.exe"))) {
    const entries = (process.env.PATH ?? "").split(";");
    const rest = entries.filter((entry) => entry.toLowerCase() !== system32.toLowerCase());
    process.env.PATH = [system32, ...rest].join(";");
  }
}
process.env.GIT_CONFIG_KEY_0 = "core.autocrlf";
process.env.GIT_CONFIG_VALUE_0 = "false";
process.env.GIT_CONFIG_KEY_1 = "core.eol";
process.env.GIT_CONFIG_VALUE_1 = "lf";
process.env.ZCODE_TEST_RELEASE_TARGET = process.env.ZCODE_TEST_RELEASE_TARGET ?? "darwin";
process.env.ZCODE_TEST_RELEASE_ARCH = process.env.ZCODE_TEST_RELEASE_ARCH ?? "aarch64";
process.env.ZCODE_TEST_CLIENT_CONFIG_PLATFORM =
  process.env.ZCODE_TEST_CLIENT_CONFIG_PLATFORM ?? "darwin-aarch64";
// Bugfix: 桌面端会把自定义 dataBaseDir 通过环境变量注入到 host/git 子进程。
// 很多服务层单测只通过覆盖 HOME 来隔离临时目录；若保留该变量，路径解析会继续优先命中真实 dataBaseDir，
// 从而导致“终端本地跑通过，但应用内 git push 触发 pre-push 时大量用例误写到同一目录”。
// 这里在测试入口统一清理，保证单测默认只受各自显式设置的 HOME / setDataBaseDir 控制。
delete process.env.HARNEX_DATA_BASE_DIR;
delete process.env.HARNEX_DESKTOP_SETTINGS_HOME_DIR;
delete process.env.HARNEX_DESKTOP_HOME_DIR;

afterEach(() => {
  delete process.env.HARNEX_DATA_BASE_DIR;
  delete process.env.HARNEX_DESKTOP_SETTINGS_HOME_DIR;
  delete process.env.HARNEX_DESKTOP_HOME_DIR;
});

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();

  return {
    ...actual,
    homedir: () => {
      const envHome = process.env.HOME?.trim() || process.env.USERPROFILE?.trim();
      return envHome && envHome.length > 0 ? envHome : actual.homedir();
    },
  };
});

// 测试进程默认使用合成凭据密钥并阻断真实原生钥匙串，避免工程测试触碰宿主机凭据存储。
process.env.HARNEX_CREDENTIAL_SECRET =
  process.env.HARNEX_CREDENTIAL_SECRET ?? "harnex-test-credential-secret-0123456789";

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
