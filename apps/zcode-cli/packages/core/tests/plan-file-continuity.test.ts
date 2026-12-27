import { describe, expect, it } from "vitest";
import {
  createRootTraceContext,
  createSessionId,
  createTurnId,
} from "@zcode/contracts";
import { MemoryFileSystem } from "./memory-test-utils.js";
import {
  formatPlanFileReference,
  readApprovedPlanFileReferenceEntry,
  resolveApprovedPlanFilePath,
  writeApprovedPlanFile,
} from "../src/runtime/helpers/plan-file-continuity.js";
import { resolveProjectStorageRoot } from "../src/memory/project-root.js";

const cliStorageRoot = "/storage/cli";
const workspaceRoot = "/workspace/project";
const projectStorageRoot = resolveProjectStorageRoot({ cliStorageRoot, workspacePath: workspaceRoot });

describe("plan file continuity", () => {
  it("resolves approved plan file under managed project storage with sanitized session id", () => {
    const path = resolveApprovedPlanFilePath({
      cliStorageRoot,
      sessionId: "session:with/slashes",
      workspaceRoot,
    });

    expect(path.replace(/\\/g, "/")).toBe(
      `${projectStorageRoot.replace(/\\/g, "/")}/plans/plan-session-with-slashes.md`,
    );
    expect(path.replace(/\\/g, "/")).not.toContain("/.zcode/");
    expect(path.startsWith(workspaceRoot)).toBe(false);
  });

  it("writes the approved plan byte-for-byte through FileSystemPort using the deterministic path", async () => {
    const fileSystemPort = new MemoryFileSystem({});
    const sessionId = createSessionId("plan-file-write");
    const traceContext = createRootTraceContext({
      sessionId,
      turnId: createTurnId("turn-plan-file-write"),
    });
    const approvedPlan = "\n  1. Read current code\n2. Add compact reminder\n\n";

    const result = await writeApprovedPlanFile({
      cliStorageRoot,
      fileSystemPort,
      plan: approvedPlan,
      sessionId,
      traceContext,
      workspaceRoot,
    });

    expect(result.path.replace(/\\/g, "/")).toBe(
      `${projectStorageRoot.replace(/\\/g, "/")}/plans/plan-sess_plan-file-write.md`,
    );
    expect(fileSystemPort.files[result.path]).toBe(approvedPlan);
  });

  it("formats the plan_file_reference reminder body", () => {
    expect(
      formatPlanFileReference({
        planContent: "1. Keep the approved plan\n2. Verify after compact",
        planFilePath: `${projectStorageRoot}/plans/plan-session.md`,
      }),
    ).toBe(
      [
        `A plan file exists from plan mode at: ${projectStorageRoot}/plans/plan-session.md`,
        "",
        "Plan contents:",
        "",
        "1. Keep the approved plan\n2. Verify after compact",
        "",
        "If this plan is relevant to the current work and not already complete, continue working on it.",
      ].join("\n"),
    );
  });

  it("returns a model-only plan_file_reference entry when the plan file exists", async () => {
    const sessionId = createSessionId("plan-file-reference");
    const fileSystemPort = new MemoryFileSystem({
      [`${projectStorageRoot}/plans/plan-sess_plan-file-reference.md`]:
        "1. Preserve plan marker E2E_PLAN_FILE_CONTINUITY",
    });

    const entry = await readApprovedPlanFileReferenceEntry({
      cliStorageRoot,
      fileSystemPort,
      sessionId,
      workspaceRoot,
    });

    expect(entry).toMatchObject({
      content: expect.stringContaining("A plan file exists from plan mode at:"),
      metadata: { source: "plan_file_reference" },
    });
    expect(entry?.content).toContain("Plan contents:");
    expect(entry?.content).toContain("E2E_PLAN_FILE_CONTINUITY");
    expect(entry?.content).toContain(
      "If this plan is relevant to the current work and not already complete, continue working on it.",
    );
  });

  it("returns undefined when the deterministic plan file does not exist", async () => {
    const entry = await readApprovedPlanFileReferenceEntry({
      cliStorageRoot,
      fileSystemPort: new MemoryFileSystem({}),
      sessionId: createSessionId("no-plan-file"),
      workspaceRoot,
    });

    expect(entry).toBeUndefined();
  });
});
