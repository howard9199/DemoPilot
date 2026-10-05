// Tool definitions that do not depend on an agent SDK: a name, a description, a
// zod parameter shape and a handler. src/agents/ turns them into Claude MCP
// servers or OpenAI function tools, so prompts and skills use the same names on both.
import { z } from "zod";

export type ToolText = { content: { type: "text"; text: string }[]; isError?: boolean };
export type ToolDef = {
  name: string;
  description: string;
  shape: z.ZodRawShape;
  handler: (args: Record<string, unknown>) => Promise<ToolText>;
};
export type ToolServer = { name: string; version: string; tools: ToolDef[] };

export function tool<S extends z.ZodRawShape>(
  name: string,
  description: string,
  shape: S,
  handler: (args: z.infer<z.ZodObject<S>>) => Promise<ToolText>,
): ToolDef {
  return { name, description, shape, handler: handler as ToolDef["handler"] };
}

export const toolServer = (s: ToolServer): ToolServer => s;
