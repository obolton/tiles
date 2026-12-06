import * as Y from "yjs";

export type XmlChild = Y.XmlElement | Y.XmlText;

export function element(
  name: string,
  attrs: Record<string, unknown> = {},
  children: XmlChild[] = [],
): Y.XmlElement {
  const node = new Y.XmlElement(name);
  for (const [key, value] of Object.entries(attrs)) {
    (node.setAttribute as (name: string, value: unknown) => void)(key, value);
  }
  if (children.length > 0) {
    node.insert(0, children);
  }
  return node;
}

/** A text node, formatted with the marks that ProseMirror would store as attributes. */
export function text(value: string, attributes?: Record<string, object>): Y.XmlText {
  const node = new Y.XmlText();
  node.insert(0, value, attributes);
  return node;
}

/** A paragraph of inline nodes, where a string is a plain text node. */
export function paragraph(...children: (XmlChild | string)[]): Y.XmlElement {
  return element(
    "paragraph",
    {},
    children.map((child) => (typeof child === "string" ? text(child) : child)),
  );
}

export function heading(level: number, value: string): Y.XmlElement {
  return element("heading", { level }, [text(value)]);
}

export function mention(userId: string, displayName: string): Y.XmlElement {
  return element("mention", { userId, displayName });
}

export function link(href: string, value: string): Y.XmlElement {
  return element("link", { href }, [text(value)]);
}

/** A list of the given node name, with a paragraph of plain text for each item. */
export function list(name: string, ...items: (string | Y.XmlElement)[]): Y.XmlElement {
  return element(
    name,
    {},
    items.map((item) =>
      typeof item === "string" ? element("list_item", {}, [paragraph(item)]) : item,
    ),
  );
}

/** A position in a text node, for building a selection. */
export function at(node: Y.XmlText, index: number): Y.RelativePosition {
  return Y.createRelativePositionFromTypeIndex(node, index);
}

/** A position between the children of an element or fragment. */
export function between(parent: Y.XmlFragment, index: number): Y.RelativePosition {
  return Y.createRelativePositionFromTypeIndex(parent, index);
}

/**
 * A compact, readable form of rich text: a string for a text node without marks, a `[text, marks]`
 * pair for one with, and `{ name: children }` (or `{ name, attrs, children }`) for an element.
 */
export function outline(node: Y.XmlFragment | XmlChild | Y.XmlHook): unknown {
  if (node instanceof Y.XmlText) {
    const delta: { insert?: unknown; attributes?: Record<string, unknown> }[] = node.toDelta();
    const runs = delta.map((op) =>
      op.attributes ? [op.insert, Object.keys(op.attributes).toSorted().join(",")] : op.insert,
    );
    return runs.length === 1 ? runs[0] : runs;
  }
  if (node instanceof Y.XmlElement) {
    const attrs = Object.fromEntries(
      Object.entries(node.getAttributes()).filter(([key]) => key !== "align"),
    );
    const children = node.toArray().map(outline);
    return Object.keys(attrs).length > 0
      ? { name: node.nodeName, attrs, children }
      : { [node.nodeName]: children };
  }
  if (node instanceof Y.XmlFragment) {
    return node.toArray().map(outline);
  }
  throw new Error("Unexpected node");
}
