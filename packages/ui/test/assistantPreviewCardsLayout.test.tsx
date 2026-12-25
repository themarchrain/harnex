import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  ASSISTANT_PREVIEW_CARDS_CONTAINER_CLASS_NAME,
  AssistantPreviewCardsGrid,
  getAssistantPreviewCardsGridClassName,
} from "@/AssistantPreviewCards.js";

describe("assistant preview cards responsive grid", () => {
  it("renders one card on a single full row", () => {
    expect(getAssistantPreviewCardsGridClassName(1)).toBe("grid grid-cols-1 gap-3");
    const html = renderToStaticMarkup(
      <AssistantPreviewCardsGrid cardCount={1}>
        <div>card</div>
      </AssistantPreviewCardsGrid>,
    );
    expect(html).toContain(ASSISTANT_PREVIEW_CARDS_CONTAINER_CLASS_NAME);
    expect(html).toContain("@container/preview-cards");
    expect(html).toContain("grid-cols-1");
    expect(html).not.toContain("@min-[600px]/preview-cards:grid-cols-2");
    expect(html).toContain('data-preview-cards-layout="single"');
  });

  it("uses a container-query two-column grid for two or more cards and falls back to one column", () => {
    const gridClassName = getAssistantPreviewCardsGridClassName(2);
    expect(gridClassName).toContain("grid-cols-1");
    expect(gridClassName).toContain("@min-[600px]/preview-cards:grid-cols-2");
    expect(getAssistantPreviewCardsGridClassName(4)).toBe(gridClassName);
    const html = renderToStaticMarkup(
      <AssistantPreviewCardsGrid cardCount={3}>
        <div>first</div>
        <div>second</div>
        <div>third</div>
      </AssistantPreviewCardsGrid>,
    );
    expect(html).toContain('data-preview-cards-layout="grid"');
    expect(html).toContain("@min-[600px]/preview-cards:grid-cols-2");
  });

  it("leaves the changed-files summary panel in a single column", () => {
    const source = readFileSync(
      resolve(process.cwd(), "packages/ui/src/v4/ConversationFileSummaryPanel.tsx"),
      "utf8",
    );
    expect(source).not.toContain("@container/preview-cards");
    expect(source).not.toContain("grid-cols-2");
    expect(source).not.toContain("@min-[600px]");
  });
});
