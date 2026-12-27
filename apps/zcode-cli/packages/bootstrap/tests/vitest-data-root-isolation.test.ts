import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveZCodeDataBaseDir } from "@zcode/adapters/config";
import { getDefaultLogDir } from "@zcode/adapters/logging";

const isolatedRoot = process.env.HARNEX_DATA_BASE_DIR?.trim() ?? "";

function isWithin(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

describe("vitest data root isolation", () => {
  it("points the process data root at an existing directory", () => {
    expect(isolatedRoot).not.toBe("");
    expect(isAbsolute(isolatedRoot)).toBe(true);
    expect(existsSync(isolatedRoot)).toBe(true);
    expect(statSync(isolatedRoot).isDirectory()).toBe(true);
    expect(resolveZCodeDataBaseDir()).toBe(isolatedRoot);
  });

  it("redirects homedir() so default log paths stay inside the isolated root", () => {
    expect(isWithin(isolatedRoot, homedir())).toBe(true);
    expect(isWithin(isolatedRoot, getDefaultLogDir())).toBe(true);
  });

  it("keeps every profile variable inside the isolated root", () => {
    for (const key of ["HOME", "USERPROFILE", "XDG_CONFIG_HOME", "XDG_DATA_HOME"] as const) {
      expect(process.env[key], key).toBeDefined();
      expect(isWithin(isolatedRoot, process.env[key] ?? ""), key).toBe(true);
    }
  });
});
