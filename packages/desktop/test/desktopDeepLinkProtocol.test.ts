import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  extractDeepLinkUrlFromArgs,
  isOAuthCallbackUrl,
  isPaymentCallbackUrl,
  isWorkspaceOpenUrl,
  resolveDeepLinkScheme,
} from "../src/main/desktopDeepLinkUrl.js";
import {
  createLinuxDeepLinkDesktopEntry,
  registerLinuxDeepLinkProtocol,
} from "../src/main/desktopLinuxDeepLinkRegistration.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { force: true, recursive: true });
});

describe("flavor-specific deep link scheme", () => {
  it("keeps production on harnex and derives preview to harnex-preview", () => {
    expect(resolveDeepLinkScheme("production")).toBe("harnex");
    expect(resolveDeepLinkScheme("preview")).toBe("harnex-preview");
  });

  it("parses callbacks only for the requested scheme", () => {
    const productionOAuth = new URL("harnex://oauth/callback?state=s1&code=c1");
    const previewOAuth = new URL("harnex-preview://oauth/callback?state=s2&code=c2");
    const previewPayment = new URL(
      "harnex-preview://payment/callback?provider=p&channel=web&status=success",
    );
    const previewWorkspace = new URL("harnex-preview://workspace/open?path=%2Ftmp%2Fws");

    expect(isOAuthCallbackUrl(productionOAuth, "harnex")).toBe(true);
    expect(isOAuthCallbackUrl(productionOAuth, "harnex-preview")).toBe(false);
    expect(isOAuthCallbackUrl(previewOAuth, "harnex-preview")).toBe(true);
    expect(isOAuthCallbackUrl(previewOAuth, "harnex")).toBe(false);
    expect(isPaymentCallbackUrl(previewPayment, "harnex-preview")).toBe(true);
    expect(isWorkspaceOpenUrl(previewWorkspace, "harnex-preview")).toBe(true);
  });

  it("extracts args for the active flavor scheme", () => {
    const previewArg = "harnex-preview://oauth/callback?state=s2&code=c2";
    expect(extractDeepLinkUrlFromArgs([previewArg], "harnex-preview")).toBe(previewArg);
    expect(extractDeepLinkUrlFromArgs([previewArg], "harnex")).toBeNull();
    expect(extractDeepLinkUrlFromArgs(["harnex://oauth/callback?state=s1&code=c1"], "harnex")).toBe(
      "harnex://oauth/callback?state=s1&code=c1",
    );
  });

  it("writes separate Linux desktop entries and MIME handlers for preview", () => {
    const homeDir = mkdtempSync(join(tmpdir(), "harnex-linux-deeplink-"));
    tempDirs.push(homeDir);
    const calls: Array<{ command: string; args: string[] }> = [];

    registerLinuxDeepLinkProtocol({
      executablePath: "/opt/harnex/harnex",
      homeDir,
      productName: "Harnex Preview",
      scheme: "harnex-preview",
      env: {},
      logger: { info: () => {}, warn: () => {} },
      runCommand: (command, args) => {
        calls.push({ command, args });
        return { status: 0, signal: null };
      },
      systemApplicationDirs: [join(homeDir, "system-applications")],
    });

    const entry = readFileSync(
      join(homeDir, ".local", "share", "applications", "harnex-preview.desktop"),
      "utf8",
    );
    expect(entry).toContain("Name=Harnex Preview");
    expect(entry).toContain("Comment=Harnex Preview Desktop App");
    expect(entry).toContain("Icon=harnex-preview");
    expect(entry).toContain("MimeType=x-scheme-handler/harnex-preview;");
    expect(calls).toContainEqual({
      command: "xdg-mime",
      args: ["default", "harnex-preview.desktop", "x-scheme-handler/harnex-preview"],
    });
  });

  it("keeps the production Linux desktop entry on harnex", () => {
    const entry = createLinuxDeepLinkDesktopEntry({
      executablePath: "/opt/harnex/harnex",
      productName: "Harnex",
      scheme: "harnex",
    });
    expect(entry).toContain("Name=Harnex");
    expect(entry).toContain("Comment=Harnex Desktop App");
    expect(entry).toContain("Icon=harnex");
    expect(entry).toContain("MimeType=x-scheme-handler/harnex;");
  });
});
