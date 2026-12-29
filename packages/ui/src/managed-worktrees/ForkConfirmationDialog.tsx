import { useCallback, useEffect, useId, useState } from "react";
import type { ConversationRowTarget } from "@zcode/shared/zcode-protocol-v4";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { readSafeLocalStorage, writeSafeLocalStorage } from "@/lib/browserEnvironment.js";

/** 用户勾选「不再提示」并确认分叉后写入的独立偏好键。 */
export const SKIP_FORK_CONFIRMATION_STORAGE_KEY = "harnex:skip-fork-confirmation";

export type ForkConfirmationKind = "here" | "hereWorktree" | "worktree";

export interface PendingForkRequest {
  kind: ForkConfirmationKind;
  target: ConversationRowTarget;
}

export function shouldSkipForkConfirmation(): boolean {
  return readSafeLocalStorage(SKIP_FORK_CONFIRMATION_STORAGE_KEY) === "true";
}

export function setSkipForkConfirmation(skip: boolean): void {
  writeSafeLocalStorage(SKIP_FORK_CONFIRMATION_STORAGE_KEY, skip ? "true" : "false");
}

/** 统一拦截当前目录、当前 worktree 与新 worktree 全部两条分叉入口，并在确认时按需持久化跳过偏好。 */
export function useForkConfirmation({
  inWorktree,
  sessionId,
  onForkHere,
  onForkToWorktree,
}: {
  inWorktree: boolean;
  sessionId: string | null;
  onForkHere: (target: ConversationRowTarget) => void;
  onForkToWorktree: (target: ConversationRowTarget) => void;
}) {
  const [pendingFork, setPendingFork] = useState<PendingForkRequest | null>(null);

  useEffect(() => {
    setPendingFork(null);
  }, [sessionId]);

  const requestForkHere = useCallback(
    (target: ConversationRowTarget) => {
      if (shouldSkipForkConfirmation()) {
        onForkHere(target);
        return;
      }
      setPendingFork({
        kind: inWorktree ? "hereWorktree" : "here",
        target,
      });
    },
    [inWorktree, onForkHere],
  );

  const requestForkToWorktree = useCallback(
    (target: ConversationRowTarget) => {
      if (shouldSkipForkConfirmation()) {
        onForkToWorktree(target);
        return;
      }
      setPendingFork({
        kind: "worktree",
        target,
      });
    },
    [onForkToWorktree],
  );

  const cancelFork = useCallback(() => {
    setPendingFork(null);
  }, []);

  const confirmFork = useCallback(
    (request: PendingForkRequest, dontAskAgain: boolean) => {
      setPendingFork(null);
      if (dontAskAgain) {
        setSkipForkConfirmation(true);
      }
      if (request.kind === "worktree") {
        onForkToWorktree(request.target);
        return;
      }
      onForkHere(request.target);
    },
    [onForkHere, onForkToWorktree],
  );

  return {
    pendingFork,
    requestForkHere,
    requestForkToWorktree,
    cancelFork,
    confirmFork,
  };
}

function getForkConfirmationMessageIds(kind: ForkConfirmationKind): {
  titleId: string;
  descriptionId: string;
} {
  if (kind === "worktree") {
    return {
      titleId: "chat.message.fork.confirm.worktreeTitle",
      descriptionId: "chat.message.fork.confirm.worktreeDescription",
    };
  }
  if (kind === "hereWorktree") {
    return {
      titleId: "chat.message.fork.confirm.hereWorktreeTitle",
      descriptionId: "chat.message.fork.confirm.hereWorktreeDescription",
    };
  }
  return {
    titleId: "chat.message.fork.confirm.hereTitle",
    descriptionId: "chat.message.fork.confirm.hereDescription",
  };
}

export function ForkConfirmationDialog({
  request,
  onCancel,
  onConfirm,
}: {
  request: PendingForkRequest | null;
  onCancel: () => void;
  onConfirm: (request: PendingForkRequest, dontAskAgain: boolean) => void;
}) {
  const { intl } = useZCodeIntl();
  const checkboxId = useId();
  const [dontAskAgain, setDontAskAgain] = useState(false);

  useEffect(() => {
    if (request) {
      setDontAskAgain(false);
    }
  }, [request]);

  const messageIds = request ? getForkConfirmationMessageIds(request.kind) : null;

  return (
    <AlertDialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open) {
          onCancel();
        }
      }}
    >
      <AlertDialogContent data-testid="fork-confirmation-dialog" className="sm:max-w-md">
        {request && messageIds ? (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>{intl.formatMessage({ id: messageIds.titleId })}</AlertDialogTitle>
              <AlertDialogDescription>
                {intl.formatMessage({ id: messageIds.descriptionId })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter className="flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <label
                htmlFor={checkboxId}
                className="inline-flex cursor-pointer items-center gap-2 self-start text-ui-sm text-foreground-subtle select-none sm:self-center"
              >
                <Checkbox
                  id={checkboxId}
                  data-testid="fork-confirmation-dont-ask"
                  checked={dontAskAgain}
                  onCheckedChange={(checked) => setDontAskAgain(checked === true)}
                />
                <span>{intl.formatMessage({ id: "chat.message.fork.confirm.dontAskAgain" })}</span>
              </label>
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
                <AlertDialogCancel data-testid="fork-confirmation-cancel">
                  {intl.formatMessage({ id: "common.cancel" })}
                </AlertDialogCancel>
                <AlertDialogAction
                  data-testid="fork-confirmation-confirm"
                  onClick={() => onConfirm(request, dontAskAgain)}
                >
                  {intl.formatMessage({ id: "chat.message.fork.confirm.action" })}
                </AlertDialogAction>
              </div>
            </AlertDialogFooter>
          </>
        ) : null}
      </AlertDialogContent>
    </AlertDialog>
  );
}
