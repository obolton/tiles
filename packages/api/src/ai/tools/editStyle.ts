import { z } from "zod";
import { CommonTileSchema, CoordinatesSchema, IdSchema } from "./schema";
import { readableTextColor } from "@/utils/colors";
import type { FunctionToolOptions, ToolContext } from "./types";

const EditStyleSchema = z.strictObject({
  id: IdSchema.meta({
    description: "The ID of the tile to style",
  }),
  ...CommonTileSchema,
  coordinates: CoordinatesSchema,
});

async function editStyle(
  args: z.infer<typeof EditStyleSchema>,
  { session, resolveArtifactId }: ToolContext,
) {
  const { id, ...fields } = args;
  const tileId = resolveArtifactId(id);
  const changes: Record<string, unknown> = Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== null),
  );

  // Text would keep the color of the page's theme, which may not be readable on the background
  if (fields.background && !fields.textColor && !session.getProperty(tileId, "textColor")) {
    const { background } = fields;
    const colors =
      background.type === "color" ? [background.color] : [background.colorA, background.colorB];
    const textColor = readableTextColor(colors);
    if (textColor) {
      changes.textColor = textColor;
    }
  }

  session.setProperties(tileId, changes);
}

export const EDIT_STYLE_TOOL: FunctionToolOptions<typeof EditStyleSchema> = {
  name: "edit_style",
  description:
    "Update the visual styling of a tile (background, colors, animation, frame). Does not change content.",
  schema: EditStyleSchema,
  function: editStyle,
};
