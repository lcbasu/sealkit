import type { z } from "zod";
import type { ToolContext } from "../context.js";

export interface ToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface ToolDef<S extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  title: string;
  description: string;
  input: S;
  annotations: ToolAnnotations;
  handler: (args: z.infer<z.ZodObject<S>>, ctx: ToolContext) => Promise<Record<string, unknown>>;
}

/** A tool with its argument type erased, for registries. Arguments are validated by the MCP SDK against `input` first. */
export interface AnyToolDef {
  name: string;
  title: string;
  description: string;
  input: z.ZodRawShape;
  annotations: ToolAnnotations;
  handler: (args: never, ctx: ToolContext) => Promise<Record<string, unknown>>;
}

export function defineTool<S extends z.ZodRawShape>(def: ToolDef<S>): ToolDef<S> {
  return def;
}

/** Render base units (1 credit = 1,000,000) as a credit figure. */
export function credits(baseUnits: number): number {
  return Math.round((baseUnits / 1_000_000) * 1e6) / 1e6;
}

export { shortDid } from "../traction-schema.js";
