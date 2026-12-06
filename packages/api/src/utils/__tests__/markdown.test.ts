import { describe, expect, test } from "vitest";
import { transformMarkdown } from "../markdown";

async function getEvents(input: string[]) {
  const stream = ReadableStream.from(input).pipeThrough(transformMarkdown());
  const output = await Array.fromAsync(stream);
  return output;
}

/** The events as one string, which shows any that are not text. */
function textOf(events: unknown[]): string {
  return events
    .map((event) => (typeof event === "string" ? event : JSON.stringify(event)))
    .join("");
}

describe("transformMarkdown", () => {
  test("generates a stream of events", async () => {
    const output = await getEvents(["hello ", "world"]);
    expect(output).toEqual(["hello ", "world"]);
  });

  describe("bold", () => {
    test("supports **bold** syntax", async () => {
      const output = await getEvents(["hello **world**"]);
      expect(output).toEqual(["hello ", { bold: true }, "world", { bold: false }]);
    });

    test("supports __bold__ syntax", async () => {
      const output = await getEvents(["hello __world__"]);
      expect(output).toEqual(["hello ", { bold: true }, "world", { bold: false }]);
    });

    test("handles delimeters at the end of a chunk", async () => {
      const output = await getEvents(["hello **", "world", "**"]);
      expect(output).toEqual(["hello ", { bold: true }, "world", { bold: false }]);
    });

    test("handles delimiters split over two chunks", async () => {
      const output = await getEvents(["hello *", "*world*", "*"]);
      expect(output).toEqual(["hello ", { bold: true }, "world", { bold: false }]);
    });

    test("treats a start delimiter followed by whitespace as text", async () => {
      const output = await getEvents(["hello ** world"]);
      expect(output).toEqual(["hello ** world"]);
    });

    test("handles whitespace before bold delimiter", async () => {
      const output = await getEvents(["  **bold**"]);
      expect(output).toEqual([{ bold: true }, "bold", { bold: false }]);
    });

    test("preserves whitespace before bold when split across chunks", async () => {
      const output = await getEvents(["hello", " **world**"]);
      expect(output).toEqual(["hello", " ", { bold: true }, "world", { bold: false }]);
    });
  });

  describe("italic", () => {
    test("supports *italic* syntax", async () => {
      const output = await getEvents(["hello *world*"]);
      expect(output).toEqual(["hello ", { italic: true }, "world", { italic: false }]);
    });

    test("supports _italic_ syntax", async () => {
      const output = await getEvents(["hello _world_"]);
      expect(output).toEqual(["hello ", { italic: true }, "world", { italic: false }]);
    });

    test("handles delimeters at the end of a chunk", async () => {
      const output = await getEvents(["hello *", "world", "*"]);
      expect(output).toEqual(["hello ", { italic: true }, "world", { italic: false }]);
    });

    test("treats a start delimiter followed by whitespace as text", async () => {
      const output = await getEvents(["hello * world"]);
      expect(output).toEqual(["hello * world"]);
    });

    test("preserves whitespace before italic when split across chunks", async () => {
      const output = await getEvents(["hello", " *world*"]);
      expect(output).toEqual(["hello", " ", { italic: true }, "world", { italic: false }]);
    });
  });

  describe("bold and italic", () => {
    test("handles combined bold and italic", async () => {
      const output = await getEvents(["*hello **world***"]);
      expect(output).toEqual([
        { italic: true },
        "hello ",
        { bold: true },
        "world",
        { bold: false },
        { italic: false },
      ]);
    });

    test("preserves whitespace between bold and italic when split across chunks", async () => {
      const output = await getEvents(["**bold**", " *italic*"]);
      expect(output).toEqual([
        { bold: true },
        "bold",
        { bold: false },
        " ",
        { italic: true },
        "italic",
        { italic: false },
      ]);
    });
  });

  describe("line breaks", () => {
    test("treats a single line break as a space", async () => {
      const output = await getEvents(["hello\nworld"]);
      expect(output).toEqual(["hello", " world"]);
    });

    test("treats a line break preceded by one space as a space", async () => {
      const output = await getEvents(["hello \nworld"]);
      expect(output).toEqual(["hello", " world"]);
    });

    test("treats a line break preceded by one tab as a space", async () => {
      const output = await getEvents(["hello\t\nworld"]);
      expect(output).toEqual(["hello", " world"]);
    });

    test("treats an empty line as a paragraph break", async () => {
      const output = await getEvents(["hello\n\nworld"]);
      expect(output).toEqual(["hello", { type: "paragraph" }, "world"]);
    });

    test("treats multiple empty lines as one paragraph break", async () => {
      const output = await getEvents(["hello\n\n\n\nworld"]);
      expect(output).toEqual(["hello", { type: "paragraph" }, "world"]);
    });

    test("does not treat an empty line before a heading as a paragraph break", async () => {
      const output = await getEvents(["hello\n\n# world"]);
      expect(output).toEqual(["hello", { type: "heading", level: 1 }, "world"]);
    });

    test("treats a line containing only whitespace as an empty line", async () => {
      const output = await getEvents(["hello\n  \nworld"]);
      expect(output).toEqual(["hello", { type: "paragraph" }, "world"]);
    });

    test("starts a new paragraph when formatting follows a paragraph break", async () => {
      const output = await getEvents(["hello\n\n**world** again"]);
      expect(output).toEqual([
        "hello",
        { type: "paragraph" },
        { bold: true },
        "world",
        { bold: false },
        " again",
      ]);
    });

    test.for([2, 3, 4])("treats %i spaces at the end of a line as a hard line break", async (i) => {
      const output = await getEvents([`hello${" ".repeat(i)}\nworld`]);
      expect(output).toEqual(["hello", "\nworld"]);
    });

    test.for([2, 3, 4])("treats %i tabs at the end of a line as a hard line break", async (i) => {
      const output = await getEvents([`hello${"\t".repeat(i)}\nworld`]);
      expect(output).toEqual(["hello", "\nworld"]);
    });
  });

  describe("heading", () => {
    test("returns heading level 1", async () => {
      const output = await getEvents(["# hello world"]);
      expect(output).toEqual([{ type: "heading", level: 1 }, "hello world"]);
    });

    test("returns heading level 2", async () => {
      const output = await getEvents(["## hello world"]);
      expect(output).toEqual([{ type: "heading", level: 2 }, "hello world"]);
    });

    test("returns heading level 3", async () => {
      const output = await getEvents(["### hello world"]);
      expect(output).toEqual([{ type: "heading", level: 3 }, "hello world"]);
    });

    test("treats other headings as level 3", async () => {
      const output = await getEvents(["#### hello world"]);
      expect(output).toEqual([{ type: "heading", level: 3 }, "hello world"]);
    });

    test("requires whitespace between the delimeter and heading text", async () => {
      const output = await getEvents(["#hello world"]);
      expect(output).toEqual(["#hello world"]);
    });

    test("returns a heading following a line break", async () => {
      const output = await getEvents(["\n", "### hello world"]);
      expect(output).toEqual([{ type: "heading", level: 3 }, "hello world"]);
    });

    test("returns a heading following a paragraph", async () => {
      const output = await getEvents(["foo\n\n", "### hello world"]);
      expect(output).toEqual(["foo", { type: "heading", level: 3 }, "hello world"]);
    });

    test("requires the heading to be at the start of the line", async () => {
      const output = await getEvents(["abc ### hello world"]);
      expect(output).toEqual(["abc ### hello world"]);
    });

    test("supports heading markers split over multiple chunks", async () => {
      const output = await getEvents(["##", "# hello world"]);
      expect(output).toEqual([{ type: "heading", level: 3 }, "hello world"]);
    });

    test("supports heading split over multiple chunks", async () => {
      const output = await getEvents(["###", " hello world"]);
      expect(output).toEqual([{ type: "heading", level: 3 }, "hello world"]);
    });
  });

  describe("unordered list item", () => {
    test("supports - item syntax", async () => {
      const output = await getEvents(["- hello world"]);
      expect(output).toEqual([
        { type: "listitem", listType: "unordered", depth: 0 },
        "hello world",
      ]);
    });

    test("supports * item syntax", async () => {
      const output = await getEvents(["* hello world"]);
      expect(output).toEqual([
        { type: "listitem", listType: "unordered", depth: 0 },
        "hello world",
      ]);
    });

    test("supports + item syntax", async () => {
      const output = await getEvents(["+ hello world"]);
      expect(output).toEqual([
        { type: "listitem", listType: "unordered", depth: 0 },
        "hello world",
      ]);
    });

    test("supports + item split over multiple chunks", async () => {
      const output = await getEvents(["+", " hello world"]);
      expect(output).toEqual([
        { type: "listitem", listType: "unordered", depth: 0 },
        "hello world",
      ]);
    });

    test("supports item split over multiple chunks", async () => {
      const output = await getEvents(["- ", "hello world"]);
      expect(output).toEqual([
        { type: "listitem", listType: "unordered", depth: 0 },
        "hello world",
      ]);
    });

    test("supports formatted list items", async () => {
      const output = await getEvents(["* **hello world**"]);
      expect(output).toEqual([
        { type: "listitem", listType: "unordered", depth: 0 },
        { bold: true },
        "hello world",
        { bold: false },
      ]);
    });

    test("returns a series of list items", async () => {
      const output = await getEvents(["- hello world\n", "- foo", "\n", "- bar\n"]);
      expect(output).toEqual([
        { type: "listitem", listType: "unordered", depth: 0 },
        "hello world",
        { type: "listitem", listType: "unordered", depth: 0 },
        "foo",
        { type: "listitem", listType: "unordered", depth: 0 },
        "bar",
      ]);
    });

    test("supports list item depth based on indentation", async () => {
      const output = await getEvents(["* hello world\n  * nested item 1\n    * nested item 2"]);
      expect(output).toEqual([
        { type: "listitem", listType: "unordered", depth: 0 },
        "hello world",
        { type: "listitem", listType: "unordered", depth: 1 },
        "nested item 1",
        { type: "listitem", listType: "unordered", depth: 2 },
        "nested item 2",
      ]);
    });

    test("supports indentation split over chunks", async () => {
      const output = await getEvents([
        "* hello world\n ",
        " * nested item 1\n   ",
        " * nested item 2",
      ]);
      expect(output).toEqual([
        { type: "listitem", listType: "unordered", depth: 0 },
        "hello world",
        { type: "listitem", listType: "unordered", depth: 1 },
        "nested item 1",
        { type: "listitem", listType: "unordered", depth: 2 },
        "nested item 2",
      ]);
    });
  });

  describe("ordered list item", () => {
    test("supports 1. item syntax", async () => {
      const output = await getEvents(["1. hello world"]);
      expect(output).toEqual([{ type: "listitem", listType: "ordered", depth: 0 }, "hello world"]);
    });

    test("supports item split over multiple chunks", async () => {
      const output = await getEvents(["1", ". hello world"]);
      expect(output).toEqual([{ type: "listitem", listType: "ordered", depth: 0 }, "hello world"]);
    });

    test("supports formatted list items", async () => {
      const output = await getEvents(["1. **hello world**"]);
      expect(output).toEqual([
        { type: "listitem", listType: "ordered", depth: 0 },
        { bold: true },
        "hello world",
        { bold: false },
      ]);
    });

    test("returns a series of list items", async () => {
      const output = await getEvents(["1. hello world\n", "2. foo", "\n", "3. bar\n"]);
      expect(output).toEqual([
        { type: "listitem", listType: "ordered", depth: 0 },
        "hello world",
        { type: "listitem", listType: "ordered", depth: 0 },
        "foo",
        { type: "listitem", listType: "ordered", depth: 0 },
        "bar",
      ]);
    });

    test("supports nested list items", async () => {
      const output = await getEvents(["1. hello world\n  1. nested item 1\n  2. nested item 2"]);
      expect(output).toEqual([
        { type: "listitem", listType: "ordered", depth: 0 },
        "hello world",
        { type: "listitem", listType: "ordered", depth: 1 },
        "nested item 1",
        { type: "listitem", listType: "ordered", depth: 1 },
        "nested item 2",
      ]);
    });
  });

  describe("divider", () => {
    test("supports --- syntax", async () => {
      const output = await getEvents(["---\n"]);
      expect(output).toEqual([{ type: "divider" }]);
    });

    test("supports *** syntax", async () => {
      const output = await getEvents(["***\n"]);
      expect(output).toEqual([{ type: "divider" }]);
    });

    test("supports ___ syntax", async () => {
      const output = await getEvents(["___\n"]);
      expect(output).toEqual([{ type: "divider" }]);
    });

    test("supports more than 3 characters", async () => {
      const output = await getEvents(["-----\n"]);
      expect(output).toEqual([{ type: "divider" }]);
    });

    test("allows trailing whitespace", async () => {
      const output = await getEvents(["---  \n"]);
      expect(output).toEqual([{ type: "divider" }]);
    });

    test("returns a divider between paragraphs", async () => {
      const output = await getEvents(["hello\n\n---\nworld"]);
      expect(output).toEqual(["hello", { type: "divider" }, { type: "paragraph" }, "world"]);
    });

    test("supports divider split over multiple chunks", async () => {
      const output = await getEvents(["--", "-\n"]);
      expect(output).toEqual([{ type: "divider" }]);
    });
  });

  describe("blocks", () => {
    test("returns a block start", async () => {
      const output = await getEvents([">>> 1\n", "hello world"]);
      expect(output).toEqual([{ destination: 1, mode: "insert" }, "hello world"]);
    });

    test("supports block start syntax split over multiple chunks", async () => {
      const output = await getEvents([">>", "> 1", "2", "\n", "hello world"]);
      expect(output).toEqual([{ destination: 12, mode: "insert" }, "hello world"]);
    });

    test("returns a block end", async () => {
      const output = await getEvents(["<<<\n", "hello world"]);
      expect(output).toEqual([{ destination: null }, "hello world"]);
    });

    test("supports block end syntax split over multiple chunks", async () => {
      const output = await getEvents(["<<", "<", "\n", "hello world"]);
      expect(output).toEqual([{ destination: null }, "hello world"]);
    });

    test("handles block end at end of stream without trailing newline", async () => {
      const output = await getEvents([">>> 0\n", "hello\n", "<<<"]);
      expect(output).toEqual([
        { destination: 0, mode: "insert" },
        "hello",
        { destination: null, mode: undefined },
      ]);
    });

    test("supports replace mode with >>>= syntax", async () => {
      const output = await getEvents([">>>= 1\n", "replaced content"]);
      expect(output).toEqual([{ destination: 1, mode: "replace" }, "replaced content"]);
    });

    test("supports append mode with >>>+ syntax", async () => {
      const output = await getEvents([">>>+ 1\n", "appended content"]);
      expect(output).toEqual([{ destination: 1, mode: "append" }, "appended content"]);
    });

    test("supports prepend mode with >>>^ syntax", async () => {
      const output = await getEvents([">>>^ 1\n", "prepended content"]);
      expect(output).toEqual([{ destination: 1, mode: "prepend" }, "prepended content"]);
    });

    test("supports selection mode with >>>@ syntax", async () => {
      const output = await getEvents([">>>@ 1\n", "inserted content"]);
      expect(output).toEqual([{ destination: 1, mode: "selection" }, "inserted content"]);
    });

    test("ignores block start with non-numeric ID", async () => {
      const output = await getEvents([">>> abc\n", "hello world"]);
      expect(output).toEqual([">>> abc", " hello world"]);
    });
  });

  describe("code blocks", () => {
    test("supports backtick code blocks with language", async () => {
      const output = await getEvents(["```js\nconst x = 1;\n```\n"]);
      expect(output).toEqual([
        { type: "code", language: "js", lineNumbers: false },
        "const x = 1;",
      ]);
    });

    test("supports backtick code blocks without language", async () => {
      const output = await getEvents(["```\nhello\n```\n"]);
      expect(output).toEqual([{ type: "code", language: "", lineNumbers: false }, "hello"]);
    });

    test("supports tilde code blocks", async () => {
      const output = await getEvents(["~~~python\nprint('hi')\n~~~\n"]);
      expect(output).toEqual([
        { type: "code", language: "python", lineNumbers: false },
        "print('hi')",
      ]);
    });

    test("requires closing fence to match opening fence character", async () => {
      const output = await getEvents(["```js\ncode\n~~~\nmore\n```\n"]);
      expect(output).toEqual([
        { type: "code", language: "js", lineNumbers: false },
        "code",
        "\n~~~",
        "\nmore",
      ]);
    });

    test("requires closing fence to be at least as long as opening", async () => {
      const output = await getEvents(["````\ncode\n```\nmore\n````\n"]);
      expect(output).toEqual([
        { type: "code", language: "", lineNumbers: false },
        "code",
        "\n```",
        "\nmore",
      ]);
    });

    test("does not process markdown inside code blocks", async () => {
      const output = await getEvents(["```\n**bold** # heading\n```\n"]);
      expect(output).toEqual([
        { type: "code", language: "", lineNumbers: false },
        "**bold** # heading",
      ]);
    });

    test("handles code block split across chunks", async () => {
      const output = await getEvents(["```", "js\n", "code\n", "```\n"]);
      expect(output).toEqual([{ type: "code", language: "js", lineNumbers: false }, "code"]);
    });

    test("handles code block end at end of stream without trailing newline", async () => {
      const output = await getEvents(["```\nhello\n```"]);
      expect(output).toEqual([{ type: "code", language: "", lineNumbers: false }, "hello"]);
    });

    test("preserves empty lines in code blocks", async () => {
      const output = await getEvents(["```\nline1\n\nline2\n```\n"]);
      expect(output).toEqual([
        { type: "code", language: "", lineNumbers: false },
        "line1",
        "\n",
        "\nline2",
      ]);
    });

    test("emits remaining content in unclosed code block at end of stream", async () => {
      const output = await getEvents(["```\nline1\nline2"]);
      expect(output).toEqual([
        { type: "code", language: "", lineNumbers: false },
        "line1",
        "\nline2",
      ]);
    });
  });

  describe("the start of a line", () => {
    test.each([
      [
        ["Kickoff", " - intro"],
        ["Kickoff", " - intro"],
      ],
      [
        ["I think ", "- maybe so"],
        ["I think ", "- maybe so"],
      ],
      [
        ["See ", "# heading"],
        ["See ", "# heading"],
      ],
      [
        ["Step ", "1. first"],
        ["Step ", "1. first"],
      ],
    ])("reads block syntax in the middle of a line as text: %j", async (input, expected) => {
      expect(await getEvents(input)).toEqual(expected);
    });

    test("reads a list marker after formatting as text", async () => {
      const output = await getEvents(["**Note** - something\n"]);
      expect(output).toEqual([{ bold: true }, "Note", { bold: false }, " - something"]);
    });

    test("ends a heading at the end of its line", async () => {
      const output = await getEvents(["## Day 1\nArrive and settle in\n"]);
      expect(output).toEqual([
        { type: "heading", level: 2 },
        "Day 1",
        { type: "paragraph" },
        "Arrive and settle in",
      ]);
    });
  });

  describe("formatting", () => {
    test("supports ~~strikethrough~~ syntax", async () => {
      const output = await getEvents(["a ~~gone~~ b"]);
      expect(output).toEqual([
        "a ",
        { strikethrough: true },
        "gone",
        { strikethrough: false },
        " b",
      ]);
    });

    test.each([
      ["mark", "highlight"],
      ["u", "underline"],
      ["sup", "superscript"],
      ["sub", "subscript"],
    ])("supports <%s> tags", async (tag, mark) => {
      const output = await getEvents([`a <${tag}>b</${tag}> c`]);
      expect(output).toEqual(["a ", { [mark]: true }, "b", { [mark]: false }, " c"]);
    });

    test("supports tags split over multiple chunks", async () => {
      const output = await getEvents(["a <ma", "rk>b</", "mark>"]);
      expect(output).toEqual(["a ", { highlight: true }, "b", { highlight: false }]);
    });

    test("reads other tags as text", async () => {
      const output = await getEvents(["a <b>c</b>"]);
      expect(output).toEqual(["a <b>c</b>"]);
    });

    test("supports `code` spans, without reading their text as Markdown", async () => {
      const output = await getEvents(["run `npm *install*` now"]);
      expect(output).toEqual(["run ", { code: true }, "npm *install*", { code: false }, " now"]);
    });

    test("supports code spans fenced with several backticks", async () => {
      const output = await getEvents(["a ``` `tick ``` b"]);
      expect(output).toEqual(["a ", { code: true }, "`tick", { code: false }, " b"]);
    });

    test("supports a code span split over multiple chunks", async () => {
      const output = await getEvents(["a `co", "de` b"]);
      expect(output).toEqual(["a ", { code: true }, "code", { code: false }, " b"]);
    });

    test("reads an unclosed code span as text", async () => {
      const output = await getEvents(["a `b\n\nc"]);
      expect(output).toEqual(["a `b", { type: "paragraph" }, "c"]);
    });

    test("supports bold that starts with punctuation or an emoji", async () => {
      const output = await getEvents(["**🎯 Goals** and **[x]**"]);
      expect(output).toEqual([
        { bold: true },
        "🎯 Goals",
        { bold: false },
        " and ",
        { bold: true },
        "[x]",
        { bold: false },
      ]);
    });

    test("reads underscores inside a word as text", async () => {
      const output = await getEvents(["snake_case_name and _it_"]);
      expect(output).toEqual(["snake_case_name and ", { italic: true }, "it", { italic: false }]);
    });

    test("ends formatting that is still open at the end of a block", async () => {
      const output = await getEvents(["*unclosed\n\nnext"]);
      expect(output).toEqual([
        { italic: true },
        "unclosed",
        { italic: false },
        { type: "paragraph" },
        "next",
      ]);
    });
  });

  describe("escapes", () => {
    test("reads an escaped character as text", async () => {
      const output = await getEvents(["5 \\* 3 \\* 2"]);
      expect(textOf(output)).toBe("5 * 3 * 2");
    });

    test("reads escaped block syntax as text", async () => {
      const output = await getEvents(["\\- not a list\n1\\. not ordered\n\\# not a heading"]);
      expect(textOf(output)).toBe("- not a list 1. not ordered # not a heading");
    });

    test("supports an escape split over two chunks", async () => {
      const output = await getEvents(["a \\", "[b\\]"]);
      expect(textOf(output)).toBe("a [b]");
    });

    test("keeps a backslash that escapes nothing", async () => {
      const output = await getEvents(["C:\\temp"]);
      expect(textOf(output)).toBe("C:\\temp");
    });
  });

  describe("links", () => {
    test("supports [text](url) syntax", async () => {
      const output = await getEvents(["See the [discovery doc](https://example.com) first"]);
      expect(output).toEqual([
        "See the ",
        { link: "https://example.com" },
        "discovery doc",
        { link: null },
        " first",
      ]);
    });

    test("supports a link split over multiple chunks, with formatted text", async () => {
      const output = await getEvents(["See [the **d", "oc**](https://exa", "mple.com)."]);
      expect(output).toEqual([
        "See ",
        { link: "https://example.com" },
        "the ",
        { bold: true },
        "doc",
        { bold: false },
        { link: null },
        ".",
      ]);
    });

    test("supports destinations in angle brackets and with parentheses", async () => {
      const output = await getEvents([
        "[a](<https://example.com/a b>) [b](https://example.com/b_(c)) [d](https://example.com/\\(e\\))",
      ]);
      expect(output).toEqual([
        { link: "https://example.com/a b" },
        "a",
        { link: null },
        " ",
        { link: "https://example.com/b_(c)" },
        "b",
        { link: null },
        " ",
        { link: "https://example.com/(e)" },
        "d",
        { link: null },
      ]);
    });

    test("keeps the space of a line break before a link", async () => {
      const output = await getEvents(["see\n[this](https://example.com)"]);
      expect(output).toEqual(["see", " ", { link: "https://example.com" }, "this", { link: null }]);
    });

    test.each(["javascript:alert(1)", "data:text/html,x", "/relative", "#anchor"])(
      "writes only the text of a link to %s",
      async (href) => {
        const output = await getEvents([`a [b](${href}) c`]);
        expect(textOf(output)).toBe("a b c");
      },
    );

    test("reads brackets that are not a link as text", async () => {
      const output = await getEvents(["[not a link] and [a](b\n"]);
      expect(output).toEqual(["[not a link] and [a](b"]);
    });

    test("reads an unfinished link at the end of the stream as text", async () => {
      const output = await getEvents(["see [this](https://exam"]);
      expect(output).toEqual(["see [this](https://exam"]);
    });
  });

  describe("inline nodes", () => {
    test("reads a mention link as a mention", async () => {
      const output = await getEvents(["Ask [@Maya \\[PM\\]](<mention:user 1>) today"]);
      expect(output).toEqual([
        "Ask ",
        { type: "mention", userId: "user 1", displayName: "Maya [PM]" },
        " today",
      ]);
    });

    test("reads a date link as a date", async () => {
      const output = await getEvents([
        "On [17 Nov](date:2026-11-17) at [x](date:2026-11-17T09:30:00.000Z)",
      ]);
      expect(output).toEqual([
        "On ",
        { type: "date", value: "2026-11-17" },
        " at ",
        { type: "date", value: "2026-11-17T09:30:00.000Z" },
      ]);
    });

    test("reads a dropdown link as a dropdown", async () => {
      const output = await getEvents(["[In progress](dropdown:status)"]);
      expect(output).toEqual([{ type: "dropdown", dropdownType: "status", value: "In progress" }]);
    });

    test("writes only the text of a date link without a date", async () => {
      const output = await getEvents(["On [Tuesday](date:tuesday)"]);
      expect(textOf(output)).toBe("On Tuesday");
    });

    test("supports an inline node split over multiple chunks", async () => {
      const output = await getEvents(["Ask [@Ma", "ya](mention:", "u1)"]);
      expect(output).toEqual(["Ask ", { type: "mention", userId: "u1", displayName: "Maya" }]);
    });
  });

  describe("check list item", () => {
    test("supports - [ ] and - [x] syntax", async () => {
      const output = await getEvents(["- [x] Book the venue\n- [ ] Send the invites\n"]);
      expect(output).toEqual([
        { type: "listitem", listType: "check", depth: 0, checked: true },
        "Book the venue",
        { type: "listitem", listType: "check", depth: 0, checked: false },
        "Send the invites",
      ]);
    });

    test("supports items split over multiple chunks", async () => {
      const output = await getEvents(["- [", "x] Book\n", "- [ ", "] Send\n"]);
      expect(output).toEqual([
        { type: "listitem", listType: "check", depth: 0, checked: true },
        "Book",
        { type: "listitem", listType: "check", depth: 0, checked: false },
        "Send",
      ]);
    });

    test("supports nested and empty items", async () => {
      const output = await getEvents(["- [ ] Parent\n  - [X] Child\n- [ ]"]);
      expect(output).toEqual([
        { type: "listitem", listType: "check", depth: 0, checked: false },
        "Parent",
        { type: "listitem", listType: "check", depth: 1, checked: true },
        "Child",
        { type: "listitem", listType: "check", depth: 0, checked: false },
      ]);
    });

    test("reads a list item that starts with a link as an unordered item", async () => {
      const output = await getEvents(["- [docs](https://example.com)\n"]);
      expect(output).toEqual([
        { type: "listitem", listType: "unordered", depth: 0 },
        { link: "https://example.com" },
        "docs",
        { link: null },
      ]);
    });
  });

  describe("quotes", () => {
    test("marks the blocks of a quote", async () => {
      const output = await getEvents(["> quoted **text**\n> more\n>\n> - item\n\nafter"]);
      expect(output).toEqual([
        { type: "paragraph", quote: true },
        "quoted ",
        { bold: true },
        "text",
        { bold: false },
        " more",
        { type: "listitem", listType: "unordered", depth: 0, quote: true },
        "item",
        { type: "paragraph" },
        "after",
      ]);
    });

    test("starts a quote after a paragraph without a blank line", async () => {
      const output = await getEvents(["before\n> quoted"]);
      expect(output).toEqual(["before", { type: "paragraph", quote: true }, "quoted"]);
    });

    test("supports a quote marker split over two chunks", async () => {
      const output = await getEvents([">", " quoted"]);
      expect(output).toEqual([{ type: "paragraph", quote: true }, "quoted"]);
    });

    test("still reads block markers", async () => {
      const output = await getEvents([">", ">>", "@ 2\n", "text"]);
      expect(output).toEqual([{ destination: 2, mode: "selection" }, "text"]);
    });
  });
});
