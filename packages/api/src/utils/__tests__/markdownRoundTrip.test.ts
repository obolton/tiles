import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { fragmentToMarkdown } from "doc/markdown/richText";
import { fragmentToRichText } from "doc/richText/serialize";
import { YXmlStreamWriter } from "doc/richText/writer";
import { element, link, mention, text, type XmlChild } from "doc/test/richText";
import { transformMarkdown } from "../markdown";
import type { BlockNode, InlineNode, RichText } from "doc/types/richText";
import type { RichTextContent } from "doc/richText/events";

// What the model is shown of a document must be read back as the same document when it is echoed

const LEFT = { align: "left" };

const paragraph = (...children: (XmlChild | string)[]) =>
  element(
    "paragraph",
    LEFT,
    children.map((child) => (typeof child === "string" ? text(child) : child)),
  );

const item = (checked: boolean, ...blocks: Y.XmlElement[]) =>
  element("list_item", { checked }, blocks);

function content(): Y.XmlFragment {
  const fragment = new Y.Doc().getXmlFragment("content");
  fragment.insert(0, [
    element("heading", { ...LEFT, level: 2 }, [text("Team offsite 🎉")]),
    paragraph(
      "Owned by ",
      mention("user-1", "Maya Thornbury"),
      " on ",
      element("date", { value: "2026-11-17", time: false }),
      ", status ",
      element("dropdown", { dropdownType: "status", value: "In progress" }),
      ". It is ",
      text("really important", { highlight: {} }),
      " to read the ",
      link("https://example.com/a_(b)", "discovery doc"),
      " first.",
    ),
    paragraph(
      text("bold", { bold: {} }),
      " ",
      text("italic", { italic: {} }),
      " ",
      text("struck", { strikethrough: {} }),
      " ",
      text("underlined", { underline: {} }),
      " x",
      text("2", { superscript: {} }),
      " H",
      text("2", { subscript: {} }),
      "O ",
      text("npm run `dev`", { code: {} }),
      " ",
      text("both", { bold: {}, italic: {} }),
    ),
    paragraph(
      "5 * 3 [x] _under_ snake_case <mark> ~~tilde~~ `tick` back\\slash **stars** 1. 2) #1",
    ),
    paragraph("- not a list"),
    paragraph("1. not ordered"),
    paragraph("# not a heading"),
    paragraph("> not a quote"),
    element("ordered_list", { order: 1 }, [
      item(
        false,
        paragraph("First"),
        element("unordered_list", {}, [item(false, paragraph("Nested"))]),
      ),
      item(false, paragraph("Second")),
    ]),
    element("check_list", {}, [
      item(true, paragraph("Book the venue")),
      item(false, paragraph("Send the ", text("invites", { bold: {} }))),
    ]),
    element("quote", {}, [
      paragraph("A quoted paragraph"),
      paragraph("and another"),
      element("unordered_list", {}, [item(false, paragraph("with a list"))]),
    ]),
    element("codeBlock", { language: "ts", lineNumbers: false }, [
      text("const x = a * b;\n\n// **not bold**"),
    ]),
    element("divider"),
    paragraph("The end"),
  ]);
  return fragment;
}

async function write(markdown: string, chunkSize: number): Promise<Y.XmlFragment> {
  const chunks = markdown.match(new RegExp(`[^]{1,${chunkSize}}`, "g")) ?? [];
  const stream = ReadableStream.from(chunks).pipeThrough(transformMarkdown());
  const fragment = new Y.Doc().getXmlFragment("content");
  const writer = new YXmlStreamWriter(fragment, "append");
  for await (const event of stream) {
    if (typeof event === "object" && "destination" in event) {
      throw new Error("Unexpected destination");
    }
    const written: RichTextContent = event;
    writer.apply(written);
  }
  return fragment;
}

/** Adjacent text nodes with the same format are one run, however they were written. */
function mergeText(nodes: InlineNode[]): InlineNode[] {
  const merged: InlineNode[] = [];
  for (const node of nodes) {
    const previous = merged.at(-1);
    if (node.type === "text" && node.text === "") {
      continue;
    }
    if (node.type === "text" && previous?.type === "text" && previous.format === node.format) {
      merged[merged.length - 1] = { ...previous, text: previous.text + node.text };
    } else if (node.type === "link") {
      merged.push({ ...node, children: mergeText(node.children).filter((n) => n.type === "text") });
    } else {
      merged.push(node);
    }
  }
  return merged;
}

function normalize(blocks: BlockNode[]): unknown[] {
  return blocks.map((block) => {
    switch (block.type) {
      case "paragraph":
      case "heading":
        return { ...block, children: mergeText(block.children) };
      case "quote":
        return { ...block, children: normalize(block.children) };
      case "list":
        return {
          ...block,
          children: block.children.map((child) => ({
            ...child,
            children: normalize(child.children),
          })),
        };
      default:
        return block;
    }
  });
}

describe("Markdown round trip", () => {
  const original = content();
  const markdown = fragmentToMarkdown(original, { tokens: true });
  const expected: RichText = fragmentToRichText(original);

  test.each([1, 2, 3, 7, 16, 10_000])(
    "reads back the rich text it was serialized from, in chunks of %i",
    async (chunkSize) => {
      const written = await write(markdown, chunkSize);

      expect(fragmentToMarkdown(written, { tokens: true })).toBe(markdown);
      expect(normalize(fragmentToRichText(written))).toEqual(normalize(expected));
    },
  );
});
