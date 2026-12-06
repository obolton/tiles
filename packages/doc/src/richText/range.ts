import * as Y from "yjs";
import { TILE_NODE } from "./tiles";
import type { SelectionRange } from "./selection";

type Container = Y.XmlFragment | Y.XmlText;

/** A level of the path to a position: the child at `index`, or the position itself at the last. */
interface Step {
  container: Container;
  index: number;
}

/** Where content is written: in a text node, or between the children of an element. */
export type Cursor = { text: Y.XmlText; index: number } | { parent: Y.XmlFragment; index: number };

export interface Deletion {
  cursor: Cursor;
  /** Whether the range held any content. */
  deleted: boolean;
}

const TEXTBLOCKS: ReadonlySet<string> = new Set(["paragraph", "heading", "codeBlock"]);
const CODE_BLOCK = "codeBlock";
const LIST_ITEM = "list_item";

export function isTextblock(node: unknown): node is Y.XmlElement {
  return node instanceof Y.XmlElement && TEXTBLOCKS.has(node.nodeName);
}

/** The paragraph, heading or code block that holds the node, if any. */
export function textblockOf(node: unknown): Y.XmlElement | null {
  let current = node;
  while (current instanceof Y.AbstractType) {
    if (isTextblock(current)) {
      return current;
    }
    current = current.parent;
  }
  return null;
}

/** Whether a paragraph, heading or code block has no text or inline nodes. */
export function isEmptyTextblock(block: Y.XmlElement): boolean {
  return block.toArray().every((child) => child instanceof Y.XmlText && child.length === 0);
}

/**
 * Deletes the content of a range and returns the position left at its start, where a replacement
 * goes. What remains of the block that ends the range joins the block that starts it, and embedded
 * tiles within the range are kept. Returns null when the start is not inside the fragment.
 */
export function deleteRange(fragment: Y.XmlFragment, range: SelectionRange): Deletion | null {
  const start = resolve(fragment, range.from);
  if (!start) {
    return null;
  }
  const end = resolve(fragment, range.to);
  const deleted = end !== null && removeBetween(start, end);
  if (end && deleted) {
    joinBlocks(fragment, start, end);
  }
  const { container, index } = last(start);
  const cursor: Cursor =
    container instanceof Y.XmlText ? { text: container, index } : { parent: container, index };
  return { cursor, deleted };
}

/**
 * Deletes everything outside a range. Returns the paragraph, heading or code block that holds the
 * whole range, if there is one, or null when the range is empty or not inside the fragment.
 */
export function keepRange(
  fragment: Y.XmlFragment,
  range: SelectionRange,
): { textblock: Y.XmlElement | null } | null {
  const start = resolve(fragment, range.from);
  const end = resolve(fragment, range.to);
  if (!start || !end || !precedes(start, end)) {
    return null;
  }
  const head = textblockOf(last(start).container);
  const textblock = head === textblockOf(last(end).container) ? head : null;
  removeBetween(end, [{ container: fragment, index: fragment.length }]);
  removeBetween([{ container: fragment, index: 0 }], start);
  return { textblock };
}

function last(steps: Step[]): Step {
  const step = steps.at(-1);
  if (!step) {
    throw new Error("A path has at least one step");
  }
  return step;
}

function size(container: Container): number {
  return container.length;
}

function resolve(fragment: Y.XmlFragment, position: Y.RelativePosition): Step[] | null {
  const absolute =
    fragment.doc && Y.createAbsolutePositionFromRelativePosition(position, fragment.doc);
  if (!absolute) {
    return null;
  }
  const { type, index } = absolute;
  if (!(type instanceof Y.XmlText) && !(type instanceof Y.XmlFragment)) {
    return null;
  }
  const steps: Step[] = [{ container: type, index: Math.min(index, size(type)) }];
  let node: Container = type;
  while (node !== fragment) {
    const parent: unknown = node.parent;
    if (!(parent instanceof Y.XmlFragment)) {
      return null;
    }
    steps.unshift({ container: parent, index: parent.toArray().findIndex((c) => c === node) });
    node = parent;
  }
  return steps;
}

/** The deepest level at which both paths are in the same container. */
function sharedLevel(start: Step[], end: Step[]): number {
  let level = 0;
  while (
    level < start.length - 1 &&
    level < end.length - 1 &&
    start[level]?.index === end[level]?.index
  ) {
    level++;
  }
  return level;
}

/** The children of the shared container that lie wholly between the two positions. */
function between(start: Step[], end: Step[]): { level: number; from: number; to: number } | null {
  const level = sharedLevel(start, end);
  const first = start[level];
  const final = end[level];
  if (!first || !final) {
    return null;
  }
  // A position between children starts at its own index, a child that holds the position after it
  const from = level === start.length - 1 ? first.index : first.index + 1;
  return { level, from, to: final.index };
}

function precedes(start: Step[], end: Step[]): boolean {
  const span = between(start, end);
  if (!span) {
    return false;
  }
  const collapsed = start.length === end.length && span.level === start.length - 1;
  return collapsed ? span.from < span.to : span.from <= span.to;
}

/** Deletes the content between two positions, and returns whether there was any to delete. */
function removeBetween(start: Step[], end: Step[]): boolean {
  const span = between(start, end);
  const shared = start[span?.level ?? 0];
  if (!span || !shared || !precedes(start, end)) {
    return false;
  }
  for (let level = end.length - 1; level > span.level; level--) {
    const step = end[level];
    if (step) {
      removeChildren(step.container, 0, step.index);
    }
  }
  removeChildren(shared.container, span.from, span.to);
  for (let level = start.length - 1; level > span.level; level--) {
    const step = start[level];
    if (step) {
      const from = level === start.length - 1 ? step.index : step.index + 1;
      removeChildren(step.container, from, size(step.container));
    }
  }
  return true;
}

function removeChildren(container: Container, from: number, to: number): void {
  if (to <= from) {
    return;
  }
  if (container instanceof Y.XmlText) {
    container.delete(from, to - from);
    return;
  }
  for (let index = to - 1; index >= from; index--) {
    const child = container.get(index);
    if (child instanceof Y.XmlElement && child.nodeName === TILE_NODE) {
      continue;
    }
    if (child instanceof Y.XmlElement && child.querySelector(TILE_NODE)) {
      removeChildren(child, 0, child.length);
    } else {
      container.delete(index, 1);
    }
  }
}

/**
 * Moves what is left of the block that ends a range into the block that starts it. A range that
 * ends at the very start of a block leaves that block alone.
 */
function joinBlocks(fragment: Y.XmlFragment, start: Step[], end: Step[]): void {
  const head = textblockOf(last(start).container);
  const tail = textblockOf(last(end).container);
  if (!tail || tail === head || startsBlock(end, tail)) {
    return;
  }
  if (head && head.nodeName !== CODE_BLOCK && tail.nodeName !== CODE_BLOCK) {
    const rest = tail.toArray().flatMap((child) => {
      const empty = child instanceof Y.XmlText && child.length === 0;
      return child instanceof Y.XmlHook || empty ? [] : [child.clone()];
    });
    head.insert(head.length, rest);
    removeBlock(fragment, tail);
  } else if (isEmptyTextblock(tail)) {
    removeBlock(fragment, tail);
  }
}

function startsBlock(steps: Step[], block: Y.XmlElement): boolean {
  const level = steps.findIndex((step) => step.container === block);
  return level !== -1 && steps.slice(level).every((step) => step.index === 0);
}

/** Removes a block, and each ancestor that is left empty by it. */
function removeBlock(fragment: Y.XmlFragment, block: Y.XmlElement): void {
  let node = block;
  for (;;) {
    const parent: unknown = node.parent;
    if (!(parent instanceof Y.XmlFragment)) {
      return;
    }
    // A list item keeps its leading paragraph for as long as it has other content
    if (parent instanceof Y.XmlElement && parent.nodeName === LIST_ITEM && parent.length > 1) {
      return;
    }
    const current = node;
    parent.delete(
      parent.toArray().findIndex((child) => child === current),
      1,
    );
    if (parent === fragment || !(parent instanceof Y.XmlElement) || parent.length > 0) {
      return;
    }
    node = parent;
  }
}
