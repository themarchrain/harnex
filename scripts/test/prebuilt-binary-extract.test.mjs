import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildWindowsExpandArchiveCommand,
  createWindowsPowerShellEnv,
} from "../prebuilt-binary-extract.mjs";

test("buildWindowsExpandArchiveCommand imports Archive module from $PSHOME and escapes single quotes", () => {
  const command = buildWindowsExpandArchiveCommand(
    "C:\\runner\\it's tools\\ugrep's.zip",
    "C:\\runner\\out's dir\\extract",
  );

  assert.equal(
    command,
    "$ProgressPreference='SilentlyContinue'; $ErrorActionPreference='Stop'; Import-Module -Name (Join-Path $PSHOME 'Modules\\Microsoft.PowerShell.Archive\\Microsoft.PowerShell.Archive.psd1') -Force -ErrorAction Stop; Microsoft.PowerShell.Archive\\Expand-Archive -LiteralPath 'C:\\runner\\it''s tools\\ugrep''s.zip' -DestinationPath 'C:\\runner\\out''s dir\\extract' -Force",
  );
  assert.ok(command.includes("$ErrorActionPreference='Stop'"));
  assert.ok(command.includes("Join-Path $PSHOME 'Modules\\Microsoft.PowerShell.Archive\\Microsoft.PowerShell.Archive.psd1'"));
  assert.ok(command.includes("Microsoft.PowerShell.Archive\\Expand-Archive"));
});

test("createWindowsPowerShellEnv removes PSModulePath regardless of casing without mutating input", () => {
  const input = {
    PATH: "C:\\Windows\\System32",
    PSModulePath: "C:\\pwsh\\Modules",
    psmodulepath: "C:\\lower\\Modules",
    PsModulePath: "C:\\mixed\\Modules",
    TEMP: "C:\\Temp",
  };
  const snapshot = { ...input };

  const sanitized = createWindowsPowerShellEnv(input);

  assert.deepEqual(sanitized, {
    PATH: "C:\\Windows\\System32",
    TEMP: "C:\\Temp",
  });
  assert.deepEqual(input, snapshot);
});
