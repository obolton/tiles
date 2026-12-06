import { streamText, type ModelMessage, type TextStreamPart, type ToolSet } from "ai";
import { TEXT_PROVIDER_OPTIONS } from "@/ai/constants";
import { TEXT_MODEL } from "@/ai/models";
import { transformMarkdown } from "@/utils/markdown";
import { generateImageFromPrompt } from "@/ai/tools/images";
import { createTools } from "@/ai/tools/tools";
import { resolveTileContents, type TileContent } from "@/ai/tileContent";
import { buildContextIds, formatTileContext } from "@/ai/context/format";
import { buildInstructions, replaceRefused, selectionMessage } from "@/ai/prompt";
import {
  getKnownInlineNodes,
  getSelectedText,
  type KnownInlineNodes,
  type SelectedText,
} from "@/ai/selection";
import { hocuspocus } from "@/collaboration/instance";
import { docName } from "@/collaboration/server";
import { DocWriter } from "@/collaboration/DocWriter";
import { BODY_ID, getBody } from "doc/body";
import { isInlineNode } from "doc/richText/events";
import { decodeSelection, type SelectionRange } from "doc/richText/selection";
import type { YXmlStreamWriter } from "doc/richText/writer";
import type { RichTextBlock, RichTextContent, RichTextFormat } from "doc/richText/events";
import type { GenerateImageSchema, WriteSchema } from "./schema";
import type { PageType } from "@/types/pages";
import type { ToolContext } from "@/ai/tools/types";
import type { TileType } from "doc/types/enums";
import type { AuthenticatedPageProcedureContext } from "@/utils/middleware";

export type MessageEvent = string | RichTextFormat | RichTextBlock;

export interface Message {
  message: MessageEvent;
}

export interface Reference {
  id: string;
  type: TileType;
}

export type WriteEvent = Message | { reference: Reference };

interface Turn {
  events: () => AsyncGenerator<WriteEvent>;
  result: ReturnType<typeof streamText<ToolSet>>;
  /** What to tell the model about the writes that were refused, once the events have been read. */
  corrections: string[];
}

export interface SelectionAnchor {
  tileId: string;
  range: SelectionRange;
  /** The selected text, which the response replaces, or null at a cursor. */
  selected?: SelectedText | null;
}

function resolveSelection(selection: WriteSchema["selection"]): SelectionAnchor | null {
  if (!selection) {
    return null;
  }
  const range = decodeSelection(selection);
  return range ? { tileId: selection.tileId, range } : null;
}

const MAX_TURNS = 12;

export async function generateImage({ prompt }: GenerateImageSchema) {
  return generateImageFromPrompt(prompt);
}

interface InputOptions {
  prompt: string;
  contextText?: string;
  contextTiles: TileContent[];
  history?: WriteSchema["history"];
  selectionRef: number | null;
  selected?: SelectedText | null;
  pageType: PageType;
}

export interface ModelInput {
  instructions: string;
  messages: ModelMessage[];
}

/**
 * Assembles the model input: system instructions (with those for a request made at a selection),
 * referenced tile content, the selected text, chat history and the user's prompt.
 */
export function buildInput({
  prompt,
  contextText,
  contextTiles,
  history,
  selectionRef,
  selected = null,
  pageType,
}: InputOptions): ModelInput {
  const instructions = buildInstructions(
    pageType,
    selectionRef === null
      ? null
      : { ref: selectionRef, replaces: selected !== null, inline: selected?.inline ?? false },
  );

  const messages: ModelMessage[] = [];

  const tileContext = formatTileContext(contextTiles);
  if (tileContext) {
    messages.push({ role: "user", content: tileContext });
  }

  // The client's plain text stands in for a selection that could not be read from the document
  const selection = selected?.markdown ?? contextText;
  if (selection) {
    messages.push({ role: "user", content: selectionMessage(selection, selectionRef) });
  }

  messages.push(...(history ?? []));
  messages.push({ role: "user", content: prompt });

  return { instructions, messages };
}

/**
 * The artifact id of the selection's tile, registering it as a reference if it
 * is not already in context.
 */
function resolveSelectionRef(anchor: SelectionAnchor, artifactIds: string[]): number {
  const index = artifactIds.indexOf(anchor.tileId);
  if (index !== -1) {
    return index;
  }
  artifactIds.push(anchor.tileId);
  return artifactIds.length - 1;
}

export async function* write(
  { pageId, sectionId, prompt, context, selection, history }: WriteSchema,
  ctx: AuthenticatedPageProcedureContext,
  signal?: AbortSignal,
): AsyncIterable<WriteEvent> {
  const resolved = resolveSelection(selection);

  const connection = await hocuspocus.openDirectConnection(docName(pageId), {
    userId: ctx.userId,
    sessionId: ctx.sessionId,
    pageId,
  });

  try {
    const document = connection.document;
    if (!document) {
      throw new Error(`Failed to open page document: ${pageId}`);
    }

    // A document's body is always in context, so the model sees the whole document
    const body = ctx.pageType === "DOCUMENT" ? getBody(document) : null;
    const contextIds = new Set(body ? [BODY_ID] : []);
    for (const id of context?.tileIds ?? []) {
      contextIds.add(id);
    }
    if (resolved) {
      contextIds.add(resolved.tileId);
    }
    const contextTiles = resolveTileContents(document, [...contextIds], body);
    const artifactIds = buildContextIds(contextTiles);

    const anchor = resolved && {
      ...resolved,
      selected: getSelectedText(document, resolved.tileId, resolved.range),
    };
    const selectionRef = anchor ? resolveSelectionRef(anchor, artifactIds) : null;
    const input = buildInput({
      prompt,
      contextText: context?.text,
      contextTiles,
      history,
      selectionRef,
      selected: anchor?.selected,
      pageType: ctx.pageType,
    });

    const toolContext: ToolContext = {
      ...ctx,
      pageId,
      sectionId,
      session: new DocWriter(document, {
        body,
        insertAt: anchor?.tileId === BODY_ID ? anchor.range.from : undefined,
      }),
      resolveArtifactId: (id: number) => {
        const artifactId = artifactIds[id];
        if (!artifactId) {
          throw new Error(`Unknown artifact: ${id}`);
        }
        return artifactId;
      },
    };

    const known = getKnownInlineNodes(document);
    let turn = 0;
    let corrected = false;

    // oxlint-disable-next-line no-unmodified-loop-condition
    while (turn < MAX_TURNS && !signal?.aborted) {
      const { events, result, corrections } = streamTurn(
        input,
        toolContext,
        artifactIds,
        anchor,
        signal,
        known,
      );
      yield* events();
      // Result promises reject once the signal has aborted, so check it first.
      if (signal?.aborted) {
        break;
      }
      // A refused write is explained to the model once, so that it can write what was asked for
      const retry = corrections.length > 0 && !corrected;
      if ((await result.finishReason) !== "tool-calls" && !retry) {
        break;
      }
      input.messages.push(...(await result.responseMessages));
      if (retry) {
        input.messages.push({ role: "user", content: corrections.join("\n") });
        corrected = true;
      }
      turn++;
    }
  } finally {
    await connection.disconnect();
  }
}

/** A mention, date or dropdown that the document does not already have is written as plain text. */
function resolveInlineNodes(event: RichTextContent, known: KnownInlineNodes): RichTextContent {
  if (typeof event === "string" || !("type" in event)) {
    return event;
  }
  if (event.type === "mention") {
    const displayName = known.mentions.get(event.userId);
    return displayName === undefined ? `@${event.displayName}` : { ...event, displayName };
  }
  if (event.type === "date") {
    // The stored value is an instant, which only the document has
    const date = known.dates.get(event.value);
    return date ? { type: "date", ...date } : event.value;
  }
  if (event.type === "dropdown" && !known.dropdownTypes.has(event.dropdownType)) {
    return event.value;
  }
  return event;
}

/** Chat messages are plain rich text, without the inline nodes of a document. */
function toMessage(event: RichTextContent): MessageEvent {
  if (typeof event === "string" || !("type" in event) || !isInlineNode(event)) {
    return event;
  }
  return event.type === "mention" ? `@${event.displayName}` : event.value;
}

const NO_INLINE_NODES: KnownInlineNodes = {
  mentions: new Map(),
  dates: new Map(),
  dropdownTypes: new Set(),
};

export function streamTurn(
  { instructions, messages }: ModelInput,
  toolContext: ToolContext,
  artifactIds: string[],
  anchor: SelectionAnchor | null,
  signal?: AbortSignal,
  known: KnownInlineNodes = NO_INLINE_NODES,
): Turn {
  const references: Reference[] = [];
  const corrections: string[] = [];

  const tools = createTools(toolContext, ({ tileId, type }) => {
    const existing = artifactIds.indexOf(tileId);
    if (existing !== -1) {
      return String(existing);
    }
    const id = String(artifactIds.length);
    artifactIds.push(tileId);
    if (tileId !== BODY_ID) {
      references.push({ id: tileId, type });
    }
    return id;
  });

  const result = streamText({
    model: TEXT_MODEL,
    instructions,
    messages,
    tools,
    toolCallConcurrency: 1,
    reasoning: "medium",
    providerOptions: TEXT_PROVIDER_OPTIONS,
    abortSignal: signal,
    // Errors surface as `error` stream parts and are rethrown below.
    onError: () => {},
  });

  const text = result.stream
    .pipeThrough(
      new TransformStream<TextStreamPart<ToolSet>, string>({
        transform(part, controller) {
          switch (part.type) {
            case "text-delta":
              controller.enqueue(part.text);
              break;
            case "error":
              controller.error(part.error);
              break;
          }
        },
      }),
    )
    .pipeThrough(transformMarkdown());

  async function* events() {
    let writer: YXmlStreamWriter | null = null;
    let refused = false;

    for await (const textEvent of text) {
      if (typeof textEvent === "object" && "destination" in textEvent) {
        writer = null;
        refused = false;
        if (textEvent.destination !== null) {
          const tileId = toolContext.resolveArtifactId(textEvent.destination);
          const mode = textEvent.mode ?? "insert";
          const selection = tileId === anchor?.tileId ? anchor : null;
          if (mode === "replace" && selection?.selected) {
            // Replacing the whole block would discard everything outside the selection
            refused = true;
            corrections.push(replaceRefused(textEvent.destination));
          } else {
            const range = mode === "selection" ? selection?.range : undefined;
            writer = toolContext.session.streamText(tileId, mode, range);
          }
        }
      } else if (writer) {
        writer.apply(resolveInlineNodes(textEvent, known));
      } else if (!refused) {
        yield { message: toMessage(textEvent) };
      }
    }
    for (const reference of references) {
      yield { reference };
    }
  }

  return { events, result, corrections };
}
