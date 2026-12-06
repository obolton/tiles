import { MARKS } from "doc/richText/events";
import type { MessageEvent } from "./types";
import type { Mark, RichTextBlock, RichTextFormat } from "doc/richText/events";

type ListType = Extract<RichTextBlock, { type: "listitem" }>["listType"];

/** The element for each mark, innermost first. */
const MARK_TAGS: [Mark, keyof HTMLElementTagNameMap][] = [
  ["code", "code"],
  ["subscript", "sub"],
  ["superscript", "sup"],
  ["highlight", "mark"],
  ["underline", "u"],
  ["strikethrough", "del"],
  ["italic", "em"],
  ["bold", "strong"],
];

const LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);

function isListElement(el: Element | null): el is HTMLUListElement | HTMLOListElement {
  return el?.tagName === "UL" || el?.tagName === "OL";
}

function isSafeLink(href: string): boolean {
  return URL.canParse(href) && LINK_PROTOCOLS.has(new URL(href).protocol);
}

export default class StreamRenderer {
  readonly container: HTMLElement;
  private currentBlock: HTMLElement | null = null;
  private link: HTMLAnchorElement | null = null;
  private readonly marks = new Set<Mark>();

  constructor() {
    this.container = document.createElement("div");
    this.container.style.display = "contents";
  }

  append(event: MessageEvent): void {
    if (typeof event === "string") {
      this.appendText(event);
    } else if ("type" in event) {
      this.appendNode(event);
    } else {
      this.applyFormat(event);
    }
  }

  private appendText(text: string): void {
    if (!this.currentBlock) {
      this.appendParagraph();
    }
    (this.link ?? this.currentBlock!).appendChild(this.createFormattedNode(text));
  }

  private createFormattedNode(text: string): Node {
    let node: Node = document.createTextNode(text);
    for (const [mark, tag] of MARK_TAGS) {
      if (this.marks.has(mark)) {
        const element = document.createElement(tag);
        element.appendChild(node);
        node = element;
      }
    }
    return node;
  }

  private appendNode(node: RichTextBlock): void {
    this.link = null;
    switch (node.type) {
      case "paragraph":
        this.appendParagraph();
        break;
      case "heading":
        this.appendHeading(node.level);
        break;
      case "listitem":
        this.appendListItem(node.listType, node.depth);
        break;
      case "divider":
        this.appendDivider();
        break;
      case "code":
        this.appendCode(node.language);
        break;
    }
  }

  private applyFormat(format: RichTextFormat): void {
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
    } else if (format.link === null) {
      this.link = null;
    }
  }

  private openLink(href: string): void {
    if (!isSafeLink(href)) {
      return;
    }
    if (!this.currentBlock) {
      this.appendParagraph();
    }
    this.link = document.createElement("a");
    this.link.href = href;
    this.link.target = "_blank";
    this.link.rel = "noopener noreferrer";
    this.currentBlock!.appendChild(this.link);
  }

  private appendParagraph(): void {
    this.currentBlock = document.createElement("p");
    this.container.appendChild(this.currentBlock);
  }

  private appendHeading(level: number): void {
    const tag = `h${Math.min(level, 3)}` as "h1" | "h2" | "h3";
    this.currentBlock = document.createElement(tag);
    this.container.appendChild(this.currentBlock);
  }

  private appendListItem(listType: ListType, depth: number): void {
    const tag = listType === "ordered" ? "ol" : "ul";
    const activeList = this.getActiveList();

    if (!activeList) {
      const list = document.createElement(tag);
      this.container.appendChild(list);
      this.currentBlock = list.appendChild(document.createElement("li"));
      return;
    }

    const currentDepth = this.getListDepth(activeList);

    if (depth > currentDepth) {
      const nested = document.createElement(tag);
      this.currentBlock!.appendChild(nested);
      this.currentBlock = nested.appendChild(document.createElement("li"));
    } else if (depth < currentDepth) {
      let list: HTMLElement = activeList;
      let d = currentDepth;
      while (d > depth) {
        const parent = list.parentElement?.parentElement;
        if (parent instanceof HTMLElement && isListElement(parent)) {
          list = parent;
          d--;
        } else {
          break;
        }
      }
      this.currentBlock = list.appendChild(document.createElement("li"));
    } else if (activeList.tagName !== tag.toUpperCase()) {
      const list = document.createElement(tag);
      this.container.appendChild(list);
      this.currentBlock = list.appendChild(document.createElement("li"));
    } else {
      this.currentBlock = activeList.appendChild(document.createElement("li"));
    }
  }

  private getActiveList(): HTMLElement | null {
    const parent = this.currentBlock?.parentElement;
    return parent && isListElement(parent) ? parent : null;
  }

  private getListDepth(list: HTMLElement): number {
    let depth = 0;
    let el: Element | null = list.parentElement;
    while (el && el !== this.container) {
      if (isListElement(el)) {
        depth++;
      }
      el = el.parentElement;
    }
    return depth;
  }

  private appendDivider(): void {
    this.container.appendChild(document.createElement("hr"));
    this.currentBlock = null;
  }

  private appendCode(language: string): void {
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    if (language) {
      code.dataset.language = language;
    }
    pre.appendChild(code);
    this.container.appendChild(pre);
    this.currentBlock = code;
  }
}
