import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ToolContext, type ToolDeps } from "./context.js";
import { SealkitError, errorMessage, isSealkitError } from "./errors.js";
import { checkAccountTool } from "./tools/account.js";
import { fundAgentTool, setupAgentTool } from "./tools/agent.js";
import { buildTool } from "./tools/build.js";
import { activityLogTool, testCallTool } from "./tools/calls.js";
import { grantTool, registerTool, sealSecretTool } from "./tools/contract.js";
import { planTool } from "./tools/plan.js";
import { scaffoldTool } from "./tools/scaffold.js";
import { tractionTool } from "./tools/traction.js";
import type { AnyToolDef } from "./tools/types.js";

export const VERSION = "0.1.1";

// Order is the order a coding agent should call them in.
export const TOOLS: readonly AnyToolDef[] = [
  planTool,
  checkAccountTool,
  scaffoldTool,
  buildTool,
  setupAgentTool,
  registerTool,
  sealSecretTool,
  grantTool,
  fundAgentTool,
  testCallTool,
  activityLogTool,
  tractionTool,
];

export interface ToolResult {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  isError?: boolean;
}

/** Run one tool: redact everything that leaves, and turn any failure into a typed, readable error result. */
export async function runTool(def: AnyToolDef, args: unknown, ctx: ToolContext): Promise<ToolResult> {
  try {
    const out = await def.handler(args as never, ctx);
    return { content: [{ type: "text", text: ctx.redactor.redact(JSON.stringify(out, null, 2)) }] };
  } catch (err) {
    const e = isSealkitError(err) ? err : new SealkitError("T3_RPC", errorMessage(err), "Unexpected error. Run the step again; if it repeats, open an issue at https://github.com/lcbasu/sealkit/issues.");
    if (e.code === "T3_AUTH") ctx.dropSessions();
    return { content: [{ type: "text", text: ctx.redactor.redact(JSON.stringify({ error: e.toJSON() }, null, 2)) }], isError: true };
  }
}

export function createServer(deps: ToolDeps): { server: McpServer; ctx: ToolContext } {
  const ctx = new ToolContext(deps);
  const server = new McpServer(
    { name: "sealkit", version: VERSION },
    {
      instructions:
        "Sealkit ships a private-data agent on Terminal 3 testnet. Call sealkit_plan first, then follow its steps in order. Keys live only in the project's .env: never ask the developer to paste a key into the chat, and never put real personal data in a tool input.",
    },
  );
  for (const def of TOOLS) {
    server.registerTool(
      def.name,
      { title: def.title, description: def.description, inputSchema: def.input, annotations: { title: def.title, ...def.annotations } },
      (args: unknown) => runTool(def, args, ctx),
    );
  }
  return { server, ctx };
}
