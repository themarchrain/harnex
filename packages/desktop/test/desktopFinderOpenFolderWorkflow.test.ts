import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installFinderOpenFolderWorkflow } from "../src/main/desktopFinderOpenFolderWorkflow.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "harnex-finder-workflow-"));
  tempDirs.push(dir);
  return dir;
}

describe("Finder open-folder workflow isolation", () => {
  it("installs production and preview workflows side by side without overwriting each other", () => {
    const homeDir = makeTempDir();
    const logger = { info: vi.fn(), warn: vi.fn() };
    let refreshCount = 0;
    const refreshServicesIndex = () => {
      refreshCount += 1;
    };

    installFinderOpenFolderWorkflow({
      platform: "darwin",
      locale: "en-US",
      homeDir,
      logger,
      productFlavor: "production",
      refreshServicesIndex,
    });
    installFinderOpenFolderWorkflow({
      platform: "darwin",
      locale: "zh-CN",
      homeDir,
      logger,
      productFlavor: "preview",
      refreshServicesIndex,
    });

    const servicesDir = join(homeDir, "Library", "Services");
    const productionDir = join(servicesDir, "Open in Harnex.workflow");
    const previewDir = join(servicesDir, "Open in Harnex Preview.workflow");
    expect(existsSync(productionDir)).toBe(true);
    expect(existsSync(previewDir)).toBe(true);

    const productionInfo = readFileSync(join(productionDir, "Contents", "Info.plist"), "utf8");
    const previewInfo = readFileSync(join(previewDir, "Contents", "Info.plist"), "utf8");
    expect(productionInfo).toContain("<string>dev.harnex.app.finder-open-workflow</string>");
    expect(productionInfo).toContain("<string>Open in Harnex</string>");
    expect(previewInfo).toContain("<string>dev.harnex.app.preview.finder-open-workflow</string>");
    expect(previewInfo).toContain("<string>在 Harnex Preview 中打开</string>");

    const productionWorkflow = readFileSync(
      join(productionDir, "Contents", "document.wflow"),
      "utf8",
    );
    const previewWorkflow = readFileSync(join(previewDir, "Contents", "document.wflow"), "utf8");
    expect(productionWorkflow).toContain("harnex://workspace/open?path=${encoded}");
    expect(productionWorkflow).not.toContain("harnex-preview://");
    expect(previewWorkflow).toContain("harnex-preview://workspace/open?path=${encoded}");
    expect(refreshCount).toBe(2);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
