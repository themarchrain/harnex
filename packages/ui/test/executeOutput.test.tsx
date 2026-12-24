import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ExecuteOutput } from "@/ToolCallBlocks/renderers/ExecuteOutput.js";

describe("ExecuteOutput terminal clear sequence fallback", () => {
  it("strips trailing ESC clear sequences from historical output", () => {
    const html = renderToStaticMarkup(
      <ExecuteOutput text={"line 1\nline 2\n\x1b[H\x1b[2J\x1b[3J"} running={false} />,
    );
    expect(html).toContain("line 1\nline 2\n");
    expect(html).not.toContain("\x1b");
    expect(html).not.toContain("[H[2J[3J");
  });

  it("strips historical residue that lost ESC", () => {
    const html = renderToStaticMarkup(<ExecuteOutput text={"done\n[H[2J[3J"} running={false} />);
    expect(html).toContain("done\n");
    expect(html).not.toContain("[H[2J[3J");
  });

  it("keeps multiline normal output, ANSI colors, and empty output", () => {
    const colored = "\x1b[31mred\x1b[0m\nsecond line\n";
    const html = renderToStaticMarkup(<ExecuteOutput text={colored} running={false} />);
    expect(html).toContain(colored);
    expect(html).toContain("bash-result-output");
    const empty = renderToStaticMarkup(<ExecuteOutput text="" running={false} />);
    expect(empty).toContain("bash-result-output");
  });
});
