import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { isPackaged: false } }));

import { getDataBaseDir, getDataBaseDirEnv, setDataBaseDir } from "@zcode/services/node";
import { buildHostProcessEnv } from "../src/main/desktopRuntimeEnv.js";

const previousDataBaseDir = getDataBaseDir();

afterEach(() => {
  setDataBaseDir(previousDataBaseDir);
});

describe("dataBaseDir child environment", () => {
  it("injects HARNEX_DATA_BASE_DIR into host, CLI, and worker environments for custom dirs", () => {
    const customDataBaseDir = "/tmp/harnex-custom-data-root";
    setDataBaseDir(customDataBaseDir);

    expect(getDataBaseDirEnv()).toEqual({ HARNEX_DATA_BASE_DIR: customDataBaseDir });
    expect(buildHostProcessEnv({}).HARNEX_DATA_BASE_DIR).toBe(customDataBaseDir);
  });

  it("omits HARNEX_DATA_BASE_DIR when the data base dir is the default home", () => {
    setDataBaseDir(previousDataBaseDir);

    expect(getDataBaseDirEnv()).toEqual({});
    expect(buildHostProcessEnv({}).HARNEX_DATA_BASE_DIR).toBeUndefined();
  });
});
