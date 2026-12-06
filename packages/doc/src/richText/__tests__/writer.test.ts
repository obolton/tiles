import { beforeEach, describe, expect, test } from "vitest";
import * as Y from "yjs";
import { YXmlStreamWriter } from "@/richText/writer";
import {
  at,
  between,
  element,
  heading,
  link,
  list,
  mention,
  outline,
  paragraph as block,
  text,
} from "@/test/richText";
import type { RichTextContent } from "@/richText/events";
import type { SelectionRange } from "@/richText/selection";

function paragraph(text: string): Y.XmlElement {
  const el = new Y.XmlElement("paragraph");
  const content = new Y.XmlText();
  content.insert(0, text);
  el.insert(0, [content]);
  return el;
}

/** A selection within block `index`'s text node, collapsed unless `to` is set. */
function selection(
  fragment: Y.XmlFragment,
  index: number,
  from: number,
  to: number = from,
): SelectionRange {
  const block = fragment.get(index) as Y.XmlElement;
  const text = block.get(0) as Y.XmlText;
  return {
    from: Y.createRelativePositionFromTypeIndex(text, from),
    to: Y.createRelativePositionFromTypeIndex(text, to),
  };
}

/** A readable structural view of the produced Y.Xml. */
function serialize(node: Y.XmlElement | Y.XmlText | Y.XmlHook): unknown {
  if (node instanceof Y.XmlText) {
    return node.toDelta();
  }
  if (!(node instanceof Y.XmlElement)) {
    throw new Error(`unexpected node: ${node.constructor.name}`);
  }
  const attrs = node.getAttributes();
  return {
    name: node.nodeName,
    ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
    children: node.toArray().map(serialize),
  };
}

function blocks(fragment: Y.XmlFragment): unknown[] {
  return fragment.toArray().map(serialize);
}

/** The outline of a check list item with a paragraph of plain text. */
function checkItem(checked: boolean, value: string) {
  return { name: "list_item", attrs: { checked }, children: [{ paragraph: [value] }] };
}

describe("YXmlStreamWriter", () => {
  describe("append", () => {
    let fragment: Y.XmlFragment;
    let writer: YXmlStreamWriter;

    beforeEach(() => {
      fragment = new Y.Doc().getXmlFragment("content");
      writer = new YXmlStreamWriter(fragment, "append");
    });

    test("writes a paragraph with text", () => {
      writer.apply({ type: "paragraph" });
      writer.apply("hello world");

      expect(blocks(fragment)).toEqual([
        {
          name: "paragraph",
          attrs: { align: "left" },
          children: [[{ insert: "hello world" }]],
        },
      ]);
    });

    test("applies bold and italic as formatting attributes", () => {
      writer.apply({ type: "paragraph" });
      writer.apply("a");
      writer.apply({ bold: true });
      writer.apply("b");
      writer.apply({ italic: true });
      writer.apply("c");
      writer.apply({ bold: false });
      writer.apply({ italic: false });
      writer.apply("d");

      const text = (fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText;
      expect(text.toDelta()).toEqual([
        { insert: "a" },
        { insert: "b", attributes: { bold: {} } },
        { insert: "c", attributes: { bold: {}, italic: {} } },
        { insert: "d" },
      ]);
    });

    test("writes a heading with a numeric level attribute", () => {
      writer.apply({ type: "heading", level: 2 });
      writer.apply("Title");

      expect(blocks(fragment)).toEqual([
        {
          name: "heading",
          attrs: { align: "left", level: 2 },
          children: [[{ insert: "Title" }]],
        },
      ]);
    });

    test("writes a code block and ignores active marks inside it", () => {
      writer.apply({ bold: true });
      writer.apply({ type: "code", language: "ts", lineNumbers: false });
      writer.apply("const x = 1;");

      expect(blocks(fragment)).toEqual([
        {
          name: "codeBlock",
          attrs: { language: "ts", lineNumbers: false },
          children: [[{ insert: "const x = 1;" }]],
        },
      ]);
    });

    test("writes a divider between paragraphs", () => {
      writer.apply({ type: "paragraph" });
      writer.apply("before");
      writer.apply({ type: "divider" });
      writer.apply({ type: "paragraph" });
      writer.apply("after");

      expect(blocks(fragment)).toEqual([
        {
          name: "paragraph",
          attrs: { align: "left" },
          children: [[{ insert: "before" }]],
        },
        { name: "divider", children: [] },
        {
          name: "paragraph",
          attrs: { align: "left" },
          children: [[{ insert: "after" }]],
        },
      ]);
    });

    test("nests list items by depth", () => {
      writer.apply({ type: "listitem", listType: "unordered", depth: 0 });
      writer.apply("a");
      writer.apply({ type: "listitem", listType: "unordered", depth: 1 });
      writer.apply("b");
      writer.apply({ type: "listitem", listType: "unordered", depth: 0 });
      writer.apply("c");

      expect(blocks(fragment)).toEqual([
        {
          name: "unordered_list",
          children: [
            {
              name: "list_item",
              attrs: { checked: false },
              children: [
                {
                  name: "paragraph",
                  attrs: { align: "left" },
                  children: [[{ insert: "a" }]],
                },
                {
                  name: "unordered_list",
                  children: [
                    {
                      name: "list_item",
                      attrs: { checked: false },
                      children: [
                        {
                          name: "paragraph",
                          attrs: { align: "left" },
                          children: [[{ insert: "b" }]],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
            {
              name: "list_item",
              attrs: { checked: false },
              children: [
                {
                  name: "paragraph",
                  attrs: { align: "left" },
                  children: [[{ insert: "c" }]],
                },
              ],
            },
          ],
        },
      ]);
    });

    test("exits a list when a paragraph follows", () => {
      writer.apply({ type: "listitem", listType: "ordered", depth: 0 });
      writer.apply("item");
      writer.apply({ type: "paragraph" });
      writer.apply("after");

      expect(blocks(fragment)).toEqual([
        {
          name: "ordered_list",
          attrs: { order: 1 },
          children: [
            {
              name: "list_item",
              attrs: { checked: false },
              children: [
                {
                  name: "paragraph",
                  attrs: { align: "left" },
                  children: [[{ insert: "item" }]],
                },
              ],
            },
          ],
        },
        {
          name: "paragraph",
          attrs: { align: "left" },
          children: [[{ insert: "after" }]],
        },
      ]);
    });
  });

  describe("replace", () => {
    let fragment: Y.XmlFragment;
    let writer: YXmlStreamWriter;

    beforeEach(() => {
      fragment = new Y.Doc().getXmlFragment("content");
      fragment.insert(0, [paragraph("old")]);
      writer = new YXmlStreamWriter(fragment, "replace");
    });

    test("clears existing content first", () => {
      writer.apply({ type: "paragraph" });
      writer.apply("new");

      expect(blocks(fragment)).toEqual([
        {
          name: "paragraph",
          attrs: { align: "left" },
          children: [[{ insert: "new" }]],
        },
      ]);
    });
  });

  describe("prepend", () => {
    let fragment: Y.XmlFragment;
    let writer: YXmlStreamWriter;

    beforeEach(() => {
      fragment = new Y.Doc().getXmlFragment("content");
      fragment.insert(0, [paragraph("old")]);
      writer = new YXmlStreamWriter(fragment, "prepend");
    });

    test("inserts before existing content", () => {
      writer.apply({ type: "paragraph" });
      writer.apply("new");

      expect(blocks(fragment)).toEqual([
        {
          name: "paragraph",
          attrs: { align: "left" },
          children: [[{ insert: "new" }]],
        },
        { name: "paragraph", children: [[{ insert: "old" }]] },
      ]);
    });
  });

  describe("selection", () => {
    let fragment: Y.XmlFragment;

    beforeEach(() => {
      fragment = new Y.Doc().getXmlFragment("content");
    });

    test("continues the text node at a collapsed selection", () => {
      fragment.insert(0, [paragraph("Hello world")]);
      const writer = new YXmlStreamWriter(
        fragment,
        "selection",
        undefined,
        selection(fragment, 0, 5),
      );
      writer.apply(" there");

      expect(blocks(fragment)).toEqual([
        { name: "paragraph", children: [[{ insert: "Hello there world" }]] },
      ]);
    });

    test("inserts new blocks after the selection's block", () => {
      fragment.insert(0, [paragraph("Hello"), paragraph("World")]);
      const writer = new YXmlStreamWriter(
        fragment,
        "selection",
        undefined,
        selection(fragment, 0, 5),
      );
      writer.apply("!");
      writer.apply({ type: "paragraph" });
      writer.apply("New");

      expect(blocks(fragment)).toEqual([
        { name: "paragraph", children: [[{ insert: "Hello!" }]] },
        {
          name: "paragraph",
          attrs: { align: "left" },
          children: [[{ insert: "New" }]],
        },
        { name: "paragraph", children: [[{ insert: "World" }]] },
      ]);
    });

    test("replaces a non-empty selection within the text node", () => {
      fragment.insert(0, [paragraph("Hello world")]);
      const writer = new YXmlStreamWriter(
        fragment,
        "selection",
        undefined,
        selection(fragment, 0, 6, 11),
      );
      writer.apply("there");

      expect(blocks(fragment)).toEqual([
        { name: "paragraph", children: [[{ insert: "Hello there" }]] },
      ]);
    });

    test("inserts a leading block after the selection's block", () => {
      fragment.insert(0, [paragraph("Hello")]);
      const writer = new YXmlStreamWriter(
        fragment,
        "selection",
        undefined,
        selection(fragment, 0, 5),
      );
      writer.apply({ type: "heading", level: 2 });
      writer.apply("Title");

      expect(blocks(fragment)).toEqual([
        { name: "paragraph", children: [[{ insert: "Hello" }]] },
        {
          name: "heading",
          attrs: { align: "left", level: 2 },
          children: [[{ insert: "Title" }]],
        },
      ]);
    });

    test("inserts at the start of a block", () => {
      fragment.insert(0, [paragraph("World")]);
      const writer = new YXmlStreamWriter(
        fragment,
        "selection",
        undefined,
        selection(fragment, 0, 0),
      );
      writer.apply("Hello ");

      expect(blocks(fragment)).toEqual([
        { name: "paragraph", children: [[{ insert: "Hello World" }]] },
      ]);
    });

    test("anchors after the whole list for a selection in a list item", () => {
      const list = new Y.XmlElement("unordered_list");
      const item = new Y.XmlElement("list_item");
      const para = new Y.XmlElement("paragraph");
      const itemText = new Y.XmlText();
      itemText.insert(0, "item");
      para.insert(0, [itemText]);
      item.insert(0, [para]);
      list.insert(0, [item]);
      fragment.insert(0, [list]);

      const at = Y.createRelativePositionFromTypeIndex(itemText, 4);
      const writer = new YXmlStreamWriter(fragment, "selection", undefined, {
        from: at,
        to: at,
      });
      writer.apply("!");
      writer.apply({ type: "paragraph" });
      writer.apply("After");

      expect(blocks(fragment)).toEqual([
        {
          name: "unordered_list",
          children: [
            {
              name: "list_item",
              children: [{ name: "paragraph", children: [[{ insert: "item!" }]] }],
            },
          ],
        },
        {
          name: "paragraph",
          attrs: { align: "left" },
          children: [[{ insert: "After" }]],
        },
      ]);
    });

    test("appends when the selection does not resolve to a text node", () => {
      const at = Y.createRelativePositionFromTypeIndex(fragment, 0);
      const writer = new YXmlStreamWriter(fragment, "selection", undefined, {
        from: at,
        to: at,
      });
      writer.apply("Fresh");

      expect(blocks(fragment)).toEqual([
        {
          name: "paragraph",
          attrs: { align: "left" },
          children: [[{ insert: "Fresh" }]],
        },
      ]);
    });
  });

  describe("formatting", () => {
    let fragment: Y.XmlFragment;
    let writer: YXmlStreamWriter;

    beforeEach(() => {
      fragment = new Y.Doc().getXmlFragment("content");
      writer = new YXmlStreamWriter(fragment, "append");
    });

    function write(...events: RichTextContent[]) {
      for (const event of events) {
        writer.apply(event);
      }
    }

    test.each(["strikethrough", "underline", "highlight", "code"] as const)(
      "applies %s as a formatting attribute",
      (mark) => {
        write("a", { [mark]: true }, "b", { [mark]: false }, "c");

        expect(outline(fragment)).toEqual([{ paragraph: [["a", ["b", mark], "c"]] }]);
      },
    );

    test.each([
      ["superscript", "superscript--bvwcCTfA"],
      ["subscript", "subscript--u+herLyy"],
    ] as const)("applies %s under the key that the editor stores it as", (mark, key) => {
      write("a", { [mark]: true }, "b", { [mark]: false }, "c");

      expect(outline(fragment)).toEqual([{ paragraph: [["a", ["b", key], "c"]] }]);
    });

    test("writes a link around its text and continues the paragraph after it", () => {
      write("See the ", { link: "https://example.com" }, "discovery ", { bold: true }, "doc");
      write({ bold: false }, { link: null }, " first");

      expect(outline(fragment)).toEqual([
        {
          paragraph: [
            "See the ",
            {
              name: "link",
              attrs: { href: "https://example.com" },
              children: [["discovery ", ["doc", "bold"]]],
            },
            " first",
          ],
        },
      ]);
    });

    test("writes a date with the time flag and theme that it is given", () => {
      write({ type: "date", value: "2026-11-17T08:00:00.000Z", time: false, theme: "pill" });

      expect(outline(fragment)).toEqual([
        {
          paragraph: [
            {
              name: "date",
              attrs: { value: "2026-11-17T08:00:00.000Z", time: false, theme: "pill" },
              children: [],
            },
          ],
        },
      ]);
    });

    test("writes mentions, dates and dropdowns as inline nodes", () => {
      write("Owned by ", { type: "mention", userId: "u1", displayName: "Maya" }, " on ");
      write({ type: "date", value: "2026-11-17" }, " at ");
      write({ type: "date", value: "2026-11-17T09:30:00.000Z" }, ": ");
      write({ type: "dropdown", dropdownType: "status", value: "Done" });

      expect(outline(fragment)).toEqual([
        {
          paragraph: [
            "Owned by ",
            { name: "mention", attrs: { userId: "u1", displayName: "Maya" }, children: [] },
            " on ",
            { name: "date", attrs: { value: "2026-11-17", time: false }, children: [] },
            " at ",
            {
              name: "date",
              attrs: { value: "2026-11-17T09:30:00.000Z", time: true },
              children: [],
            },
            ": ",
            { name: "dropdown", attrs: { dropdownType: "status", value: "Done" }, children: [] },
          ],
        },
      ]);
    });

    test("writes an inline node inside a link as its text", () => {
      write({ link: "https://example.com" }, "Ask ");
      write({ type: "mention", userId: "u1", displayName: "Maya" }, { link: null });

      expect(outline(fragment)).toEqual([
        {
          paragraph: [
            { name: "link", attrs: { href: "https://example.com" }, children: ["Ask @Maya"] },
          ],
        },
      ]);
    });

    test("keeps a code block to plain text", () => {
      write({ type: "code", language: "", lineNumbers: false }, "see ");
      write({ link: "https://example.com" }, "this", { link: null });
      write({ type: "mention", userId: "u1", displayName: "Maya" });

      expect(outline(fragment)).toEqual([
        {
          name: "codeBlock",
          attrs: { language: "", lineNumbers: false },
          children: ["see this@Maya"],
        },
      ]);
    });

    test("writes check list items with their state", () => {
      write({ type: "listitem", listType: "check", depth: 0, checked: true }, "Done");
      write({ type: "listitem", listType: "check", depth: 0, checked: false }, "To do");

      expect(outline(fragment)).toEqual([
        {
          check_list: [
            { name: "list_item", attrs: { checked: true }, children: [{ paragraph: ["Done"] }] },
            { name: "list_item", attrs: { checked: false }, children: [{ paragraph: ["To do"] }] },
          ],
        },
      ]);
    });

    test("starts a new list for an item of another kind", () => {
      write({ type: "listitem", listType: "check", depth: 0, checked: false }, "Task");
      write({ type: "listitem", listType: "unordered", depth: 0 }, "Bullet");

      expect(outline(fragment)).toEqual([
        {
          check_list: [
            { name: "list_item", attrs: { checked: false }, children: [{ paragraph: ["Task"] }] },
          ],
        },
        {
          unordered_list: [
            { name: "list_item", attrs: { checked: false }, children: [{ paragraph: ["Bullet"] }] },
          ],
        },
      ]);
    });

    test("groups consecutive quoted blocks in one quote", () => {
      write({ type: "paragraph", quote: true }, "First");
      write({ type: "listitem", listType: "unordered", depth: 0, quote: true }, "Item");
      write({ type: "paragraph" }, "After");

      expect(outline(fragment)).toEqual([
        {
          quote: [
            { paragraph: ["First"] },
            {
              unordered_list: [
                {
                  name: "list_item",
                  attrs: { checked: false },
                  children: [{ paragraph: ["Item"] }],
                },
              ],
            },
          ],
        },
        { paragraph: ["After"] },
      ]);
    });
  });

  describe("appending to a list", () => {
    let fragment: Y.XmlFragment;

    beforeEach(() => {
      fragment = new Y.Doc().getXmlFragment("content");
      fragment.insert(0, [block("Tips"), list("check_list", "One")]);
    });

    test("continues the list that ends the content with items of the same kind", () => {
      const writer = new YXmlStreamWriter(fragment, "append");
      writer.apply({ type: "listitem", listType: "check", depth: 0, checked: false });
      writer.apply("Two");
      writer.apply({ type: "paragraph" });
      writer.apply("After");

      expect(outline(fragment)).toEqual([
        { paragraph: ["Tips"] },
        {
          check_list: [
            { list_item: [{ paragraph: ["One"] }] },
            { name: "list_item", attrs: { checked: false }, children: [{ paragraph: ["Two"] }] },
          ],
        },
        { paragraph: ["After"] },
      ]);
    });

    test("starts a new list for items of another kind", () => {
      const writer = new YXmlStreamWriter(fragment, "append");
      writer.apply({ type: "listitem", listType: "unordered", depth: 0 });
      writer.apply("Two");

      expect(outline(fragment)).toEqual([
        { paragraph: ["Tips"] },
        { check_list: [{ list_item: [{ paragraph: ["One"] }] }] },
        {
          unordered_list: [
            { name: "list_item", attrs: { checked: false }, children: [{ paragraph: ["Two"] }] },
          ],
        },
      ]);
    });
  });

  describe("replacing a selection", () => {
    let fragment: Y.XmlFragment;

    beforeEach(() => {
      fragment = new Y.Doc().getXmlFragment("content");
    });

    function replace(range: SelectionRange, ...events: RichTextContent[]) {
      const writer = new YXmlStreamWriter(fragment, "selection", undefined, range);
      for (const event of events) {
        writer.apply(event);
      }
    }

    test("replaces a selection that spans inline nodes and leaves the other blocks alone", () => {
      const first = text("Owned by ");
      const last = text(" before the session.");
      fragment.insert(0, [
        heading(1, "Offsite"),
        block(first, mention("u1", "Maya"), " see the ", link("https://example.com", "doc"), last),
        block("Next paragraph"),
      ]);

      replace(
        { from: at(first, 0), to: at(last, last.length) },
        { type: "mention", userId: "u1", displayName: "Maya" },
        " leads. Read the ",
        { link: "https://example.com" },
        "doc",
        { link: null },
        "!",
      );

      expect(outline(fragment)).toEqual([
        { name: "heading", attrs: { level: 1 }, children: ["Offsite"] },
        {
          paragraph: [
            [],
            { name: "mention", attrs: { userId: "u1", displayName: "Maya" }, children: [] },
            " leads. Read the ",
            { name: "link", attrs: { href: "https://example.com" }, children: ["doc"] },
            "!",
            [],
          ],
        },
        { paragraph: ["Next paragraph"] },
      ]);
    });

    test("keeps the text around a selection inside one block", () => {
      const content = text("Hello brave world");
      fragment.insert(0, [block(content)]);

      replace({ from: at(content, 6), to: at(content, 11) }, "new");

      expect(outline(fragment)).toEqual([{ paragraph: ["Hello new world"] }]);
    });

    test("replaces a selection across blocks and writes further blocks after the first", () => {
      const first = text("One");
      const last = text("Three");
      fragment.insert(0, [block(first), block("Two"), block(last), block("Four")]);

      replace({ from: at(first, 0), to: at(last, last.length) }, "A", { type: "paragraph" }, "B");

      expect(outline(fragment)).toEqual([
        { paragraph: ["A"] },
        { paragraph: ["B"] },
        { paragraph: ["Four"] },
      ]);
    });

    test("splits the text at a cursor around an inline node", () => {
      const content = text("Hello world", { bold: {} });
      fragment.insert(0, [block(content)]);

      replace({ from: at(content, 5), to: at(content, 5) }, " ", {
        type: "mention",
        userId: "u1",
        displayName: "Maya",
      });

      expect(outline(fragment)).toEqual([
        {
          paragraph: [
            [["Hello", "bold"], " "],
            { name: "mention", attrs: { userId: "u1", displayName: "Maya" }, children: [] },
            [" world", "bold"],
          ],
        },
      ]);
    });

    test("keeps the color, size and font of the text it replaces", () => {
      const styled = { color: { color: "ff0000" }, size: { size: 2 }, bold: {} };
      const content = text("Big red text", styled);
      fragment.insert(0, [block(content)]);

      replace({ from: at(content, 0), to: at(content, content.length) }, "Smaller");

      expect(outline(fragment)).toEqual([{ paragraph: [["Smaller", "color,size"]] }]);
    });

    test("keeps a heading whose text is replaced, with the level of a new heading", () => {
      const content = text("Old title");
      fragment.insert(0, [element("heading", { level: 1, theme: "accent" }, [content])]);

      replace(
        { from: at(content, 0), to: at(content, content.length) },
        { type: "heading", level: 2 },
        "New title",
      );

      expect(outline(fragment)).toEqual([
        { name: "heading", attrs: { level: 2, theme: "accent" }, children: ["New title"] },
      ]);
    });

    test("replaces a block whose text is all selected with a block of another kind", () => {
      const content = text("Shopping");
      fragment.insert(0, [block(content), block("After")]);

      replace(
        { from: at(content, 0), to: at(content, content.length) },
        { type: "listitem", listType: "unordered", depth: 0 },
        "Milk",
        { type: "listitem", listType: "unordered", depth: 0 },
        "Eggs",
      );

      expect(outline(fragment)).toEqual([
        {
          unordered_list: [
            { name: "list_item", attrs: { checked: false }, children: [{ paragraph: ["Milk"] }] },
            { name: "list_item", attrs: { checked: false }, children: [{ paragraph: ["Eggs"] }] },
          ],
        },
        { paragraph: ["After"] },
      ]);
    });

    test("continues in a block that is only partly selected, whatever block comes first", () => {
      const content = text("Hello world");
      fragment.insert(0, [block(content)]);

      replace(
        { from: at(content, 6), to: at(content, 11) },
        { type: "heading", level: 2 },
        "there",
      );

      expect(outline(fragment)).toEqual([{ paragraph: ["Hello there"] }]);
    });

    test("rewrites list items in place and adds further items after them", () => {
      const second = text("Two");
      const third = text("Three");
      const items = [text("One"), second, third, text("Four")].map((content) =>
        element("list_item", { checked: false }, [block(content)]),
      );
      fragment.insert(0, [list("check_list", ...items)]);

      replace(
        { from: at(second, 0), to: at(third, third.length) },
        { type: "listitem", listType: "check", depth: 0, checked: true },
        "B",
        { type: "listitem", listType: "check", depth: 0, checked: false },
        "C",
        { type: "listitem", listType: "check", depth: 0, checked: false },
        "D",
      );

      expect(outline(fragment)).toEqual([
        {
          check_list: [
            checkItem(false, "One"),
            checkItem(true, "B"),
            checkItem(false, "C"),
            checkItem(false, "D"),
            checkItem(false, "Four"),
          ],
        },
      ]);
    });

    test("writes blocks in place of a selection of whole blocks", () => {
      fragment.insert(0, [block("One"), block("Two"), block("Three")]);

      replace({ from: between(fragment, 0), to: between(fragment, 2) }, "New");

      expect(outline(fragment)).toEqual([{ paragraph: ["New"] }, { paragraph: ["Three"] }]);
    });
  });
});
