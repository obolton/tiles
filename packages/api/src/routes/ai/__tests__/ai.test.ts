import { beforeEach, describe, expect, test, vi } from "vitest";
import { simulateReadableStream } from "ai";
import * as Y from "yjs";
import { getBody } from "doc/body";
import { encodeSelection } from "doc/richText/selection";
import { at, element, heading, link, mention, outline, paragraph, text } from "doc/test/richText";
import { placeTile } from "doc/test/tiles";
import { buildTextMap } from "doc/tiles/text";
import { createToolContext, getTile, MOCK_TOOL_CONTEXT } from "@/test/fixtures/ai";
import { buildInput, streamTurn, write, type ModelInput, type WriteEvent } from "../ai";
import type { ToolContext } from "@/ai/tools/types";

const { doStream, disconnect, openDirectConnection } = vi.hoisted(() => ({
  doStream: vi.fn(),
  disconnect: vi.fn(),
  openDirectConnection: vi.fn(),
}));

vi.mock("@/ai/models", async () => {
  const { MockLanguageModelV4 } = await import("ai/test");
  return { TEXT_MODEL: new MockLanguageModelV4({ doStream }) };
});

vi.mock("@/collaboration/instance", () => ({ hocuspocus: { openDirectConnection } }));

/** Opens the given document as the page that a write is made to. */
function openDocument(document: Y.Doc): void {
  openDirectConnection.mockResolvedValue({ document, disconnect });
}

beforeEach(() => {
  openDocument(new Y.Doc());
});

const USAGE = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

const INPUT: ModelInput = {
  instructions: "Be helpful.",
  messages: [{ role: "user", content: "Hello" }],
};

const CREATE_TEXT_ARGS = { parentId: null, align: null, size: "medium", coordinates: null };
const EDIT_STYLE_ARGS = {
  id: 5,
  background: null,
  textColor: null,
  animation: null,
  frame: null,
  hide: null,
  x: null,
  y: null,
  coordinates: null,
};

function textChunks(text: string) {
  return [
    { type: "text-start", id: "text-1" },
    { type: "text-delta", id: "text-1", delta: text },
    { type: "text-end", id: "text-1" },
  ];
}

function toolCallChunk(toolName: string, args: unknown) {
  return { type: "tool-call", toolCallId: "call-1", toolName, input: JSON.stringify(args) };
}

function finishChunk(finishReason: "stop" | "tool-calls" | "length") {
  return { type: "finish", finishReason: { unified: finishReason, raw: undefined }, usage: USAGE };
}

function throwUnknownArtifact(): never {
  throw new Error("Unknown artifact: 5");
}

function streamOf(chunks: unknown[], chunkDelayInMs?: number) {
  return { stream: simulateReadableStream({ chunks, chunkDelayInMs }) };
}

async function collect(events: AsyncIterable<WriteEvent>) {
  const collected: WriteEvent[] = [];
  for await (const event of events) {
    collected.push(event);
  }
  return collected;
}

/** The text of each message that a call to the model was given, by role. */
function promptOf(call: number): { role: string; text: string }[] {
  const prompt: { role: string; content: unknown }[] = doStream.mock.calls[call]?.[0]?.prompt ?? [];
  return prompt.map(({ role, content }) => ({
    role,
    text: typeof content === "string" ? content : JSON.stringify(content),
  }));
}

const DOCUMENT_CONTEXT = { ...MOCK_TOOL_CONTEXT, pageType: "DOCUMENT" } as const;

/** A document whose second paragraph has a mention, highlighted text and a link. */
function richDocument() {
  const document = new Y.Doc();
  const start = text("Owned by ");
  const end = text(" first.");
  getBody(document).insert(0, [
    heading(1, "Team offsite"),
    paragraph(
      start,
      mention("user-1", "Maya Thornbury"),
      ". It is ",
      text("really important", { highlight: {} }),
      " to read the ",
      link("https://example.com/doc", "discovery doc"),
      end,
    ),
    paragraph("Bring a laptop."),
  ]);
  openDocument(document);
  return { document, body: getBody(document), start, end };
}

const RICH_PARAGRAPH = {
  paragraph: [
    "Owned by ",
    { name: "mention", attrs: { userId: "user-1", displayName: "Maya Thornbury" }, children: [] },
    ". It is ",
    ["really important", "highlight"],
    " to read the ",
    { name: "link", attrs: { href: "https://example.com/doc" }, children: ["discovery doc"] },
    " first.",
  ],
};

describe("streamTurn", () => {
  let doc: Y.Doc;
  let context: ToolContext;

  beforeEach(() => {
    ({ doc, context } = createToolContext());
  });

  test("streams model text as message events", async () => {
    doStream.mockResolvedValue(streamOf([...textChunks("Hello world"), finishChunk("stop")]));

    const { events, result } = streamTurn(INPUT, context, [], null);

    expect(await collect(events())).toEqual([{ message: "Hello world" }]);
    expect(await result.finishReason).toBe("stop");
  });

  test("sends the instructions and messages to the model", async () => {
    doStream.mockResolvedValue(streamOf([...textChunks("Hi"), finishChunk("stop")]));

    const { events } = streamTurn(INPUT, context, [], null);
    await collect(events());

    expect(doStream).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: [
          expect.objectContaining({ role: "system", content: "Be helpful." }),
          expect.objectContaining({ role: "user", content: [{ type: "text", text: "Hello" }] }),
        ],
      }),
    );
  });

  test("writes block content into the destination tile", async () => {
    const tileId = context.session.createTile(
      buildTextMap({ width: 12, height: 10, coordinates: null }),
    );
    doStream.mockResolvedValue(
      streamOf([...textChunks(">>> 0\nBlock text\n<<<\nDone"), finishChunk("stop")]),
    );

    const { events } = streamTurn(
      INPUT,
      { ...context, resolveArtifactId: () => tileId },
      [tileId],
      null,
    );

    expect(await collect(events())).toEqual([{ message: "Done" }]);
    expect(String(getTile(doc, tileId).get("content"))).toContain("Block text");
  });

  test("executes tool calls and yields references after the message", async () => {
    const artifactIds: string[] = [];
    doStream.mockResolvedValue(
      streamOf([
        ...textChunks("Creating a block"),
        toolCallChunk("create_text", CREATE_TEXT_ARGS),
        finishChunk("tool-calls"),
      ]),
    );

    const { events, result } = streamTurn(INPUT, context, artifactIds, null);
    const collected = await collect(events());

    expect(artifactIds).toEqual([expect.any(String)]);
    expect(collected).toEqual([
      { message: "Creating a block" },
      { reference: { id: artifactIds[0], type: "TEXT" } },
    ]);
    expect(await result.finishReason).toBe("tool-calls");
    expect(await result.responseMessages).toEqual([
      expect.objectContaining({ role: "assistant" }),
      {
        role: "tool",
        content: [
          expect.objectContaining({
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "create_text",
            output: { type: "json", value: { id: "0" } },
          }),
        ],
      },
    ]);
  });

  test("returns a failed tool call to the model instead of failing the turn", async () => {
    doStream.mockResolvedValue(
      streamOf([
        ...textChunks("Styling"),
        toolCallChunk("edit_style", EDIT_STYLE_ARGS),
        finishChunk("tool-calls"),
      ]),
    );
    const { events, result } = streamTurn(
      INPUT,
      { ...context, resolveArtifactId: throwUnknownArtifact },
      [],
      null,
    );

    expect(await collect(events())).toEqual([{ message: "Styling" }]);
    const messages = await result.responseMessages;
    expect(messages).toEqual([
      expect.objectContaining({ role: "assistant" }),
      {
        role: "tool",
        content: [
          expect.objectContaining({
            toolCallId: "call-1",
            output: expect.objectContaining({ type: expect.stringMatching(/^error-/) }),
          }),
        ],
      },
    ]);
    expect(JSON.stringify(messages)).toContain("Unknown artifact: 5");
  });

  test("returns invalid tool input to the model instead of failing the turn", async () => {
    const artifactIds: string[] = [];
    doStream.mockResolvedValue(
      streamOf([
        toolCallChunk("create_text", { ...CREATE_TEXT_ARGS, size: "huge" }),
        finishChunk("tool-calls"),
      ]),
    );

    const { events, result } = streamTurn(INPUT, context, artifactIds, null);

    expect(await collect(events())).toEqual([]);
    expect(artifactIds).toEqual([]);
    expect(JSON.stringify(await result.responseMessages)).toContain(
      "Invalid input for tool create_text",
    );
  });

  test("does not run tools when the step is cut off", async () => {
    const artifactIds: string[] = [];
    doStream.mockResolvedValue(
      streamOf([toolCallChunk("create_text", CREATE_TEXT_ARGS), finishChunk("length")]),
    );

    const { events, result } = streamTurn(INPUT, context, artifactIds, null);

    expect(await collect(events())).toEqual([]);
    expect(artifactIds).toEqual([]);
    expect(await result.finishReason).toBe("length");
  });

  test("ends the turn cleanly when aborted mid-stream", async () => {
    const controller = new AbortController();
    doStream.mockResolvedValue(streamOf([...textChunks("Hello"), finishChunk("stop")], 20));

    const { events } = streamTurn(INPUT, context, [], null, controller.signal);
    const collected: WriteEvent[] = [];
    for await (const event of events()) {
      collected.push(event);
      controller.abort();
    }

    expect(collected).toEqual([{ message: "Hello" }]);
  });

  test("rejects when the stream reports an error", async () => {
    doStream.mockResolvedValue(streamOf([{ type: "error", error: new Error("boom") }]));

    const { events } = streamTurn(INPUT, context, [], null);

    await expect(collect(events())).rejects.toThrow("boom");
  });
});

describe("write", () => {
  test("replays tool results into the next turn", async () => {
    doStream
      .mockResolvedValueOnce(
        streamOf([
          ...textChunks("Creating a block"),
          toolCallChunk("create_text", CREATE_TEXT_ARGS),
          finishChunk("tool-calls"),
        ]),
      )
      .mockResolvedValueOnce(streamOf([...textChunks("Done"), finishChunk("stop")]));

    const collected = await collect(
      write({ pageId: "page-1", sectionId: null, prompt: "Create a block" }, MOCK_TOOL_CONTEXT),
    );

    expect(collected).toEqual([
      { message: "Creating a block" },
      { reference: { id: expect.any(String), type: "TEXT" } },
      { message: "Done" },
    ]);
    expect(doStream).toHaveBeenCalledTimes(2);
    expect(doStream).toHaveBeenLastCalledWith(
      expect.objectContaining({
        prompt: [
          expect.objectContaining({ role: "system" }),
          expect.objectContaining({ role: "user" }),
          expect.objectContaining({ role: "assistant" }),
          expect.objectContaining({ role: "tool" }),
        ],
      }),
    );
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  test("stops after a turn without tool calls", async () => {
    doStream.mockResolvedValue(streamOf([...textChunks("Hi there"), finishChunk("stop")]));

    const collected = await collect(
      write({ pageId: "page-1", sectionId: null, prompt: "Say hi" }, MOCK_TOOL_CONTEXT),
    );

    expect(collected).toEqual([{ message: "Hi there" }]);
    expect(doStream).toHaveBeenCalledTimes(1);
  });

  test("writes text into the body of a document page and offers no text tool", async () => {
    doStream.mockResolvedValueOnce(
      streamOf([...textChunks(">>>+ 0\nIn the body\n<<<"), finishChunk("stop")]),
    );

    const collected = await collect(
      write(
        { pageId: "page-1", sectionId: null, prompt: "Write an intro" },
        { ...MOCK_TOOL_CONTEXT, pageType: "DOCUMENT" },
      ),
    );

    expect(collected).toEqual([]);
    expect(doStream).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: expect.arrayContaining([
          expect.objectContaining({
            role: "system",
            content: expect.stringContaining("There is no tool for creating text"),
          }),
        ]),
        tools: expect.not.arrayContaining([expect.objectContaining({ name: "create_text" })]),
      }),
    );
  });

  test("does not tell a document page to use the text tool that it is not offered", async () => {
    doStream.mockResolvedValueOnce(streamOf([...textChunks("Hi"), finishChunk("stop")]));

    await collect(
      write({ pageId: "page-1", sectionId: null, prompt: "Suggest three goals" }, DOCUMENT_CONTEXT),
    );

    expect(promptOf(0)[0]?.text).not.toContain("create_text");
  });

  test("appends to the body of a document page without creating tiles", async () => {
    const document = new Y.Doc();
    getBody(document).insert(0, [heading(1, "Team offsite"), paragraph("Two days in Lisbon.")]);
    openDocument(document);
    doStream.mockResolvedValueOnce(
      streamOf([
        ...textChunks("Here are some goals.\n>>>+ 0\n## Goals\n\n- Align on the roadmap\n<<<"),
        finishChunk("stop"),
      ]),
    );

    const collected = await collect(
      write({ pageId: "page-1", sectionId: null, prompt: "Suggest three goals" }, DOCUMENT_CONTEXT),
    );

    expect(collected).toEqual([{ message: "Here are some goals." }]);
    expect(outline(getBody(document))).toEqual([
      { name: "heading", attrs: { level: 1 }, children: ["Team offsite"] },
      { paragraph: ["Two days in Lisbon."] },
      { name: "heading", attrs: { level: 2 }, children: ["Goals"] },
      {
        unordered_list: [
          {
            name: "list_item",
            attrs: { checked: false },
            children: [{ paragraph: ["Align on the roadmap"] }],
          },
        ],
      },
    ]);
    expect(document.getMap("tiles").size).toBe(0);
  });

  describe("with text selected in the body of a document page", () => {
    test("shows the model the selected text and how to replace it", async () => {
      const { start, end } = richDocument();
      doStream.mockResolvedValueOnce(streamOf([...textChunks("Hi"), finishChunk("stop")]));

      await collect(
        write(
          {
            pageId: "page-1",
            sectionId: null,
            prompt: "Make this more formal",
            context: { text: "It is really important to read the discovery doc" },
            selection: {
              tileId: "body",
              ...encodeSelection({ from: at(start, 0), to: at(end, 6) }),
            },
          },
          DOCUMENT_CONTEXT,
        ),
      );

      const [system, ...messages] = promptOf(0);
      expect(system?.text).toContain("# Selection");
      expect(system?.text).toContain(">>>@ 0");
      expect(system?.text).toContain("write the replacement as inline text");
      expect(messages.map((message) => message.text).join("\n")).toContain(
        "<selection>\\nOwned by [@Maya Thornbury](mention:user-1). It is <mark>really important</mark> to read the [discovery doc](https://example.com/doc) first\\n</selection>",
      );
    });

    test("replaces only the selected text and leaves the rest of the body as it was", async () => {
      const { body, start, end } = richDocument();
      const second = body.get(1);
      const important = second instanceof Y.XmlElement ? second.get(3) : null;
      if (!(important instanceof Y.XmlText)) {
        throw new Error("Expected the highlighted text");
      }
      doStream.mockResolvedValueOnce(
        streamOf([...textChunks(">>>@ 0\n<mark>essential</mark>\n<<<"), finishChunk("stop")]),
      );

      const collected = await collect(
        write(
          {
            pageId: "page-1",
            sectionId: null,
            prompt: "Use a stronger word",
            selection: {
              tileId: "body",
              ...encodeSelection({ from: at(important, 0), to: at(important, 16) }),
            },
          },
          DOCUMENT_CONTEXT,
        ),
      );

      expect(collected).toEqual([]);
      expect(doStream).toHaveBeenCalledTimes(1);
      expect(start.toString()).toBe("Owned by ");
      expect(end.toString()).toBe(" first.");
      expect(outline(body)).toEqual([
        { name: "heading", attrs: { level: 1 }, children: ["Team offsite"] },
        {
          paragraph: [
            "Owned by ",
            RICH_PARAGRAPH.paragraph[1],
            ". It is ",
            ["essential", "highlight"],
            " to read the ",
            RICH_PARAGRAPH.paragraph[5],
            " first.",
          ],
        },
        { paragraph: ["Bring a laptop."] },
      ]);
    });

    test("writes back the mentions, highlights and links that the replacement keeps", async () => {
      const { document, body, start, end } = richDocument();
      doStream.mockResolvedValueOnce(
        streamOf([
          ...textChunks(
            ">>>@ 0\nThis is owned by [@Maya Thornbury](mention:user-1). Reading the [discovery doc](https://example.com/doc) first is <mark>essential</mark>\n<<<",
          ),
          finishChunk("stop"),
        ]),
      );

      await collect(
        write(
          {
            pageId: "page-1",
            sectionId: null,
            prompt: "Make this more formal",
            selection: {
              tileId: "body",
              ...encodeSelection({ from: at(start, 0), to: at(end, 6) }),
            },
          },
          DOCUMENT_CONTEXT,
        ),
      );

      expect(outline(body)).toEqual([
        { name: "heading", attrs: { level: 1 }, children: ["Team offsite"] },
        {
          paragraph: [
            "This is owned by ",
            RICH_PARAGRAPH.paragraph[1],
            ". Reading the ",
            RICH_PARAGRAPH.paragraph[5],
            [" first is ", ["essential", "highlight"]],
            ".",
          ],
        },
        { paragraph: ["Bring a laptop."] },
      ]);
      expect(document.getMap("tiles").size).toBe(0);
    });

    test("refuses to replace the whole body and has the model write the selection instead", async () => {
      const { body, start, end } = richDocument();
      doStream
        .mockResolvedValueOnce(
          streamOf([
            ...textChunks("Rewriting.\n>>>= 0\n# Team offsite\n\nEverything, rewritten.\n<<<"),
            finishChunk("stop"),
          ]),
        )
        .mockResolvedValueOnce(
          streamOf([...textChunks(">>>@ 0\n<mark>essential</mark>\n<<<"), finishChunk("stop")]),
        );
      const highlighted = body.get(1);
      const important = highlighted instanceof Y.XmlElement ? highlighted.get(3) : null;
      if (!(important instanceof Y.XmlText)) {
        throw new Error("Expected the highlighted text");
      }

      const collected = await collect(
        write(
          {
            pageId: "page-1",
            sectionId: null,
            prompt: "Use a stronger word",
            selection: {
              tileId: "body",
              ...encodeSelection({ from: at(important, 0), to: at(important, 16) }),
            },
          },
          DOCUMENT_CONTEXT,
        ),
      );

      expect(collected).toEqual([{ message: "Rewriting." }]);
      expect(doStream).toHaveBeenCalledTimes(2);
      expect(promptOf(1).at(-1)).toEqual({
        role: "user",
        text: expect.stringContaining('\\">>>= 0\\" is not available while text is selected'),
      });
      expect(start.toString()).toBe("Owned by ");
      expect(end.toString()).toBe(" first.");
      expect(outline(body)).toEqual([
        { name: "heading", attrs: { level: 1 }, children: ["Team offsite"] },
        {
          paragraph: [
            "Owned by ",
            RICH_PARAGRAPH.paragraph[1],
            ". It is ",
            ["essential", "highlight"],
            " to read the ",
            RICH_PARAGRAPH.paragraph[5],
            " first.",
          ],
        },
        { paragraph: ["Bring a laptop."] },
      ]);
    });

    test("leaves the body unchanged when the model keeps trying to replace it", async () => {
      const { body, start, end } = richDocument();
      doStream.mockImplementation(async () =>
        streamOf([...textChunks(">>>= 0\nEverything, rewritten.\n<<<"), finishChunk("stop")]),
      );

      const collected = await collect(
        write(
          {
            pageId: "page-1",
            sectionId: null,
            prompt: "Make this more formal",
            selection: {
              tileId: "body",
              ...encodeSelection({ from: at(start, 0), to: at(end, 6) }),
            },
          },
          DOCUMENT_CONTEXT,
        ),
      );

      expect(collected).toEqual([]);
      expect(doStream).toHaveBeenCalledTimes(2);
      expect(outline(body)).toEqual([
        { name: "heading", attrs: { level: 1 }, children: ["Team offsite"] },
        RICH_PARAGRAPH,
        { paragraph: ["Bring a laptop."] },
      ]);
    });

    test("still replaces the whole body when no text is selected", async () => {
      const { body } = richDocument();
      doStream.mockResolvedValueOnce(
        streamOf([...textChunks(">>>= 0\nEverything, rewritten.\n<<<"), finishChunk("stop")]),
      );

      await collect(
        write(
          { pageId: "page-1", sectionId: null, prompt: "Rewrite the whole document" },
          DOCUMENT_CONTEXT,
        ),
      );

      expect(doStream).toHaveBeenCalledTimes(1);
      expect(outline(body)).toEqual([{ paragraph: ["Everything, rewritten."] }]);
    });

    test("inserts at a cursor without replacing anything", async () => {
      const { body, end } = richDocument();
      doStream.mockResolvedValueOnce(
        streamOf([...textChunks(">>>@ 0\n Then reply.\n<<<"), finishChunk("stop")]),
      );

      await collect(
        write(
          {
            pageId: "page-1",
            sectionId: null,
            prompt: "Continue",
            selection: { tileId: "body", ...encodeSelection({ from: at(end, 7), to: at(end, 7) }) },
          },
          DOCUMENT_CONTEXT,
        ),
      );

      expect(promptOf(0)[0]?.text).toContain("# Cursor");
      expect(outline(body)).toEqual([
        { name: "heading", attrs: { level: 1 }, children: ["Team offsite"] },
        { paragraph: [...RICH_PARAGRAPH.paragraph.slice(0, 6), " first. Then reply."] },
        { paragraph: ["Bring a laptop."] },
      ]);
    });

    test("writes a mention of someone the document does not mention as text", async () => {
      const { body, end } = richDocument();
      doStream.mockResolvedValueOnce(
        streamOf([
          ...textChunks(
            ">>>@ 0\n Ask [@Sam Reyes](mention:user-9) or [@Maya](mention:user-1).\n<<<",
          ),
          finishChunk("stop"),
        ]),
      );

      await collect(
        write(
          {
            pageId: "page-1",
            sectionId: null,
            prompt: "Continue",
            selection: { tileId: "body", ...encodeSelection({ from: at(end, 7), to: at(end, 7) }) },
          },
          DOCUMENT_CONTEXT,
        ),
      );

      expect(outline(body.get(1))).toEqual({
        paragraph: [
          ...RICH_PARAGRAPH.paragraph.slice(0, 6),
          " first. Ask @Sam Reyes or ",
          RICH_PARAGRAPH.paragraph[1],
          ".",
        ],
      });
    });
  });

  describe("with a date in the selected text", () => {
    const STORED = { value: "2026-11-17T08:00:00.000Z", time: false, theme: "pill" };

    function datedDocument() {
      const document = new Y.Doc();
      const start = text("The kickoff is on ");
      const end = text(" in Lisbon.");
      getBody(document).insert(0, [paragraph(start, element("date", STORED), end)]);
      openDocument(document);
      return { body: getBody(document), start, end };
    }

    test("writes a date that the replacement keeps as it was stored", async () => {
      const { body, start, end } = datedDocument();
      doStream.mockResolvedValueOnce(
        streamOf([
          ...textChunks(">>>@ 0\nWe kick off on [2026-11-17](date:2026-11-17) in Lisbon\n<<<"),
          finishChunk("stop"),
        ]),
      );

      await collect(
        write(
          {
            pageId: "page-1",
            sectionId: null,
            prompt: "Make this friendlier",
            selection: {
              tileId: "body",
              ...encodeSelection({ from: at(start, 0), to: at(end, 10) }),
            },
          },
          DOCUMENT_CONTEXT,
        ),
      );

      expect(
        promptOf(0)
          .map((message) => message.text)
          .join("\n"),
      ).toContain("The kickoff is on [2026-11-17](date:2026-11-17) in Lisbon");
      expect(outline(body)).toEqual([
        {
          paragraph: [
            "We kick off on ",
            { name: "date", attrs: STORED, children: [] },
            " in Lisbon",
            ".",
          ],
        },
      ]);
    });

    test("writes a date that the document does not have as text", async () => {
      const { body, end } = datedDocument();
      doStream.mockResolvedValueOnce(
        streamOf([
          ...textChunks(">>>@ 0\n We wrap up on [2026-11-19](date:2026-11-19).\n<<<"),
          finishChunk("stop"),
        ]),
      );

      await collect(
        write(
          {
            pageId: "page-1",
            sectionId: null,
            prompt: "Continue",
            selection: {
              tileId: "body",
              ...encodeSelection({ from: at(end, 11), to: at(end, 11) }),
            },
          },
          DOCUMENT_CONTEXT,
        ),
      );

      expect(outline(body)).toEqual([
        {
          paragraph: [
            "The kickoff is on ",
            { name: "date", attrs: STORED, children: [] },
            " in Lisbon. We wrap up on 2026-11-19.",
          ],
        },
      ]);
    });
  });

  describe("with text selected in a text tile", () => {
    test("replaces only the selected text of the tile", async () => {
      const document = new Y.Doc();
      const tile = placeTile(document.getMap<Y.Map<unknown>>("tiles"), "tile-1", buildTextMap({}));
      const content = tile.get("content");
      if (!(content instanceof Y.XmlFragment)) {
        throw new Error("Expected a content fragment");
      }
      const node = text("Pack a warm jacket for the evenings.");
      content.insert(0, [heading(2, "Packing"), paragraph(node)]);
      openDocument(document);
      doStream
        .mockResolvedValueOnce(
          streamOf([...textChunks(">>>= 0\nPack a cosy jacket.\n<<<"), finishChunk("stop")]),
        )
        .mockResolvedValueOnce(streamOf([...textChunks(">>>@ 0\ncosy\n<<<"), finishChunk("stop")]));

      await collect(
        write(
          {
            pageId: "page-1",
            sectionId: null,
            prompt: "Use a friendlier word",
            selection: {
              tileId: "tile-1",
              ...encodeSelection({ from: at(node, 7), to: at(node, 11) }),
            },
          },
          MOCK_TOOL_CONTEXT,
        ),
      );

      expect(
        promptOf(0)
          .map((message) => message.text)
          .join("\n"),
      ).toContain("<selection>\\nwarm\\n</selection>");
      expect(outline(content)).toEqual([
        { name: "heading", attrs: { level: 2 }, children: ["Packing"] },
        { paragraph: ["Pack a cosy jacket for the evenings."] },
      ]);
    });
  });
});

describe("buildInput", () => {
  const OPTIONS = { prompt: "Rewrite this", contextTiles: [], pageType: "DOCUMENT" as const };

  test("ends with the user's prompt", () => {
    const { messages } = buildInput({ ...OPTIONS, selectionRef: null });

    expect(messages).toEqual([{ role: "user", content: "Rewrite this" }]);
  });

  test("labels the selected text, ahead of the prompt", () => {
    const { instructions, messages } = buildInput({
      ...OPTIONS,
      selectionRef: 0,
      selected: { markdown: "**really** important", inline: true },
      contextText: "really important",
    });

    expect(instructions).toContain("# Selection");
    expect(messages).toEqual([
      {
        role: "user",
        content:
          "The user has selected this text in block 0:\n\n<selection>\n**really** important\n</selection>",
      },
      { role: "user", content: "Rewrite this" },
    ]);
  });

  test("labels the client's text when the selection could not be read from the document", () => {
    const { instructions, messages } = buildInput({
      ...OPTIONS,
      selectionRef: null,
      contextText: "really important",
    });

    expect(instructions).not.toContain("# Selection");
    expect(messages[0]).toEqual({
      role: "user",
      content: "The user has selected this text:\n\n<selection>\nreally important\n</selection>",
    });
  });

  test("gives cursor instructions when nothing is selected", () => {
    const { instructions, messages } = buildInput({ ...OPTIONS, selectionRef: 0, selected: null });

    expect(instructions).toContain("# Cursor");
    expect(messages).toHaveLength(1);
  });
});
