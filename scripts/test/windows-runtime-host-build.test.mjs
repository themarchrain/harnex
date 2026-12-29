import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveRuntimeHostBuild, verifyRuntimeHostPe } from "../build-windows-runtime-host.mjs";
import {
  mapVisualStudioMajorToGenerator,
  resolveWindowsVisualStudioGenerator,
} from "../windows-vs-generator.mjs";

test("Windows builds both supported architectures with the matching MSVC target", () => {
  const probe = () => "";
  assert.deepEqual(resolveRuntimeHostBuild("x64", "win32", undefined, { env: {}, probeInstallationVersion: probe }).configureArgs, [
    "-G",
    "Visual Studio 17 2022",
    "-A",
    "x64",
  ]);
  assert.deepEqual(resolveRuntimeHostBuild("arm64", "win32", undefined, { env: {}, probeInstallationVersion: probe }).configureArgs, [
    "-G",
    "Visual Studio 17 2022",
    "-A",
    "ARM64",
  ]);
  assert.throws(() => resolveRuntimeHostBuild("ia32", "win32"), /architecture/);
});
test("Windows generator respects CMAKE_GENERATOR and detects installed Visual Studio versions", () => {
  assert.equal(mapVisualStudioMajorToGenerator(18), "Visual Studio 18 2026");
  assert.equal(mapVisualStudioMajorToGenerator("17"), "Visual Studio 17 2022");
  assert.equal(mapVisualStudioMajorToGenerator(16), "Visual Studio 16 2019");
  assert.equal(mapVisualStudioMajorToGenerator(15), undefined);

  assert.deepEqual(
    resolveRuntimeHostBuild("x64", "win32", undefined, {
      env: { CMAKE_GENERATOR: "  Ninja  " },
      probeInstallationVersion: () => {
        throw new Error("should not probe when CMAKE_GENERATOR is set");
      },
    }).configureArgs,
    ["-G", "Ninja", "-A", "x64"],
  );
  assert.deepEqual(
    resolveRuntimeHostBuild("x64", "win32", undefined, {
      env: {},
      probeInstallationVersion: () => "18.0.1234.5\r\n",
    }).configureArgs,
    ["-G", "Visual Studio 18 2026", "-A", "x64"],
  );
  assert.deepEqual(
    resolveRuntimeHostBuild("arm64", "win32", undefined, {
      env: {},
      probeInstallationVersion: () => "17.12.3\r\n",
    }).configureArgs,
    ["-G", "Visual Studio 17 2022", "-A", "ARM64"],
  );

  const queries = [];
  assert.equal(
    resolveWindowsVisualStudioGenerator({
      env: {},
      hostPlatform: "linux",
      probeInstallationVersion: (args) => {
        queries.push(args);
        return queries.length === 1 ? "" : "16.11.40\r\n";
      },
    }),
    "Visual Studio 16 2019",
  );
  assert.equal(queries.length, 2);
  assert.ok(queries[0].includes("Microsoft.VisualStudio.Component.VC.Tools.x86.x64"));
  assert.ok(!queries[1].includes("-requires"));

  assert.equal(
    resolveWindowsVisualStudioGenerator({
      env: {},
      hostPlatform: "win32",
      probeInstallationVersion: () => {
        const err = new Error("ENOENT");
        err.code = "ENOENT";
        throw err;
      },
    }),
    "Visual Studio 17 2022",
  );
  assert.equal(
    resolveWindowsVisualStudioGenerator({
      env: {},
      hostPlatform: "win32",
      probeInstallationVersion: () => "15.9.0",
    }),
    "Visual Studio 17 2022",
  );
  assert.equal(
    resolveWindowsVisualStudioGenerator({ env: {}, hostPlatform: "darwin" }),
    "Visual Studio 17 2022",
  );
});
test("cross builds explicitly select a Windows compiler", () => {
  assert.ok(
    resolveRuntimeHostBuild("x64", "linux").configureArgs.includes("-DCMAKE_SYSTEM_NAME=Windows"),
  );
  assert.ok(
    resolveRuntimeHostBuild("arm64", "linux", "example-clang++").configureArgs.includes(
      "-DCMAKE_CXX_COMPILER=example-clang++",
    ),
  );
});
test("packaging rejects wrong-architecture and corrupt PE binaries", () => {
  const bytes = Buffer.alloc(128);
  bytes.write("MZ");
  bytes.writeUInt32LE(64, 60);
  bytes.write("PE\0\0", 64);
  bytes.writeUInt16LE(0x8664, 68);
  verifyRuntimeHostPe(bytes, "x64");
  assert.throws(() => verifyRuntimeHostPe(bytes, "arm64"), /architecture/);
  assert.throws(() => verifyRuntimeHostPe(Buffer.from("bad"), "x64"), /PE/);
});
