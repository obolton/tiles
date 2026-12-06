import { describe, expect, test } from "vitest";
import { MOCK_TOOL_CONTEXT } from "@/test/fixtures/ai";
import { buildInstructions, replaceRefused, selectionMessage } from "@/ai/prompt";
import { createTools } from "@/ai/tools/tools";
import type { PageType } from "@/types/pages";

const PAGE_TYPES: PageType[] = ["LAYOUT", "DOCUMENT"];

/** The tools that the instructions name, which are always written in quotes. */
function namedTools(instructions: string): string[] {
  const names = Array.from(instructions.matchAll(/"([a-z]+(?:_[a-z]+)+)"/g), ([, name]) => name);
  return [...new Set(names.filter((name) => name !== undefined))];
}

function offeredTools(pageType: PageType): string[] {
  return Object.keys(createTools({ ...MOCK_TOOL_CONTEXT, pageType }, () => "0"));
}

describe("buildInstructions", () => {
  test.each(PAGE_TYPES)("names only the tools that a %s page offers", (pageType) => {
    const named = namedTools(buildInstructions(pageType, null));

    expect(named.length).toBeGreaterThan(0);
    expect(offeredTools(pageType)).toEqual(expect.arrayContaining(named));
  });

  test("tells a layout page to create text with the text tool", () => {
    expect(buildInstructions("LAYOUT", null)).toContain('"create_text"');
  });

  test("tells a document page to write text in the body, without a tool or a section", () => {
    const instructions = buildInstructions("DOCUMENT", null);

    expect(instructions).not.toContain("create_text");
    expect(instructions).toContain("There is no tool for creating text");
    expect(instructions).toContain(">>>+ 0");
    expect(instructions).toContain("never create one in order to write");
  });

  test.each(PAGE_TYPES)(
    "does not have new mentions, dates or dropdowns written on a %s page",
    (pageType) => {
      expect(buildInstructions(pageType, null)).toContain(
        "Do not write new mention, date or dropdown links",
      );
    },
  );

  test("styles a document page only when asked", () => {
    expect(buildInstructions("LAYOUT", null)).toContain("Unless directed, style blocks");
    expect(buildInstructions("DOCUMENT", null)).not.toContain("Unless directed");
  });

  test.each(PAGE_TYPES)(
    "has no selection instructions without a selection on a %s page",
    (pageType) => {
      expect(buildInstructions(pageType, null)).not.toContain(">>>@");
    },
  );

  test.each(PAGE_TYPES)("replaces only the selected text on a %s page", (pageType) => {
    const instructions = buildInstructions(pageType, { ref: 3, replaces: true, inline: true });

    expect(instructions).toContain("# Selection");
    expect(instructions).toContain(">>>@ 3");
    expect(instructions).toContain('">>>= 3" is not available while text is selected');
    expect(instructions).toContain("do not repeat or rewrite anything outside the selection");
  });

  test("asks for inline text when the selection is within one block", () => {
    const inline = buildInstructions("DOCUMENT", { ref: 0, replaces: true, inline: true });
    const blocks = buildInstructions("DOCUMENT", { ref: 0, replaces: true, inline: false });

    expect(inline).toContain("write the replacement as inline text");
    expect(blocks).not.toContain("write the replacement as inline text");
    expect(blocks).toContain("The selection spans several blocks");
  });

  test("inserts at a cursor without a selection to replace", () => {
    const instructions = buildInstructions("DOCUMENT", { ref: 0, replaces: false, inline: false });

    expect(instructions).toContain("# Cursor");
    expect(instructions).toContain(">>>@ 0");
    expect(instructions).not.toContain("# Selection");
  });
});

describe("replaceRefused", () => {
  test("names the marker that was refused and the one to use", () => {
    const message = replaceRefused(2);

    expect(message).toContain('">>>= 2" is not available');
    expect(message).toContain('">>>@ 2"');
  });
});

describe("selectionMessage", () => {
  test("labels the selected text with its block", () => {
    expect(selectionMessage("**really** important", 0)).toBe(
      "The user has selected this text in block 0:\n\n<selection>\n**really** important\n</selection>",
    );
  });

  test("omits the block when the selection has none", () => {
    expect(selectionMessage("Some text", null)).toBe(
      "The user has selected this text:\n\n<selection>\nSome text\n</selection>",
    );
  });
});
