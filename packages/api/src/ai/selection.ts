import * as Y from "yjs";
import { BODY_ID, getBody } from "doc/body";
import { inlineToMarkdown } from "doc/markdown/inline";
import { fragmentToMarkdown } from "doc/markdown/richText";
import { keepRange } from "doc/richText/range";
import { dateValue, toInline } from "doc/richText/serialize";
import type { SelectionRange } from "doc/richText/selection";

export interface SelectedText {
  markdown: string;
  /** Whether the selection lies within a single paragraph, heading or list item. */
  inline: boolean;
}

const CODE_BLOCK = "codeBlock";

/** The rich text of a text tile, or of the document body for {@link BODY_ID}. */
export function getContent(doc: Y.Doc, tileId: string): Y.XmlFragment | null {
  const content =
    tileId === BODY_ID
      ? getBody(doc)
      : doc.getMap<Y.Map<unknown>>("tiles").get(tileId)?.get("content");
  return content instanceof Y.XmlFragment ? content : null;
}

/**
 * The selected text as Markdown, or null for a cursor or a selection that cannot be found. It is
 * cut out of a copy of the document, in which the selection's positions resolve as they do in the
 * original.
 */
export function getSelectedText(
  doc: Y.Doc,
  tileId: string,
  range: SelectionRange,
): SelectedText | null {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  const content = getContent(copy, tileId);
  const kept = content && keepRange(content, range);
  if (!content || !kept) {
    return null;
  }
  const { textblock } = kept;
  const markdown = textblock
    ? inlineMarkdown(textblock)
    : fragmentToMarkdown(content, { tokens: true, tile: () => "" });
  return markdown ? { markdown, inline: textblock !== null } : null;
}

function inlineMarkdown(textblock: Y.XmlElement): string {
  const nodes = toInline(textblock);
  if (textblock.nodeName === CODE_BLOCK) {
    return nodes.map((node) => (node.type === "text" ? node.text : "")).join("");
  }
  return inlineToMarkdown(nodes, { tokens: true }).trim();
}

export interface KnownDate {
  value: string;
  time: boolean;
  theme: string | null;
}

/** The mentions, dates and dropdowns that the document's text already has, which are the ones a model can write. */
export interface KnownInlineNodes {
  /** Display names by user id. */
  mentions: Map<string, string>;
  /** Dates as they are stored, by the value that the model is shown. */
  dates: Map<string, KnownDate>;
  dropdownTypes: Set<string>;
}

export function getKnownInlineNodes(doc: Y.Doc): KnownInlineNodes {
  const known: KnownInlineNodes = {
    mentions: new Map(),
    dates: new Map(),
    dropdownTypes: new Set(),
  };
  const fragments = [getBody(doc)];
  for (const tile of doc.getMap<Y.Map<unknown>>("tiles").values()) {
    const content = tile.get("content");
    if (content instanceof Y.XmlFragment) {
      fragments.push(content);
    }
  }
  for (const fragment of fragments) {
    for (const element of elements(fragment, "mention")) {
      const userId: unknown = element.getAttribute("userId");
      if (typeof userId === "string") {
        known.mentions.set(userId, element.getAttribute("displayName") ?? "");
      }
    }
    for (const element of elements(fragment, "date")) {
      const { value, time, theme }: Record<string, unknown> = element.getAttributes();
      const shown = typeof value === "string" ? dateValue(value, time) : null;
      if (typeof value === "string" && shown !== null && !known.dates.has(shown)) {
        known.dates.set(shown, {
          value,
          time: time !== false,
          theme: typeof theme === "string" ? theme : null,
        });
      }
    }
    for (const element of elements(fragment, "dropdown")) {
      const type: unknown = element.getAttribute("dropdownType");
      if (typeof type === "string") {
        known.dropdownTypes.add(type);
      }
    }
  }
  return known;
}

function elements(fragment: Y.XmlFragment, name: string): Y.XmlElement[] {
  return fragment.querySelectorAll(name).filter((node) => node instanceof Y.XmlElement);
}
