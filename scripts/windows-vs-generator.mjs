import { execFileSync } from "node:child_process";
import { join } from "node:path";

const DEFAULT_WINDOWS_VS_GENERATOR = "Visual Studio 17 2022";
const VISUAL_STUDIO_GENERATORS = new Map([
  [18, "Visual Studio 18 2026"],
  [17, "Visual Studio 17 2022"],
  [16, "Visual Studio 16 2019"],
]);
const VSWHERE_QUERIES = [
  [
    "-latest",
    "-products",
    "*",
    "-requires",
    "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
    "-property",
    "installationVersion",
  ],
  ["-latest", "-products", "*", "-property", "installationVersion"],
];

/**
 * @param {number | string | undefined} majorVersion
 * @returns {string | undefined}
 */
export function mapVisualStudioMajorToGenerator(majorVersion) {
  let major = Number.NaN;
  if (typeof majorVersion === "number") {
    major = majorVersion;
  } else if (typeof majorVersion === "string" && /^\d+$/u.test(majorVersion.trim())) {
    major = Number(majorVersion.trim());
  }
  return VISUAL_STUDIO_GENERATORS.get(major);
}

/**
 * @param {{
 *   env?: NodeJS.ProcessEnv;
 *   hostPlatform?: NodeJS.Platform | string;
 *   probeInstallationVersion?: (args: string[], vswherePath: string) => string;
 * }} [options]
 * @returns {string}
 */
export function resolveWindowsVisualStudioGenerator({
  env = process.env,
  hostPlatform = process.platform,
  probeInstallationVersion,
} = {}) {
  const override = env.CMAKE_GENERATOR?.trim();
  if (override) return override;

  const hasCustomProbe = typeof probeInstallationVersion === "function";
  if (hostPlatform !== "win32" && !hasCustomProbe) {
    return DEFAULT_WINDOWS_VS_GENERATOR;
  }

  const vswherePath = join(
    env["ProgramFiles(x86)"] ?? "C:/Program Files (x86)",
    "Microsoft Visual Studio/Installer/vswhere.exe",
  );
  const probe = hasCustomProbe
    ? probeInstallationVersion
    : (args, binaryPath) =>
        execFileSync(binaryPath, args, {
          encoding: "utf8",
          windowsHide: true,
          timeout: 15_000,
          stdio: ["ignore", "pipe", "ignore"],
        });

  try {
    let output = "";
    for (const args of VSWHERE_QUERIES) {
      output = String(probe(args, vswherePath) ?? "").trim();
      if (output) break;
    }
    const major = output.split(/\r?\n/u).find(Boolean)?.trim().split(".")[0];
    return mapVisualStudioMajorToGenerator(major) ?? DEFAULT_WINDOWS_VS_GENERATOR;
  } catch {
    return DEFAULT_WINDOWS_VS_GENERATOR;
  }
}
