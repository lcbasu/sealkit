import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createServer, runTool, TOOLS, VERSION } from "../src/server.js";
import type { AnyToolDef } from "../src/tools/types.js";
import { API_KEY, FakeRunner, FakeT3, tmp } from "./helpers.js";

async function connect(env: Record<string, string> = {}) {
  const { server, ctx } = createServer({
    gateway: new FakeT3(),
    runner: new FakeRunner(),
    fetch: () => Promise.reject(new Error("offline")),
    now: () => new Date("2026-12-14T10:00:00Z"),
    env,
    sleep: () => Promise.resolve(),
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, ctx };
}

describe("MCP server", () => {
  it("lists every tool with its schema and annotations", async () => {
    const { client } = await connect();
    expect(client.getServerVersion()).toMatchObject({ name: "sealkit", version: VERSION });
    expect(client.getInstructions()).toContain("sealkit_plan");
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name));
    for (const t of tools) {
      expect(t.description!.length).toBeGreaterThan(40);
      expect(t.inputSchema.type).toBe("object");
      expect(t.annotations?.title).toBeTruthy();
    }
    // No tool takes a key as an argument.
    for (const t of tools) expect(JSON.stringify(t.inputSchema)).not.toMatch(/api_?key|token|secret_value|password/i);
  });

  it("calls a tool end to end and validates input", async () => {
    const { client } = await connect({ T3N_API_KEY: API_KEY });
    const plan = await client.callTool({ name: "sealkit_plan", arguments: { goal: "book a flight" } });
    expect(JSON.parse((plan.content as { text: string }[])[0]!.text)).toMatchObject({ template: "flight" });
    const bad = await client.callTool({ name: "sealkit_check_account", arguments: { projectDir: "relative/path" } });
    expect(bad.isError).toBe(true);
    const acct = await client.callTool({ name: "sealkit_check_account", arguments: { projectDir: await tmp() } });
    const text = (acct.content as { text: string }[])[0]!.text;
    expect(text).not.toContain(API_KEY);
    expect(JSON.parse(text)).toMatchObject({ network: "testnet" });
  });

  it("turns an unexpected throw into a typed, redacted error", async () => {
    const { ctx } = await connect();
    ctx.redactor.add("leaky-secret-value");
    const def: AnyToolDef = { ...TOOLS[0]!, handler: () => Promise.reject(new Error("failed with leaky-secret-value")) };
    const res = await runTool(def, {}, ctx);
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain("[redacted]");
    expect(res.content[0]!.text).not.toContain("leaky-secret-value");
  });
});
