import { describe, expect, it } from "vitest";
import {
  MAX_VISIBLE_TRANSIENT_TOASTS_PER_STACK,
  upsertToastItem,
  type ToastItem,
} from "@/components/ui/toast.js";

function toastItem(id: number, overrides: Partial<ToastItem> = {}): ToastItem {
  return {
    id,
    message: `toast-${id}`,
    durationMs: 3000,
    position: "top-center",
    ...overrides,
  };
}

function upsertAll(items: readonly ToastItem[], initial: readonly ToastItem[] = []): ToastItem[] {
  return items.reduce<ToastItem[]>((current, item) => upsertToastItem(current, item), [...initial]);
}

describe("upsertToastItem", () => {
  it("caps each transient stack at three entries and evicts the oldest first", () => {
    expect(MAX_VISIBLE_TRANSIENT_TOASTS_PER_STACK).toBe(3);
    const four = upsertAll([1, 2, 3, 4].map((id) => toastItem(id)));
    expect(four.map((item) => item.id)).toEqual([2, 3, 4]);
    const five = upsertToastItem(four, toastItem(5));
    expect(five.map((item) => item.id)).toEqual([3, 4, 5]);
  });

  it("keeps persistent toasts out of the cap and never evicts them", () => {
    const persistentZero = toastItem(10, { durationMs: 0 });
    const persistentNegative = toastItem(11, { durationMs: -1 });
    const persistentInfinite = toastItem(12, { durationMs: Number.POSITIVE_INFINITY });
    const result = upsertAll(
      [1, 2, 3, 4, 5].map((id) => toastItem(id)),
      [persistentZero, persistentNegative, persistentInfinite],
    );
    expect(result.map((item) => item.id)).toEqual([10, 11, 12, 3, 4, 5]);

    const afterPersistentInsert = upsertAll(
      [1, 2, 3].map((id) => toastItem(id)),
      [],
    );
    const withPersistent = upsertToastItem(afterPersistentInsert, toastItem(20, { durationMs: 0 }));
    expect(withPersistent.map((item) => item.id)).toEqual([1, 2, 3, 20]);
    const afterFourth = upsertToastItem(withPersistent, toastItem(4));
    expect(afterFourth.map((item) => item.id)).toEqual([2, 3, 20, 4]);
  });

  it("isolates stacks by position and anchorId", () => {
    const result = upsertAll([
      toastItem(1, { position: "top-center" }),
      toastItem(2, { position: "top-center" }),
      toastItem(3, { position: "top-center" }),
      toastItem(4, { position: "top-center" }),
      toastItem(5, { position: "top-right" }),
      toastItem(6, { position: "top-right" }),
      toastItem(7, { position: "top-right" }),
      toastItem(8, { position: "top-right" }),
      toastItem(9, { position: "top-center", anchorId: "anchor-a" }),
      toastItem(10, { position: "top-center", anchorId: "anchor-a" }),
      toastItem(11, { position: "top-center", anchorId: "anchor-a" }),
      toastItem(12, { position: "top-center", anchorId: "anchor-a" }),
      toastItem(13, { position: "top-center", anchorId: "anchor-b" }),
    ]);
    expect(result.map((item) => item.id)).toEqual([2, 3, 4, 6, 7, 8, 10, 11, 12, 13]);
    const anchoredTopCenter = result
      .filter((item) => item.position === "top-center" && !item.anchorId)
      .map((item) => item.id);
    expect(anchoredTopCenter).toEqual([2, 3, 4]);
  });

  it("replaces a same-dedupeKey toast before applying the stack cap", () => {
    const replaced = upsertAll([
      toastItem(1),
      toastItem(2, { dedupeKey: "sync" }),
      toastItem(3),
      toastItem(4, { dedupeKey: "sync" }),
    ]);
    expect(replaced.map((item) => item.id)).toEqual([1, 3, 4]);
    expect(replaced[2].dedupeKey).toBe("sync");

    const fullStackReplacement = upsertToastItem(
      upsertAll([1, 2, 3].map((id) => toastItem(id))),
      toastItem(4, { dedupeKey: "only" }),
    );
    expect(fullStackReplacement.map((item) => item.id)).toEqual([2, 3, 4]);
  });
});
