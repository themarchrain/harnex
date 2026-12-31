import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/main/logger.js", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

import { exportLogs } from "../src/main/exportLogs.js";

const tempDirs: string[] = [];

function createSandbox() {
  const rootDir = mkdtempSync(join(tmpdir(), "harnex-export-logs-test-"));
  tempDirs.push(rootDir);
  return {
    sourceDir: join(rootDir, "source"),
    outputRootDir: join(rootDir, "output"),
    stageRootDir: join(rootDir, "stage"),
  };
}

function toPosixRelative(rootDir: string, targetPath: string): string {
  return relative(rootDir, targetPath).replaceAll("\\", "/");
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("exportLogs archive naming", () => {
  const fixedNow = () => new Date(2026, 11, 31, 11, 45, 0);
  const expectedTimestamp = "20261231-114500";
  const expectedBaseName = `harnex-logs-${expectedTimestamp}`;

  it("uses harnex-logs prefix for zip export path and directory", async () => {
    const { sourceDir, outputRootDir, stageRootDir } = createSandbox();
    const artifacts = { files: [], aboutContent: "about" };
    const writeZip = vi.fn().mockResolvedValue(undefined);
    const writeDirectory = vi.fn().mockResolvedValue(undefined);
    const showItemInFolder = vi.fn().mockResolvedValue(undefined);

    const result = await exportLogs({
      now: fixedNow,
      getZCodeDataDir: () => sourceDir,
      getExportLogDir: () => outputRootDir,
      getExportLogStageDir: () => stageRootDir,
      createLogArchiveArtifacts: vi.fn().mockResolvedValue(artifacts),
      writeLogArchiveZip: writeZip,
      writeLogArchiveDirectory: writeDirectory,
      showItemInFolder,
    });

    expect(result.success).toBe(true);
    expect(result.path).toBeDefined();
    const relativeZipPath = toPosixRelative(outputRootDir, result.path!);
    expect(relativeZipPath).toMatch(
      new RegExp(`^${expectedBaseName}-[^/]+/${expectedBaseName}\\.zip$`),
    );
    expect(relativeZipPath).not.toContain("zcode-logs-");
    expect(writeZip).toHaveBeenCalledWith(result.path, artifacts, { stageRootDir });
    expect(writeDirectory).not.toHaveBeenCalled();
    expect(showItemInFolder).toHaveBeenCalledWith(result.path);
  });

  it("uses harnex-logs prefix when falling back to directory export", async () => {
    const { sourceDir, outputRootDir, stageRootDir } = createSandbox();
    const artifacts = { files: [], aboutContent: "about" };
    const writeZip = vi.fn().mockRejectedValue(new Error("simulated zip failure"));
    const writeDirectory = vi.fn().mockResolvedValue(undefined);
    const showItemInFolder = vi.fn().mockResolvedValue(undefined);

    const result = await exportLogs({
      now: fixedNow,
      getZCodeDataDir: () => sourceDir,
      getExportLogDir: () => outputRootDir,
      getExportLogStageDir: () => stageRootDir,
      createLogArchiveArtifacts: vi.fn().mockResolvedValue(artifacts),
      writeLogArchiveZip: writeZip,
      writeLogArchiveDirectory: writeDirectory,
      showItemInFolder,
    });

    expect(result.success).toBe(true);
    expect(result.path).toBeDefined();
    const attemptedZipPath = String(writeZip.mock.calls[0]?.[0]);
    const relativeZipPath = toPosixRelative(outputRootDir, attemptedZipPath);
    const relativeDirPath = toPosixRelative(outputRootDir, result.path!);

    expect(relativeZipPath).toMatch(
      new RegExp(`^${expectedBaseName}-[^/]+/${expectedBaseName}\\.zip$`),
    );
    expect(relativeDirPath).toMatch(new RegExp(`^${expectedBaseName}-[^/]+/${expectedBaseName}$`));
    expect(dirname(result.path!)).toBe(dirname(attemptedZipPath));
    expect(relativeZipPath).not.toContain("zcode-logs-");
    expect(relativeDirPath).not.toContain("zcode-logs-");
    expect(writeDirectory).toHaveBeenCalledWith(result.path, artifacts);
    expect(showItemInFolder).toHaveBeenCalledWith(result.path);
  });
});
