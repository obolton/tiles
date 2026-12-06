import * as Y from "yjs";
import { AI_ORIGIN } from "../origins";
import { deleteRange, isEmptyTextblock, isTextblock, textblockOf } from "./range";
import { isInlineNode, MARKS } from "./events";
import type { SelectionRange } from "./selection";
import type {
  DestinationMode,
  ListItemNode,
  Mark,
  RichTextBlock,
  RichTextContent,
  RichTextFormat,
  RichTextInline,
} from "./events";

type Child = Y.XmlElement | Y.XmlText;

interface ListLevel {
  list: Y.XmlElement;
  item: Y.XmlElement;
}

interface DeltaOp {
  insert?: unknown;
  attributes?: Record<string, unknown>;
}

const LIST_NAMES: Record<ListItemNode["listType"], string> = {
  ordered: "ordered_list",
  unordered: "unordered_list",
  check: "check_list",
};

const LIST_ITEM = "list_item";
const CODE_BLOCK = "codeBlock";
const LINK = "link";

/** y-prosemirror suffixes the key of an overlapping mark with a hash of its attrs. */
const MARK_HASH = /--[a-zA-Z0-9+/=]{8}$/;

/** The keys of the marks that the editor's schema lets overlap, as y-prosemirror hashes them. */
const MARK_KEYS: Partial<Record<Mark, string>> = {
  superscript: "superscript--bvwcCTfA",
  subscript: "subscript--u+herLyy",
};

function isElement(node: unknown, name: string): node is Y.XmlElement {
  return node instanceof Y.XmlElement && node.nodeName === name;
}

/** Attributes hold the values of ProseMirror node attrs, which are not only strings. */
function setAttribute(element: Y.XmlElement, name: string, value: unknown): void {
  (element.setAttribute as (name: string, value: unknown) => void)(name, value);
}

function isChild(node: unknown): node is Child {
  return node instanceof Y.XmlElement || node instanceof Y.XmlText;
}

/**
 * Streams rich text events into a `Y.XmlFragment`.
 */
export class YXmlStreamWriter {
  private readonly fragment: Y.XmlFragment;
  private readonly doc: Y.Doc;
  private readonly origin: unknown;
  private readonly before: boolean;

  private block: Y.XmlElement | null = null;
  private text: Y.XmlText | null = null;
  private textRel: Y.RelativePosition | null = null;
  /** Where the next inline node goes in the block when there is no text node: after a child, or first. */
  private inline: { after: Child | null } | null = null;
  private link: Y.XmlElement | null = null;
  private blockRel: Y.RelativePosition | null = null;
  private afterBlock: Y.XmlElement | null = null;
  private quote: Y.XmlElement | null = null;
  private readonly marks = new Set<Mark>();
  /** Text styles with no event of their own, kept from the text that a selection replaces. */
  private inherited: Record<string, unknown> = {};
  private lists: ListLevel[] = [];
  private listsQuoted = false;
  private depthOffset = 0;
  /** The block at a replaced selection, until the replacement's first event says what becomes of it. */
  private replacing: Y.XmlElement | null = null;

  constructor(
    fragment: Y.XmlFragment,
    mode: DestinationMode,
    origin: unknown = AI_ORIGIN,
    range?: SelectionRange,
  ) {
    if (!fragment.doc) {
      throw new Error("YXmlStreamWriter requires an integrated Y.XmlFragment");
    }
    this.fragment = fragment;
    this.doc = fragment.doc;
    this.origin = origin;
    // "insert" (the create-text default) and "selection" both append forwards.
    this.before = mode === "prepend";
    if (mode === "replace") {
      this.transact(() => this.fragment.delete(0, this.fragment.length));
    } else if (mode === "selection" && range) {
      this.transact(() => this.positionAtSelection(range));
    }
  }

  apply(event: RichTextContent): void {
    if (typeof event === "string") {
      this.transact(() => this.insertText(event));
    } else if (!("type" in event)) {
      this.transact(() => this.setFormat(event));
    } else if (isInlineNode(event)) {
      this.transact(() => this.insertInline(event));
    } else {
      this.transact(() => this.insertBlock(event));
    }
  }

  private transact(fn: () => void): void {
    this.doc.transact(fn, this.origin);
  }

  private setFormat(format: RichTextFormat): void {
    for (const mark of MARKS) {
      const value = format[mark];
      if (value === true) {
        this.marks.add(mark);
      } else if (value === false) {
        this.marks.delete(mark);
      }
    }
    if (typeof format.link === "string") {
      this.openLink(format.link);
    } else if (format.link === null && this.link) {
      this.link = null;
      this.text = null;
      this.textRel = null;
    }
  }

  private insertText(str: string): void {
    this.replacing = null;
    const block = this.block ?? this.placeBlock(this.paragraph());
    const text = this.text ?? this.createText(block);
    const at = this.resolve(this.textRel, text.length);
    text.insert(at, str, block.nodeName === CODE_BLOCK ? undefined : this.attributes());
    this.textRel = Y.createRelativePositionFromTypeIndex(text, at + str.length);
  }

  private createText(block: Y.XmlElement): Y.XmlText {
    const text = new Y.XmlText();
    if (this.link) {
      this.link.insert(this.link.length, [text]);
    } else {
      this.insertInlineChild(block, text);
    }
    this.text = text;
    this.textRel = Y.createRelativePositionFromTypeIndex(text, 0);
    return text;
  }

  private attributes(): Record<string, unknown> {
    const marks = MARKS.map((mark) => [MARK_KEYS[mark] ?? mark, this.marks.has(mark) ? {} : null]);
    return { ...this.inherited, ...Object.fromEntries(marks) };
  }

  private insertInlineChild(block: Y.XmlElement, child: Child): void {
    if (this.inline) {
      block.insertAfter(this.inline.after, [child]);
    } else {
      block.insert(block.length, [child]);
    }
    this.inline = { after: child };
  }

  /** Ends the text node at the writing position, so that an inline node can follow it. */
  private splitText(): void {
    const text = this.text;
    if (!text) {
      return;
    }
    const at = this.resolve(this.textRel, text.length);
    const parent: unknown = text.parent;
    if (at < text.length && parent instanceof Y.XmlFragment) {
      const tail = new Y.XmlText();
      const ops = tailDelta(text, at);
      parent.insertAfter(text, [tail]);
      tail.applyDelta(ops);
      text.delete(at, text.length - at);
    }
    this.inline = { after: text };
    this.text = null;
    this.textRel = null;
  }

  /** A link holds text only, so nothing else is written inside one. */
  private get insideLink(): boolean {
    return this.link !== null || isElement(this.text?.parent, LINK);
  }

  private openLink(href: string): void {
    const block = this.block ?? this.placeBlock(this.paragraph());
    if (this.insideLink || block.nodeName === CODE_BLOCK) {
      return;
    }
    this.replacing = null;
    this.splitText();
    const link = this.element(LINK, { href });
    this.insertInlineChild(block, link);
    this.link = link;
  }

  private insertInline(node: RichTextInline): void {
    const block = this.block ?? this.placeBlock(this.paragraph());
    if (this.insideLink || block.nodeName === CODE_BLOCK) {
      this.insertText(node.type === "mention" ? `@${node.displayName}` : node.value);
      return;
    }
    this.replacing = null;
    this.splitText();
    this.insertInlineChild(block, this.inlineElement(node));
  }

  private inlineElement(node: RichTextInline): Y.XmlElement {
    switch (node.type) {
      case "mention":
        return this.element("mention", { userId: node.userId, displayName: node.displayName });
      case "date":
        return this.element("date", {
          value: node.value,
          time: node.time ?? node.value.length > 10,
          ...(node.theme && { theme: node.theme }),
        });
      case "dropdown":
        return this.element("dropdown", { dropdownType: node.dropdownType, value: node.value });
    }
  }

  private insertBlock(node: RichTextBlock): void {
    if (this.continueSelection(node)) {
      return;
    }
    const quote = node.type !== "code" && node.quote === true;
    switch (node.type) {
      case "paragraph":
        this.placeBlock(this.paragraph(), { quote });
        break;
      case "heading":
        this.placeBlock(this.element("heading", { align: "left", level: node.level }), { quote });
        break;
      case "code":
        this.placeBlock(
          this.element(CODE_BLOCK, {
            language: node.language,
            lineNumbers: node.lineNumbers,
          }),
        );
        break;
      case "divider":
        this.placeBlock(this.element("divider"), { atom: true, quote });
        break;
      case "listitem":
        this.insertListItem(node);
        break;
    }
  }

  /**
   * Decides what the first block of a replacement does to the block its selection was in. The
   * replacement continues in that block unless all of its text was selected and the new block is
   * of another kind, which then takes its place.
   */
  private continueSelection(node: RichTextBlock): boolean {
    const block = this.replacing;
    this.replacing = null;
    if (!block) {
      return false;
    }
    const parent: unknown = block.parent;
    if (!isEmptyTextblock(block) || node.type === "paragraph") {
      return true;
    }
    if (isElement(parent, LIST_ITEM)) {
      if (node.type === "listitem") {
        this.continueList(parent, node);
      }
      return true;
    }
    if (parent !== this.fragment) {
      return true;
    }
    if (node.type === "heading" && block.nodeName === "heading") {
      setAttribute(block, "level", node.level);
      return true;
    }
    this.insertBlock(node);
    this.fragment.delete(this.indexOf(this.fragment, block), 1);
    return true;
  }

  /** Makes the lists around an item current, so that the items that follow are its siblings. */
  private continueList(item: Y.XmlElement, node: ListItemNode): void {
    const lists: ListLevel[] = [];
    let current: unknown = item;
    while (isElement(current, LIST_ITEM) && current.parent instanceof Y.XmlElement) {
      lists.unshift({ list: current.parent, item: current });
      current = current.parent.parent;
    }
    this.lists = lists;
    this.listsQuoted = isElement(lists[0]?.list.parent, "quote");
    this.depthOffset = lists.length - 1 - node.depth;
    if (node.listType === "check" && isElement(item.parent, LIST_NAMES.check)) {
      setAttribute(item, "checked", node.checked === true);
    }
  }

  private placeBlock(
    el: Y.XmlElement,
    { atom = false, quote = false }: { atom?: boolean; quote?: boolean } = {},
  ): Y.XmlElement {
    this.insertTopLevel(el, atom, quote);
    this.lists = [];
    this.depthOffset = 0;
    this.setLeaf(el);
    return el;
  }

  private insertTopLevel(el: Y.XmlElement, atom = false, quote = false): void {
    if (!quote) {
      this.quote = null;
      this.insertAtRoot(el, atom);
      return;
    }
    if (!this.quote) {
      this.quote = this.element("quote");
      this.insertAtRoot(this.quote);
    }
    this.quote.insert(this.quote.length, [el]);
  }

  private insertAtRoot(el: Y.XmlElement, atom = false): void {
    if (this.afterBlock) {
      this.fragment.insertAfter(this.afterBlock, [el]);
      this.afterBlock = el;
      return;
    }
    const at = this.resolve(this.blockRel, this.before ? 0 : this.fragment.length);
    this.fragment.insert(at, [el]);
    const after = !this.before || atom;
    this.blockRel = Y.createRelativePositionFromTypeIndex(this.fragment, after ? at + 1 : at);
  }

  private insertListItem(node: ListItemNode): void {
    const name = LIST_NAMES[node.listType];
    const quote = node.quote === true;
    const { item, paragraph } = this.listItem(node.checked === true);

    if (quote !== this.listsQuoted) {
      this.lists = [];
      this.depthOffset = 0;
    }
    const depth = Math.min(Math.max(0, node.depth + this.depthOffset), this.lists.length);
    const level = this.lists[depth];

    if (level && level.list.nodeName === name) {
      // A sibling of the item at this depth
      level.list.insertAfter(level.item, [item]);
      level.item = item;
      this.lists.length = depth + 1;
    } else {
      this.lists.length = depth;
      const parent = this.lists.at(-1)?.item;
      const adjacent = parent || quote ? null : this.precedingList(name);
      if (adjacent) {
        adjacent.insert(adjacent.length, [item]);
        this.lists.push({ list: adjacent, item });
      } else {
        const list =
          node.listType === "ordered" ? this.element(name, { order: 1 }) : this.element(name);
        list.insert(0, [item]);
        if (parent) {
          parent.insert(parent.length, [list]);
        } else {
          this.insertTopLevel(list, false, quote);
        }
        this.lists.push({ list, item });
      }
    }

    this.listsQuoted = quote;
    this.setLeaf(paragraph);
  }

  /** The list that ends the fragment when nothing has been written yet, which new items continue. */
  private precedingList(name: string): Y.XmlElement | null {
    if (this.before || this.afterBlock || this.blockRel || this.fragment.length === 0) {
      return null;
    }
    const last = this.fragment.get(this.fragment.length - 1);
    if (!isElement(last, name) || last.length === 0) {
      return null;
    }
    this.blockRel = Y.createRelativePositionFromTypeIndex(this.fragment, this.fragment.length);
    return last;
  }

  private setLeaf(block: Y.XmlElement): void {
    this.block = block;
    this.text = null;
    this.textRel = null;
    this.inline = null;
    this.link = null;
  }

  private resolve(rel: Y.RelativePosition | null, fallback: number): number {
    const abs = rel ? Y.createAbsolutePositionFromRelativePosition(rel, this.doc) : null;
    return abs ? abs.index : fallback;
  }

  private indexOf(parent: Y.XmlFragment, child: Child): number {
    return parent.toArray().findIndex((node) => node === child);
  }

  /** Deletes the selection and continues from where it started. */
  private positionAtSelection(range: SelectionRange): void {
    const from = Y.createAbsolutePositionFromRelativePosition(range.from, this.doc);
    const styles = from?.type instanceof Y.XmlText ? stylesAt(from.type, from.index) : {};

    const deletion = deleteRange(this.fragment, range);
    if (!deletion) {
      return;
    }
    const { cursor, deleted } = deletion;

    let container: unknown;
    if ("text" in cursor) {
      container = cursor.text.parent;
      this.text = cursor.text;
      this.textRel = Y.createRelativePositionFromTypeIndex(cursor.text, cursor.index);
      this.block = textblockOf(container) ?? (container instanceof Y.XmlElement ? container : null);
    } else if (isTextblock(cursor.parent)) {
      const previous = cursor.index > 0 ? cursor.parent.get(cursor.index - 1) : null;
      container = cursor.parent;
      this.block = cursor.parent;
      this.inline = { after: isChild(previous) ? previous : null };
    } else if (cursor.parent === this.fragment) {
      this.blockRel = Y.createRelativePositionFromTypeIndex(this.fragment, cursor.index);
      return;
    } else {
      container = cursor.parent;
    }

    let top = this.block ?? container;
    while (top instanceof Y.XmlElement && top.parent !== this.fragment) {
      top = top.parent;
    }
    this.afterBlock = top instanceof Y.XmlElement ? top : null;
    if (deleted && this.block) {
      this.replacing = this.block;
      this.inherited = styles;
    }
  }

  private element(name: string, attrs?: Record<string, unknown>): Y.XmlElement {
    const el = new Y.XmlElement(name);
    for (const [key, value] of Object.entries(attrs ?? {})) {
      setAttribute(el, key, value);
    }
    return el;
  }

  private paragraph(): Y.XmlElement {
    return this.element("paragraph", { align: "left" });
  }

  private listItem(checked: boolean): { item: Y.XmlElement; paragraph: Y.XmlElement } {
    const item = this.element(LIST_ITEM, { checked });
    const paragraph = this.paragraph();
    item.insert(0, [paragraph]);
    return { item, paragraph };
  }
}

/** The text of a node from an index on, with its formatting. */
function tailDelta(text: Y.XmlText, at: number): DeltaOp[] {
  const delta: DeltaOp[] = text.toDelta();
  const ops: DeltaOp[] = [];
  let offset = 0;
  for (const op of delta) {
    const length = typeof op.insert === "string" ? op.insert.length : 1;
    if (offset + length > at) {
      ops.push(
        typeof op.insert === "string"
          ? { ...op, insert: op.insert.slice(Math.max(0, at - offset)) }
          : op,
      );
    }
    offset += length;
  }
  return ops;
}

/** The formatting of the character at an index that no event can turn on, such as its color. */
function stylesAt(text: Y.XmlText, index: number): Record<string, unknown> {
  const delta: DeltaOp[] = text.toDelta();
  const marks: ReadonlySet<string> = new Set(MARKS);
  let offset = 0;
  for (const op of delta) {
    offset += typeof op.insert === "string" ? op.insert.length : 1;
    if (offset > index) {
      return Object.fromEntries(
        Object.entries(op.attributes ?? {}).filter(
          ([key]) => !marks.has(key.replace(MARK_HASH, "")),
        ),
      );
    }
  }
  return {};
}
