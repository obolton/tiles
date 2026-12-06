import { z } from "zod";
import { Layout } from "doc/types/enums";
import { buildSectionMap } from "doc/tiles/section";
import { SizeSchema, getDimensions } from "./schema";
import type { FunctionToolOptions, TileResult, ToolContext } from "./types";

const CreateSectionSchema = z.strictObject({
  size: SizeSchema,
  layout: z.enum(Layout).meta({
    description:
      "Layout type: GRID (default), HORIZONTAL (side-by-side scrollable), VERTICAL (stacked), or FREEFORM (free positioning)",
  }),
});

async function createSectionTile(
  args: z.infer<typeof CreateSectionSchema>,
  { session }: ToolContext,
): Promise<TileResult> {
  const { size, layout } = args;
  const map = buildSectionMap({ layout, ...getDimensions(size) });
  const tileId = session.createTile(map);
  return { tileId, type: "SECTION" };
}

export const CREATE_SECTION_TOOL: FunctionToolOptions<typeof CreateSectionSchema> = {
  name: "create_section",
  description:
    "Creates a section: a container that lays out other tiles together. After creating a section, pass its ID as the parentId parameter of other tools to add content inside it. A section is not needed in order to write text.",
  schema: CreateSectionSchema,
  function: createSectionTile,
};
