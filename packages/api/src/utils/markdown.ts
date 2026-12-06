import type { Transformer } from "node:stream/web";
import { TOKEN_SCHEMES } from "doc/markdown/inline";
import { MARKS } from "doc/richText/events";
import type {
  RichTextBlock,
  RichTextNode,
  RichTextFormat,
  RichTextInline,
  DestinationMode,
  Mark,
  RichTextStreamEvent,
} from "doc/richText/events";

const BOLD_START_MATCH = /^(\*\*|__)(?=\S)/;
const BOLD_END_MATCH = /^(\*\*|__)/;
const ITALIC_START_MATCH = /^(\*|_)(?=[^\s*_])/;
const ITALIC_END_MATCH = /^(\*|_)/;
const STRIKETHROUGH_START_MATCH = /^~~(?=[^\s~])/;
const STRIKETHROUGH_END_MATCH = /^~~/;
const TAG_MATCH = /^<(\/?)(mark|u|sup|sub)>/;
const CODE_SPAN_MATCH = /^(`+)(?!`)([^\n]+?)(?<!`)\1(?!`)/;
/** The text of a link and its destination, which is in angle brackets or has balanced parentheses. */
const LINK_MATCH =
  /^\[((?:\\.|[^\]\\\n])+)\]\((<[^<>\n]*>|(?:\\.|[^\s()\\]|\((?:\\.|[^\s()\\])*\))*)(?:[ \t]+"[^"\n]*")?\)/;
/** A link that the rest of its line could still complete. */
const LINK_START_MATCH = /^\[(?:\\.|[^\]\\\n])*(?:\\|\](?:\([^\n]*)?)?$/;
/** Destinations that are safe to open; any other link is written as its text alone. */
const LINK_HREF_MATCH = /^(?:https?:\/\/|mailto:|tel:)/i;
const ESCAPE_MATCH = /^\\[!-/:-@[-`{-~]/;
const ESCAPES_MATCH = /\\([!-/:-@[-`{-~])/g;
const HARD_LINE_BREAK_MATCH = /^[ \t]{2,}\n/;
const LINE_BREAK_MATCH = /^(\s*\n)+/;
const HEADING_MATCH = /^(#{1,6})\s+(?=\S)/;
const CHECK_LIST_ITEM_MATCH = /^( *)(?:-|\*|\+)[ \t]+\[( |x|X)\](?:[ \t]+(?=\S)|[ \t]*(?=\n|$))/;
const UNORDERED_LIST_ITEM_MATCH = /^( *)(-|\*|\+)\s+(?=\S)/;
const ORDERED_LIST_ITEM_MATCH = /^( *)[0-9]+\.\s+(?=\S)/;
const QUOTE_MATCH = /^> ?/;
const BLOCK_START_MATCH = /^>>>(=|\+|\^|@)?\s+(\d+)\s*\n/;
const BLOCK_END_MATCH = /^<<<\s*\n/;
const BLOCK_END_EOF_MATCH = /^<<<\s*$/;
const CODE_BLOCK_START_MATCH = /^(`{3,}|~{3,})(\w*)\s*\n/;
const DIVIDER_MATCH = /^(-{3,}|\*{3,}|_{3,})\s*\n/;
/** The start of a line that more input could turn into a quote, a fence or a check list item. */
const LINE_START_MATCH = /^(?:>{1,2}|(?:`{3,}|~{3,})[^\n]*| *[-*+][ \t]+\[[ xX]?\]?[ \t]*)$/;
const DELIMITER_MATCH = /(\*|_|-( *)|[0-9]\.?|#( *)|>|<|`|~|\+|\\|\[)/;
const ALL_NEW_LINES_MATCH = /\n/g;
const WORD_MATCH = /[\p{L}\p{N}]/u;
const ISO_DATE_MATCH =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

const TAG_MARKS: Record<string, Mark> = {
  mark: "highlight",
  u: "underline",
  sup: "superscript",
  sub: "subscript",
};

export type { RichTextNode, RichTextFormat };

enum LineBreak {
  HARD,
  SOFT,
}

function unescape(text: string): string {
  return text.replace(ESCAPES_MATCH, "$1");
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function isWord(char: string | undefined): boolean {
  return char !== undefined && WORD_MATCH.test(char);
}

/** The inline node that a link stands for, when its destination is a token rather than a URL. */
function toInlineNode(text: string, href: string): RichTextInline | null {
  if (href.startsWith(TOKEN_SCHEMES.mention)) {
    const userId = decode(href.slice(TOKEN_SCHEMES.mention.length));
    return userId ? { type: "mention", userId, displayName: text.replace(/^@/, "") } : null;
  }
  if (href.startsWith(TOKEN_SCHEMES.date)) {
    const value = decode(href.slice(TOKEN_SCHEMES.date.length));
    return ISO_DATE_MATCH.test(value) ? { type: "date", value } : null;
  }
  if (href.startsWith(TOKEN_SCHEMES.dropdown)) {
    const dropdownType = decode(href.slice(TOKEN_SCHEMES.dropdown.length));
    return dropdownType ? { type: "dropdown", dropdownType, value: text } : null;
  }
  return null;
}

export class MarkdownTransformer implements Transformer<string, RichTextStreamEvent> {
  private buffer = "";
  private pos = 0;
  private format: RichTextFormat = {};
  private node: RichTextBlock | null = null;
  private lineBreak: LineBreak | null = null;
  private destination: number | null = null;
  private codeFence: { char: string; length: number } | null = null;
  private started = false;
  /** Whether nothing on the current line has been read yet, which is where block syntax applies. */
  private lineStart = true;
  /** Whether the current line, and the open block, are in a quote. */
  private quoted = false;
  private nodeQuoted = false;
  /** Where the text of the open link ends in the buffer, and the length of what closes it. */
  private linkEnd: number | null = null;
  private linkClose = 0;
  /** The character before the buffer. */
  private previous = "";

  start() {}

  private consume(length: number) {
    if (length > 0) {
      this.previous = this.buffer[length - 1] ?? "";
      if (this.linkEnd !== null) {
        this.linkEnd -= length;
      }
    }
    this.buffer = this.buffer.slice(length);
    this.pos = 0;
  }

  private openParagraph(controller: TransformStreamDefaultController<RichTextStreamEvent>) {
    if (this.node) {
      return;
    }
    this.node = this.quoted ? { type: "paragraph", quote: true } : { type: "paragraph" };
    this.nodeQuoted = this.quoted;
    if (this.started || this.quoted) {
      controller.enqueue(this.node);
    }
    this.started = true;
  }

  private emit(controller: TransformStreamDefaultController<RichTextStreamEvent>, text: string) {
    this.openParagraph(controller);
    if (this.lineBreak !== null) {
      controller.enqueue((this.lineBreak === LineBreak.HARD ? "\n" : " ") + text);
      this.lineBreak = null;
    } else {
      controller.enqueue(text);
    }
    this.lineStart = false;
  }

  private advance(
    controller: TransformStreamDefaultController<RichTextStreamEvent>,
    skip: number = 0,
  ) {
    const isCode = this.node?.type === "code";

    if (this.pos === 0 && (!isCode || this.lineBreak === null)) {
      this.consume(skip);
      return;
    }

    const text = this.buffer.slice(0, this.pos);

    // Skip whitespace-only text outside of code blocks, unless it precedes
    // an inline delimiter within an active node (e.g. "hello *world*").
    if (!text.trim() && !isCode) {
      if (!skip) {
        return;
      }
      if (!this.node) {
        this.consume(this.pos + skip);
        return;
      }
    }

    const length = this.pos + skip;
    this.emit(controller, text);
    this.consume(length);
  }

  /** Writes the text read so far, which ends where something other than text begins. */
  private flushText(controller: TransformStreamDefaultController<RichTextStreamEvent>) {
    if (this.pos === 0) {
      return;
    }
    const text = this.buffer.slice(0, this.pos);
    const length = this.pos;
    // Whitespace alone does not start a paragraph
    if (text.trim() || this.node) {
      this.emit(controller, text);
    }
    this.consume(length);
  }

  /** Ends the formatting that is still open, which does not carry over into another block. */
  private resetFormat(controller: TransformStreamDefaultController<RichTextStreamEvent>) {
    const closed: RichTextFormat = {};
    for (const mark of MARKS) {
      if (this.format[mark]) {
        closed[mark] = false;
      }
    }
    if (typeof this.format.link === "string") {
      closed.link = null;
    }
    if (Object.keys(closed).length > 0) {
      controller.enqueue(closed);
    }
    this.format = {};
    this.linkEnd = null;
  }

  private set(
    controller: TransformStreamDefaultController<RichTextStreamEvent>,
    state: {
      node?: RichTextBlock | null;
      format?: RichTextFormat;
      lineBreak?: LineBreak | null;
      destination?: number | null;
      mode?: DestinationMode;
    },
    skip: number,
  ) {
    this.advance(controller, skip);

    if (state.destination !== undefined) {
      this.destination = state.destination;
      this.format = {};
      this.node = null;
      this.lineBreak = null;
      this.started = false;
      this.linkEnd = null;
      this.nodeQuoted = false;
      this.endLine();
      controller.enqueue({ destination: this.destination, mode: state.mode });
    }

    if (state.node !== undefined) {
      this.resetFormat(controller);
      this.node =
        state.node && this.quoted && state.node.type !== "code"
          ? { ...state.node, quote: true }
          : state.node;
      this.lineBreak = null;
      if (this.node) {
        controller.enqueue(this.node);
        this.started = true;
        this.nodeQuoted = this.quoted;
      }
    }

    if (state.format) {
      this.openParagraph(controller);
      controller.enqueue(state.format);
      Object.assign(this.format, state.format);
      this.lineStart = false;
    }

    if (state.lineBreak !== undefined) {
      this.lineBreak = state.lineBreak;
    }
  }

  private endLine() {
    this.lineStart = true;
    this.quoted = false;
  }

  /** Writes a line break that is waiting for text, ahead of something that is not text. */
  private flushLineBreak(controller: TransformStreamDefaultController<RichTextStreamEvent>) {
    if (this.lineBreak !== null && this.node) {
      this.emit(controller, "");
    }
  }

  transform(chunk: string, controller: TransformStreamDefaultController<RichTextStreamEvent>) {
    this.buffer += chunk;

    const held = this.scan(controller, false);
    const delimiterMatch = this.buffer.match(DELIMITER_MATCH);
    if (!held && !delimiterMatch && !this.codeFence) {
      this.advance(controller);
    }
  }

  /**
   * Reads as much of the buffer as can be decided. Returns whether it stopped at syntax that
   * more input could complete, which is read as text once the stream has ended.
   */
  private scan(
    controller: TransformStreamDefaultController<RichTextStreamEvent>,
    final: boolean,
  ): boolean {
    this.pos = 0;

    while (this.pos < this.buffer.length) {
      if (this.codeFence) {
        const { char, length } = this.codeFence;
        const endMatch = this.buffer.match(new RegExp(`^[${char}]{${length},}\\s*\\n`));
        if (endMatch) {
          this.codeFence = null;
          this.lineBreak = null;
          this.set(controller, { node: null }, endMatch[0].length);
          this.endLine();
          continue;
        }
        const newlineIndex = this.buffer.indexOf("\n");
        if (newlineIndex !== -1) {
          this.pos = newlineIndex;
          this.advance(controller, 1);
          this.lineBreak = LineBreak.HARD;
          continue;
        }
        return false;
      }

      // Block-level patterns
      if (this.pos === 0 && this.lineStart) {
        if (!final && LINE_START_MATCH.test(this.buffer)) {
          return true;
        }

        const codeBlockStartMatch = this.buffer.match(CODE_BLOCK_START_MATCH);
        if (codeBlockStartMatch) {
          const [match, fence, language] = codeBlockStartMatch;
          this.codeFence = { char: fence![0]!, length: fence!.length };
          this.set(
            controller,
            {
              node: {
                type: "code",
                language: language ?? "",
                lineNumbers: false,
              },
            },
            match.length,
          );
          continue;
        }

        const blockStartMatch = this.buffer.match(BLOCK_START_MATCH);
        if (blockStartMatch) {
          const [match, modifier, id] = blockStartMatch;
          let mode: DestinationMode;
          switch (modifier) {
            case "=":
              mode = "replace";
              break;
            case "+":
              mode = "append";
              break;
            case "^":
              mode = "prepend";
              break;
            case "@":
              mode = "selection";
              break;
            default:
              mode = "insert";
          }
          this.set(controller, { destination: parseInt(id!, 10), mode }, match.length);
          continue;
        }

        const blockEndMatch = this.buffer.match(BLOCK_END_MATCH);
        if (blockEndMatch) {
          this.set(controller, { destination: null }, blockEndMatch[0].length);
          continue;
        }

        const quoteMatch = this.buffer.startsWith(">>>") ? null : this.buffer.match(QUOTE_MATCH);
        if (quoteMatch) {
          // A quote does not continue the paragraph before it
          if (this.node && !this.nodeQuoted) {
            this.set(controller, { node: null }, 0);
          }
          this.quoted = true;
          this.consume(quoteMatch[0].length);
          continue;
        }

        const headingMatch = this.buffer.match(HEADING_MATCH);
        if (headingMatch) {
          const [match, hashes] = headingMatch;
          const level = Math.min(hashes!.length, 3);
          this.set(
            controller,
            {
              node: {
                type: "heading",
                level,
              },
            },
            match.length,
          );
          this.lineStart = false;
          continue;
        }

        const dividerMatch = this.buffer.match(DIVIDER_MATCH);
        if (dividerMatch) {
          this.set(controller, { node: { type: "divider" } }, dividerMatch[0].length);
          this.node = null;
          this.endLine();
          continue;
        }

        const checkMatch = this.buffer.match(CHECK_LIST_ITEM_MATCH);
        if (checkMatch) {
          const [match, whitespace, state] = checkMatch;
          const depth = Math.floor((whitespace ?? "").length / 2);
          this.set(
            controller,
            { node: { type: "listitem", listType: "check", depth, checked: state !== " " } },
            match.length,
          );
          this.lineStart = false;
          continue;
        }

        const ulMatch = this.buffer.match(UNORDERED_LIST_ITEM_MATCH);
        if (ulMatch) {
          const [match, whitespace] = ulMatch;
          const depth = Math.floor((whitespace ?? "").length / 2);
          this.set(
            controller,
            {
              node: {
                type: "listitem",
                listType: "unordered",
                depth,
              },
            },
            match.length,
          );
          this.lineStart = false;
          continue;
        }

        const olMatch = this.buffer.match(ORDERED_LIST_ITEM_MATCH);
        if (olMatch) {
          const [match, whitespace] = olMatch;
          const depth = Math.floor((whitespace ?? "").length / 2);
          this.set(
            controller,
            {
              node: {
                type: "listitem",
                listType: "ordered",
                depth,
              },
            },
            match.length,
          );
          this.lineStart = false;
          continue;
        }
      }

      if (this.linkEnd !== null && this.pos >= this.linkEnd) {
        const close = this.linkClose;
        this.pos = this.linkEnd;
        this.linkEnd = null;
        if (typeof this.format.link === "string") {
          this.set(controller, { format: { link: null } }, close);
        } else {
          this.advance(controller, close);
        }
        continue;
      }

      // Inside a link, only its text is read
      const rest = this.buffer.slice(this.pos, this.linkEnd ?? undefined);
      const before = this.pos > 0 ? this.buffer[this.pos - 1] : this.previous;

      if (rest.startsWith("\\")) {
        if (ESCAPE_MATCH.test(rest)) {
          this.advance(controller, 1);
          this.pos = 1;
          this.advance(controller);
          continue;
        }
        if (rest.length === 1 && this.linkEnd === null && !final) {
          return true;
        }
      }

      if (rest.startsWith("`")) {
        const codeMatch = rest.match(CODE_SPAN_MATCH);
        if (codeMatch) {
          const [match, , content = ""] = codeMatch;
          // A code span is padded with a space on each side when its text needs one
          const padded = content.startsWith(" ") && content.endsWith(" ") && content.trim() !== "";
          this.flushText(controller);
          this.set(controller, { format: { code: true } }, 0);
          this.emit(controller, padded ? content.slice(1, -1) : content);
          this.consume(match.length);
          this.set(controller, { format: { code: false } }, 0);
          continue;
        }
        if (!rest.includes("\n") && this.linkEnd === null && !final) {
          return true;
        }
      }

      if (rest.startsWith("[") && this.linkEnd === null) {
        const linkMatch = rest.match(LINK_MATCH);
        if (linkMatch) {
          const [match, text = "", target = ""] = linkMatch;
          const href = unescape(target.startsWith("<") ? target.slice(1, -1) : target);
          const inline = toInlineNode(unescape(text), href);
          this.flushText(controller);
          this.openParagraph(controller);
          this.flushLineBreak(controller);
          this.lineStart = false;
          if (inline) {
            controller.enqueue(inline);
            this.consume(match.length);
          } else {
            if (LINK_HREF_MATCH.test(href)) {
              this.set(controller, { format: { link: href } }, 1);
            } else {
              this.consume(1);
            }
            this.linkEnd = text.length;
            this.linkClose = match.length - text.length - 1;
          }
          continue;
        }
        if (LINK_START_MATCH.test(rest) && !final) {
          return true;
        }
      }

      const tagMatch = rest.match(TAG_MATCH);
      const tagMark = tagMatch && TAG_MARKS[tagMatch[2] ?? ""];
      if (tagMatch && tagMark) {
        const format: RichTextFormat = {};
        format[tagMark] = tagMatch[1] === "";
        this.set(controller, { format }, tagMatch[0].length);
        continue;
      }

      if (!this.format.strikethrough && rest.match(STRIKETHROUGH_START_MATCH)) {
        this.set(controller, { format: { strikethrough: true } }, 2);
        continue;
      }

      if (this.format.strikethrough && rest.match(STRIKETHROUGH_END_MATCH)) {
        this.set(controller, { format: { strikethrough: false } }, 2);
        continue;
      }

      // An underscore inside a word is not emphasis
      const underscore = rest.startsWith("_");
      const opens = !underscore || !isWord(before);

      if (!this.format.bold && opens && rest.match(BOLD_START_MATCH)) {
        this.set(controller, { format: { bold: true } }, 2);
        continue;
      }

      if (this.format.bold && rest.match(BOLD_END_MATCH) && !(underscore && isWord(rest[2]))) {
        this.set(controller, { format: { bold: false } }, 2);
        continue;
      }

      if (!this.format.italic && opens && rest.match(ITALIC_START_MATCH)) {
        this.set(controller, { format: { italic: true } }, 1);
        continue;
      }

      if (this.format.italic && rest.match(ITALIC_END_MATCH) && !(underscore && isWord(rest[1]))) {
        this.set(controller, { format: { italic: false } }, 1);
        continue;
      }

      const hardLineBreakMatch = rest.match(HARD_LINE_BREAK_MATCH);
      if (hardLineBreakMatch) {
        this.set(controller, { lineBreak: LineBreak.HARD }, hardLineBreakMatch[0].length);
        this.endLine();
        continue;
      }

      const newLineMatch = rest.match(LINE_BREAK_MATCH);
      if (newLineMatch) {
        // A blank line ends the block, as does the end of a heading's line
        const blank = this.pos === 0 && this.lineStart;
        const single = newLineMatch[0].match(ALL_NEW_LINES_MATCH)?.length === 1;
        if (single && !blank && this.node?.type !== "heading") {
          this.set(controller, { lineBreak: LineBreak.SOFT }, newLineMatch[0].length);
        } else {
          this.set(controller, { node: null }, newLineMatch[0].length);
        }
        this.endLine();
        continue;
      }

      this.pos += 1;
    }

    return false;
  }

  flush(controller: TransformStreamDefaultController<RichTextStreamEvent>) {
    if (this.codeFence) {
      const { char, length } = this.codeFence;
      const endMatch = this.buffer.match(new RegExp(`^[${char}]{${length},}\\s*$`));
      if (endMatch) {
        this.codeFence = null;
        this.lineBreak = null;
        this.pos = 0;
        this.set(controller, { node: null }, endMatch[0].length);
      } else {
        this.pos = this.buffer.length;
      }
    }

    const blockEndMatch = this.buffer.match(BLOCK_END_EOF_MATCH);
    if (blockEndMatch) {
      this.pos = 0;
      this.set(controller, { destination: null }, blockEndMatch[0].length);
    }

    if (!this.codeFence) {
      this.scan(controller, true);
    }
    this.advance(controller);
  }
}

export function transformMarkdown() {
  return new TransformStream(new MarkdownTransformer());
}
