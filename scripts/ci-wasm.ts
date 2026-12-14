// CI: drive the built MCP server over stdio to scaffold each template from its
// pinned Terminal 3 commit and build it to wasm32-wasip2. Makes no Terminal 3 call.
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = join(import.meta.dirname, "..");
const client = new Client({ name: "ci-wasm", version: "1" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(root, "dist", "index.js")], stderr: "inherit" }));
const base = await mkdtemp(join(tmpdir(), "sealkit-ci-"));
let failed = false;
for (const template of ["flight", "vault"]) {
  const projectDir = join(base, template);
  const steps: [string, Record<string, unknown>][] = [
    ["sealkit_scaffold", { template, projectDir }],
    ["sealkit_build", { projectDir }],
  ];
  for (const [name, args] of steps) {
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content as { text: string }[])[0]?.text ?? "";
    console.log(`${template} ${name}: ${res.isError === true ? "FAILED" : "ok"}\n${text}`);
    if (res.isError === true) failed = true;
  }
}
await client.close();
process.exit(failed ? 1 : 0);
