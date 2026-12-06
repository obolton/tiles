import { beforeEach, describe, expect, test } from "vitest";
import * as Y from "yjs";
import { deleteRange, keepRange } from "@/richText/range";
import { createTileElement } from "@/richText/tiles";
import {
  at,
  between,
  element,
  link,
  list,
  mention,
  outline,
  paragraph,
  text,
} from "@/test/richText";

describe("deleteRange", () => {
  let fragment: Y.XmlFragment;

  beforeEach(() => {
    fragment = new Y.Doc().getXmlFragment("content");
  });

  test("deletes text within a text node and returns where it started", () => {
    const content = text("Hello world");
    fragment.insert(0, [paragraph(content)]);

    const deletion = deleteRange(fragment, { from: at(content, 6), to: at(content, 11) });

    expect(deletion).toEqual({ cursor: { text: content, index: 6 }, deleted: true });
    expect(outline(fragment)).toEqual([{ paragraph: ["Hello "] }]);
  });

  test("deletes nothing at a cursor", () => {
    const content = text("Hello");
    fragment.insert(0, [paragraph(content)]);

    const deletion = deleteRange(fragment, { from: at(content, 2), to: at(content, 2) });

    expect(deletion).toEqual({ cursor: { text: content, index: 2 }, deleted: false });
    expect(outline(fragment)).toEqual([{ paragraph: ["Hello"] }]);
  });

  test("deletes the inline nodes between two text nodes of a paragraph", () => {
    const first = text("Owned by ");
    const last = text(" before the session.");
    fragment.insert(0, [
      paragraph(
        first,
        mention("u1", "Maya"),
        " and see ",
        link("https://example.com", "doc"),
        last,
      ),
      paragraph("Untouched"),
    ]);

    deleteRange(fragment, { from: at(first, 0), to: at(last, last.length) });

    expect(outline(fragment)).toEqual([{ paragraph: [[], []] }, { paragraph: ["Untouched"] }]);
  });

  test("keeps the text outside a selection that starts and ends inside inline nodes", () => {
    const first = text("Owned by ");
    const last = text(" before the session.");
    fragment.insert(0, [paragraph(first, mention("u1", "Maya"), last)]);

    deleteRange(fragment, { from: at(first, 6), to: at(last, 7) });

    expect(outline(fragment)).toEqual([{ paragraph: ["Owned ", " the session."] }]);
  });

  test("deletes whole blocks between the ends of a selection", () => {
    const first = text("First");
    const last = text("Last");
    fragment.insert(0, [
      paragraph(first),
      paragraph("Middle"),
      paragraph(last),
      paragraph("After"),
    ]);

    deleteRange(fragment, { from: at(first, 0), to: at(last, last.length) });

    expect(outline(fragment)).toEqual([{ paragraph: [[]] }, { paragraph: ["After"] }]);
  });

  test("joins what is left of the last block onto the first", () => {
    const first = text("Hello world");
    const last = text("Goodbye moon", { bold: {} });
    fragment.insert(0, [paragraph(first), paragraph(last)]);

    deleteRange(fragment, { from: at(first, 5), to: at(last, 7) });

    expect(outline(fragment)).toEqual([{ paragraph: ["Hello", [" moon", "bold"]] }]);
  });

  test("leaves a block alone when the selection ends at its start", () => {
    const first = text("First");
    const next = text("Next");
    fragment.insert(0, [paragraph(first), paragraph(next)]);

    deleteRange(fragment, { from: at(first, 0), to: at(next, 0) });

    expect(outline(fragment)).toEqual([{ paragraph: [[]] }, { paragraph: ["Next"] }]);
  });

  test("removes the list items and the list that a selection empties", () => {
    const first = text("Intro");
    const last = text("Two");
    const item = element("list_item", {}, [paragraph(last)]);
    fragment.insert(0, [paragraph(first), list("unordered_list", "One", item)]);

    deleteRange(fragment, { from: at(first, 5), to: at(last, last.length) });

    expect(outline(fragment)).toEqual([{ paragraph: ["Intro"] }]);
  });

  test("keeps the rest of a list when a selection ends inside it", () => {
    const first = text("One");
    const last = text("Two");
    const items = [first, last, text("Three")].map((content) =>
      element("list_item", {}, [paragraph(content)]),
    );
    fragment.insert(0, [list("check_list", ...items)]);

    deleteRange(fragment, { from: at(first, 0), to: at(last, last.length) });

    expect(outline(fragment)).toEqual([
      {
        check_list: [
          { list_item: [{ paragraph: [[]] }] },
          { list_item: [{ paragraph: ["Three"] }] },
        ],
      },
    ]);
  });

  test("keeps the tiles embedded within a selection", () => {
    const first = text("Before");
    const last = text("After");
    fragment.insert(0, [paragraph(first), createTileElement("tile-1"), paragraph(last)]);

    deleteRange(fragment, { from: at(first, 0), to: at(last, last.length) });

    expect(outline(fragment)).toEqual([
      { paragraph: [[]] },
      { name: "tile", attrs: { id: "tile-1" }, children: [] },
    ]);
  });

  test("does not join a code block with other text", () => {
    const first = text("Intro");
    const code = text("const x = 1;");
    fragment.insert(0, [paragraph(first), element("codeBlock", {}, [code])]);

    deleteRange(fragment, { from: at(first, 2), to: at(code, 6) });

    expect(outline(fragment)).toEqual([{ paragraph: ["In"] }, { codeBlock: ["x = 1;"] }]);
  });

  test("deletes everything for a selection of the whole fragment", () => {
    fragment.insert(0, [paragraph("One"), paragraph("Two")]);

    const deletion = deleteRange(fragment, {
      from: between(fragment, 0),
      to: between(fragment, 2),
    });

    expect(deletion).toEqual({ cursor: { parent: fragment, index: 0 }, deleted: true });
    expect(outline(fragment)).toEqual([]);
  });

  test("returns a position between inline nodes", () => {
    const block = paragraph(mention("u1", "Maya"), " said hi");
    fragment.insert(0, [block]);

    const deletion = deleteRange(fragment, { from: between(block, 0), to: between(block, 1) });

    expect(deletion).toEqual({ cursor: { parent: block, index: 0 }, deleted: true });
    expect(outline(fragment)).toEqual([{ paragraph: [" said hi"] }]);
  });

  test("deletes nothing when the selection is reversed", () => {
    const content = text("Hello");
    fragment.insert(0, [paragraph(content)]);

    const deletion = deleteRange(fragment, { from: at(content, 4), to: at(content, 1) });

    expect(deletion?.deleted).toBe(false);
    expect(outline(fragment)).toEqual([{ paragraph: ["Hello"] }]);
  });

  test("returns null for a position outside the fragment", () => {
    const other = new Y.Doc().getXmlFragment("content");
    const content = text("Elsewhere");
    other.insert(0, [paragraph(content)]);
    fragment.insert(0, [paragraph("Here")]);

    expect(deleteRange(fragment, { from: at(content, 0), to: at(content, 3) })).toBeNull();
    expect(outline(fragment)).toEqual([{ paragraph: ["Here"] }]);
  });
});

describe("keepRange", () => {
  let fragment: Y.XmlFragment;

  beforeEach(() => {
    fragment = new Y.Doc().getXmlFragment("content");
  });

  test("keeps part of a block and names the block that holds it", () => {
    const content = text("Hello brave world");
    const block = paragraph(content);
    fragment.insert(0, [paragraph("Before"), block, paragraph("After")]);

    const kept = keepRange(fragment, { from: at(content, 6), to: at(content, 11) });

    expect(kept).toEqual({ textblock: block });
    expect(outline(fragment)).toEqual([{ paragraph: ["brave"] }]);
  });

  test("keeps the inline nodes of a selection that spans them", () => {
    const first = text("Owned by ");
    const last = text(" today");
    const block = paragraph(first, mention("u1", "Maya"), last);
    fragment.insert(0, [block]);

    const kept = keepRange(fragment, { from: at(first, 6), to: at(last, 3) });

    expect(kept).toEqual({ textblock: block });
    expect(outline(fragment)).toEqual([
      {
        paragraph: [
          "by ",
          { name: "mention", attrs: { userId: "u1", displayName: "Maya" }, children: [] },
          " to",
        ],
      },
    ]);
  });

  test("keeps the blocks of a selection that spans several", () => {
    const first = text("One");
    const last = text("Three");
    fragment.insert(0, [
      paragraph("Zero"),
      paragraph(first),
      paragraph("Two"),
      paragraph(last),
      paragraph("Four"),
    ]);

    const kept = keepRange(fragment, { from: at(first, 1), to: at(last, 2) });

    expect(kept).toEqual({ textblock: null });
    expect(outline(fragment)).toEqual([
      { paragraph: ["ne"] },
      { paragraph: ["Two"] },
      { paragraph: ["Th"] },
    ]);
  });

  test("returns null for a cursor and changes nothing", () => {
    const content = text("Hello");
    fragment.insert(0, [paragraph(content)]);

    expect(keepRange(fragment, { from: at(content, 2), to: at(content, 2) })).toBeNull();
    expect(outline(fragment)).toEqual([{ paragraph: ["Hello"] }]);
  });
});
