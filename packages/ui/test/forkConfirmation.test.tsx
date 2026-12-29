// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationRowTarget } from "@zcode/shared/zcode-protocol-v4";
import {
  TID_V4_FORK,
  TID_V4_FORK_HERE,
  TID_V4_FORK_TO_WORKTREE,
  testId,
} from "@zcode/shared/test-ids";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import {
  ForkConfirmationDialog,
  ForkDestinationMenu,
  SKIP_FORK_CONFIRMATION_STORAGE_KEY,
  shouldSkipForkConfirmation,
  useForkConfirmation,
} from "@/managed-worktrees/index.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROW_TARGET: ConversationRowTarget = { rowId: 42, entityId: "msg-42" };

function ForkHarness({
  sessionId = "session-1",
  inWorktree = false,
  isGitRepo = true,
  onForkHere,
  onForkToWorktree,
}: {
  sessionId?: string | null;
  inWorktree?: boolean;
  isGitRepo?: boolean;
  onForkHere: (target: ConversationRowTarget) => void;
  onForkToWorktree: (target: ConversationRowTarget) => void;
}) {
  const { pendingFork, requestForkHere, requestForkToWorktree, cancelFork, confirmFork } =
    useForkConfirmation({
      inWorktree,
      sessionId,
      onForkHere,
      onForkToWorktree,
    });

  return (
    <div>
      {isGitRepo ? (
        <ForkDestinationMenu
          rowId={ROW_TARGET.rowId}
          label="分叉"
          worktreeAvailable
          inWorktree={inWorktree}
          onForkHere={() => requestForkHere(ROW_TARGET)}
          onForkToWorktree={() => requestForkToWorktree(ROW_TARGET)}
        />
      ) : (
        <button
          type="button"
          data-testid={testId(TID_V4_FORK, String(ROW_TARGET.rowId))}
          onClick={() => requestForkHere(ROW_TARGET)}
        >
          分叉
        </button>
      )}
      <ForkConfirmationDialog request={pendingFork} onCancel={cancelFork} onConfirm={confirmFork} />
    </div>
  );
}

let mounted: { container: HTMLDivElement; root: Root } | null = null;

async function renderHarness(props: React.ComponentProps<typeof ForkHarness>) {
  if (!mounted) {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mounted = { container, root };
  }
  await act(async () => {
    mounted!.root.render(
      <TooltipProvider>
        <ZCodeIntlProvider initialLocale="zh-CN">
          <ForkHarness {...props} />
        </ZCodeIntlProvider>
      </TooltipProvider>,
    );
    await Promise.resolve();
  });
}

async function openForkMenu() {
  const trigger = document.querySelector(
    `[data-testid="${testId(TID_V4_FORK, String(ROW_TARGET.rowId))}"]`,
  ) as HTMLElement;
  expect(trigger).not.toBeNull();
  await act(async () => {
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    trigger.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
    trigger.click();
    await Promise.resolve();
  });
}

async function clickElement(selector: string) {
  const element = document.querySelector(selector) as HTMLElement | null;
  expect(element, `missing element: ${selector}`).not.toBeNull();
  await act(async () => {
    element!.click();
    await Promise.resolve();
  });
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(async () => {
  if (mounted) {
    await act(async () => {
      mounted!.root.unmount();
    });
    mounted.container.remove();
    mounted = null;
  }
  document.body.innerHTML = "";
  window.localStorage.clear();
});

describe("ForkConfirmationDialog and useForkConfirmation", () => {
  it("opens confirmation for direct non-git fork button, cancels cleanly without saving preference", async () => {
    const onForkHere = vi.fn();
    const onForkToWorktree = vi.fn();
    await renderHarness({ isGitRepo: false, onForkHere, onForkToWorktree });

    await clickElement(`[data-testid="${testId(TID_V4_FORK, String(ROW_TARGET.rowId))}"]`);
    const dialog = document.querySelector('[data-testid="fork-confirmation-dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("确认在当前目录分叉会话？");
    expect(dialog?.textContent).toContain("原会话记录不受影响");

    // 勾选后再取消：既不执行分叉，也不写入「不再提示」。
    await clickElement('[data-testid="fork-confirmation-dont-ask"]');
    await clickElement('[data-testid="fork-confirmation-cancel"]');
    expect(document.querySelector('[data-testid="fork-confirmation-dialog"]')).toBeNull();
    expect(onForkHere).not.toHaveBeenCalled();
    expect(onForkToWorktree).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(SKIP_FORK_CONFIRMATION_STORAGE_KEY)).toBeNull();
  });

  it("confirms direct fork without persisting skip preference when checkbox is unchecked", async () => {
    const onForkHere = vi.fn();
    const onForkToWorktree = vi.fn();
    await renderHarness({ isGitRepo: false, onForkHere, onForkToWorktree });

    await clickElement(`[data-testid="${testId(TID_V4_FORK, String(ROW_TARGET.rowId))}"]`);
    await clickElement('[data-testid="fork-confirmation-confirm"]');
    expect(onForkHere).toHaveBeenCalledTimes(1);
    expect(onForkHere).toHaveBeenCalledWith(ROW_TARGET);
    expect(window.localStorage.getItem(SKIP_FORK_CONFIRMATION_STORAGE_KEY)).toBeNull();

    // 再次点击仍然弹窗确认。
    await clickElement(`[data-testid="${testId(TID_V4_FORK, String(ROW_TARGET.rowId))}"]`);
    expect(document.querySelector('[data-testid="fork-confirmation-dialog"]')).not.toBeNull();
  });

  it("shows distinct copy for both Git dropdown items and skips confirmation after checking dont-ask-again", async () => {
    const onForkHere = vi.fn();
    const onForkToWorktree = vi.fn();
    await renderHarness({ isGitRepo: true, inWorktree: false, onForkHere, onForkToWorktree });

    await openForkMenu();
    await clickElement(`[data-testid="${testId(TID_V4_FORK_HERE, String(ROW_TARGET.rowId))}"]`);
    let dialog = document.querySelector('[data-testid="fork-confirmation-dialog"]');
    expect(dialog?.textContent).toContain("确认在当前目录分叉会话？");
    await clickElement('[data-testid="fork-confirmation-cancel"]');
    expect(onForkHere).not.toHaveBeenCalled();

    await openForkMenu();
    await clickElement(
      `[data-testid="${testId(TID_V4_FORK_TO_WORKTREE, String(ROW_TARGET.rowId))}"]`,
    );
    dialog = document.querySelector('[data-testid="fork-confirmation-dialog"]');
    expect(dialog?.textContent).toContain("确认在新 Worktree 中分叉会话？");
    expect(dialog?.textContent).toContain("携带未提交改动");

    await clickElement('[data-testid="fork-confirmation-dont-ask"]');
    await clickElement('[data-testid="fork-confirmation-confirm"]');
    expect(onForkToWorktree).toHaveBeenCalledTimes(1);
    expect(onForkToWorktree).toHaveBeenCalledWith(ROW_TARGET);
    expect(window.localStorage.getItem(SKIP_FORK_CONFIRMATION_STORAGE_KEY)).toBe("true");
    expect(shouldSkipForkConfirmation()).toBe(true);

    // 跳过偏好生效后，两条入口均直接分叉且不再弹窗。
    await openForkMenu();
    await clickElement(`[data-testid="${testId(TID_V4_FORK_HERE, String(ROW_TARGET.rowId))}"]`);
    expect(document.querySelector('[data-testid="fork-confirmation-dialog"]')).toBeNull();
    expect(onForkHere).toHaveBeenCalledTimes(1);

    await openForkMenu();
    await clickElement(
      `[data-testid="${testId(TID_V4_FORK_TO_WORKTREE, String(ROW_TARGET.rowId))}"]`,
    );
    expect(document.querySelector('[data-testid="fork-confirmation-dialog"]')).toBeNull();
    expect(onForkToWorktree).toHaveBeenCalledTimes(2);
  });

  it("shows worktree-specific wording when parent task runs in a worktree and clears pending state on session switch", async () => {
    const onForkHere = vi.fn();
    const onForkToWorktree = vi.fn();
    await renderHarness({
      sessionId: "session-1",
      isGitRepo: false,
      inWorktree: true,
      onForkHere,
      onForkToWorktree,
    });

    await clickElement(`[data-testid="${testId(TID_V4_FORK, String(ROW_TARGET.rowId))}"]`);
    const dialog = document.querySelector('[data-testid="fork-confirmation-dialog"]');
    expect(dialog?.textContent).toContain("确认在当前 worktree 中分叉会话？");

    await renderHarness({
      sessionId: "session-2",
      isGitRepo: false,
      inWorktree: true,
      onForkHere,
      onForkToWorktree,
    });
    expect(document.querySelector('[data-testid="fork-confirmation-dialog"]')).toBeNull();
    expect(onForkHere).not.toHaveBeenCalled();
  });

  it("falls back safely when localStorage throws", async () => {
    const getSpy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage blocked");
    });
    const setSpy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage quota exceeded");
    });
    const onForkHere = vi.fn();
    const onForkToWorktree = vi.fn();
    await renderHarness({ isGitRepo: false, onForkHere, onForkToWorktree });

    await clickElement(`[data-testid="${testId(TID_V4_FORK, String(ROW_TARGET.rowId))}"]`);
    expect(document.querySelector('[data-testid="fork-confirmation-dialog"]')).not.toBeNull();
    await clickElement('[data-testid="fork-confirmation-dont-ask"]');
    await clickElement('[data-testid="fork-confirmation-confirm"]');
    expect(onForkHere).toHaveBeenCalledTimes(1);

    getSpy.mockRestore();
    setSpy.mockRestore();
  });
});
