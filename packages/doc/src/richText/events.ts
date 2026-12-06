interface BlockEvent {
  /** Places the block inside a quote. */
  quote?: boolean;
}

export interface ParagraphNode extends BlockEvent {
  type: "paragraph";
}

export interface HeadingNode extends BlockEvent {
  type: "heading";
  level: number;
}

export interface ListItemNode extends BlockEvent {
  type: "listitem";
  listType: "ordered" | "unordered" | "check";
  depth: number;
  /** The state of a check list item. */
  checked?: boolean;
}

export interface DividerNode extends BlockEvent {
  type: "divider";
}

export interface CodeNode {
  type: "code";
  language: string;
  lineNumbers: boolean;
}

export interface MentionNode {
  type: "mention";
  userId: string;
  displayName: string;
}

export interface DateNode {
  type: "date";
  /** An ISO date, or an ISO date and time. */
  value: string;
  /** Whether the time is shown, which is otherwise whether the value has one. */
  time?: boolean;
  theme?: string | null;
}

export interface DropdownNode {
  type: "dropdown";
  dropdownType: string;
  value: string;
}

export type RichTextBlock = ParagraphNode | HeadingNode | ListItemNode | DividerNode | CodeNode;

/** An inline node that is written whole, at the current position in its block. */
export type RichTextInline = MentionNode | DateNode | DropdownNode;

export type RichTextNode = RichTextBlock | RichTextInline;

export const MARKS = [
  "bold",
  "italic",
  "strikethrough",
  "underline",
  "highlight",
  "superscript",
  "subscript",
  "code",
] as const;

export type Mark = (typeof MARKS)[number];

/** Turns marks on or off, and opens (an href) or closes (null) a link, for the text that follows. */
export type RichTextFormat = Partial<Record<Mark, boolean>> & { link?: string | null };

export type DestinationMode = "insert" | "replace" | "append" | "prepend" | "selection";

export interface Destination {
  destination: number | null;
  mode?: DestinationMode;
}

export type RichTextContent = string | RichTextFormat | RichTextNode;

export type RichTextStreamEvent = RichTextContent | Destination;

const INLINE_TYPES: ReadonlySet<string> = new Set<RichTextInline["type"]>([
  "mention",
  "date",
  "dropdown",
]);

export function isInlineNode(node: RichTextNode): node is RichTextInline {
  return INLINE_TYPES.has(node.type);
}
