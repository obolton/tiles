import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { BODY_ID, getBody } from "doc/body";
import {
  at,
  between,
  element,
  heading,
  link,
  list,
  mention,
  outline,
  paragraph,
  text,
} from "doc/test/richText";
import { placeTile } from "doc/test/tiles";
import { buildTextMap } from "doc/tiles/text";
import { getContent, getKnownInlineNodes, getSelectedText } from "@/ai/selection";

function body(...blocks: Y.XmlElement[]): { doc: Y.Doc; fragment: Y.XmlFragment } {
  const doc = new Y.Doc();
  const fragment = getBody(doc);
  fragment.insert(0, blocks);
  return { doc, fragment };
}

function textTile(doc: Y.Doc, id: string, ...blocks: Y.XmlElement[]): Y.XmlFragment {
  const tile = placeTile(doc.getMap<Y.Map<unknown>>("tiles"), id, buildTextMap({}));
  const content = tile.get("content");
  if (!(content instanceof Y.XmlFragment)) {
    throw new Error("Expected a content fragment");
  }
  content.insert(0, blocks);
  return content;
}

describe("getContent", () => {
  test("returns the body of a document for the body id", () => {
    const { doc, fragment } = body(paragraph("Body"));

    expect(getContent(doc, BODY_ID)).toBe(fragment);
  });

  test("returns the content of a text tile", () => {
    const doc = new Y.Doc();
    const content = textTile(doc, "t", paragraph("Tile"));

    expect(getContent(doc, "t")).toBe(content);
  });

  test("returns null for a tile that does not exist", () => {
    expect(getContent(new Y.Doc(), "missing")).toBeNull();
  });
});

describe("getSelectedText", () => {
  test("returns the selected part of a paragraph as inline Markdown", () => {
    const first = text("Read the plan before ");
    const last = text(" please.");
    const { doc } = body(
      heading(1, "Offsite"),
      paragraph(first, text("Friday", { bold: {} }), last),
      paragraph("Another paragraph"),
    );

    expect(getSelectedText(doc, BODY_ID, { from: at(first, 9), to: at(last, 7) })).toEqual({
      markdown: "plan before **Friday** please",
      inline: true,
    });
  });

  test("shows mentions, dates and links as the Markdown that writes them back", () => {
    const first = text("Ask ");
    const last = text(" today.");
    const { doc } = body(
      paragraph(
        first,
        mention("user-1", "Maya Thornbury"),
        " by ",
        element("date", { value: "2026-11-17", time: false }),
        " about the ",
        link("https://example.com/doc", "discovery doc"),
        last,
      ),
    );

    expect(getSelectedText(doc, BODY_ID, { from: at(first, 0), to: at(last, 6) })).toEqual({
      markdown:
        "Ask [@Maya Thornbury](mention:user-1) by [2026-11-17](date:2026-11-17) about the [discovery doc](https://example.com/doc) today",
      inline: true,
    });
  });

  test("returns a selection across blocks as block Markdown", () => {
    const title = text("Offsite");
    const second = text("Second item");
    const { doc } = body(
      element("heading", { level: 2 }, [title]),
      paragraph("Intro"),
      list("unordered_list", "First item", element("list_item", {}, [paragraph(second)])),
      paragraph("After"),
    );

    expect(getSelectedText(doc, BODY_ID, { from: at(title, 3), to: at(second, 6) })).toEqual({
      markdown: "## site\n\nIntro\n\n- First item\n- Second",
      inline: false,
    });
  });

  test("returns a selection of whole blocks, positioned between them", () => {
    const { doc, fragment } = body(paragraph("One"), paragraph("Two"), paragraph("Three"));

    expect(
      getSelectedText(doc, BODY_ID, { from: between(fragment, 1), to: between(fragment, 2) }),
    ).toEqual({ markdown: "Two", inline: false });
  });

  test("reads the selection from a text tile", () => {
    const doc = new Y.Doc();
    const node = text("Pack a warm jacket");
    textTile(doc, "t", paragraph(node));

    expect(getSelectedText(doc, "t", { from: at(node, 7), to: at(node, 11) })).toEqual({
      markdown: "warm",
      inline: true,
    });
  });

  test("returns null for a cursor", () => {
    const node = text("Some text");
    const { doc } = body(paragraph(node));

    expect(getSelectedText(doc, BODY_ID, { from: at(node, 4), to: at(node, 4) })).toBeNull();
  });

  test("returns null when the selection is not in the tile", () => {
    const node = text("Some text");
    body(paragraph(node));
    const other = new Y.Doc();
    getBody(other).insert(0, [paragraph("Unrelated")]);

    expect(getSelectedText(other, BODY_ID, { from: at(node, 0), to: at(node, 4) })).toBeNull();
  });

  test("leaves the document unchanged", () => {
    const node = text("Some text to select");
    const { doc, fragment } = body(paragraph(node), paragraph("More"));
    getSelectedText(doc, BODY_ID, { from: at(node, 5), to: at(node, 9) });

    expect(outline(fragment)).toEqual([
      { paragraph: ["Some text to select"] },
      { paragraph: ["More"] },
    ]);
  });
});

describe("getKnownInlineNodes", () => {
  test("collects the mentions and dropdown types in the body and in text tiles", () => {
    const { doc } = body(
      paragraph("Owner ", mention("user-1", "Maya Thornbury")),
      list(
        "unordered_list",
        element("list_item", {}, [
          paragraph(element("dropdown", { dropdownType: "status", value: "Done" })),
        ]),
      ),
    );
    textTile(doc, "t", paragraph(mention("user-2", "Ira Okafor")));

    const known = getKnownInlineNodes(doc);

    expect([...known.mentions]).toEqual([
      ["user-1", "Maya Thornbury"],
      ["user-2", "Ira Okafor"],
    ]);
    expect([...known.dropdownTypes]).toEqual(["status"]);
  });

  test("collects dates as they are stored, by the value that the model is shown", () => {
    const { doc } = body(
      paragraph(
        element("date", { value: "2026-11-17T08:00:00.000Z", time: false, theme: "pill" }),
        element("date", { value: "2026-11-18T09:30:00.000Z", time: true }),
      ),
    );

    expect([...getKnownInlineNodes(doc).dates]).toEqual([
      ["2026-11-17", { value: "2026-11-17T08:00:00.000Z", time: false, theme: "pill" }],
      ["2026-11-18T09:30:00.000Z", { value: "2026-11-18T09:30:00.000Z", time: true, theme: null }],
    ]);
  });

  test("finds nothing in a document without mentions or dropdowns", () => {
    const { doc } = body(paragraph("Plain"));

    const known = getKnownInlineNodes(doc);

    expect(known.mentions.size).toBe(0);
    expect(known.dates.size).toBe(0);
    expect(known.dropdownTypes.size).toBe(0);
  });
});
