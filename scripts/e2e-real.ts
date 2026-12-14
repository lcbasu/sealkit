/**
 * Real end-to-end run against Terminal 3 TESTNET, through the built MCP server
 * over stdio, exactly as Claude Code or Codex would drive it.
 *
 *   npm run e2e:real                       # flight template (needs DUFFEL_API_KEY)
 *   npm run e2e:real -- --template vault   # vault template (no vendor key)
 *   npm run e2e:real -- --fund 300         # top the agent up again on a re-run
 *
 * Reads T3N_API_KEY (and DUFFEL_API_KEY, SEALKIT_TRACTION_URL) from this repo's
 * git-ignored .env or the environment. Spends testnet credits only: about one
 * contract registration, storage, a handful of calls, and the agent funding.
 * The project lives in .sealkit-e2e/<template> (git-ignored) so a re-run reuses
 * the same contract and agent instead of creating new ones.
 */
import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const template = flag("--template") ?? "flight";
if (template !== "flight" && template !== "vault") throw new Error("--template must be flight or vault");
const refund = flag("--fund");
const registerVersion = flag("--register-version");

if (!process.env.T3N_API_KEY) {
  console.error("T3N_API_KEY is not set. Claim a key at https://www.terminal3.io/claim-page and put T3N_API_KEY=... in this repo's .env (never in a chat).");
  process.exit(2);
}
if (template === "flight" && !process.env.DUFFEL_API_KEY) {
  console.error("DUFFEL_API_KEY is not set. Add a Duffel test token (duffel_test_...) to .env, or run: npm run e2e:real -- --template vault");
  process.exit(2);
}

const root = resolve(import.meta.dirname, "..");
const projectDir = join(root, ".sealkit-e2e", template);
await mkdir(join(root, ".sealkit-e2e"), { recursive: true });

const env: Record<string, string> = {};
for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, "dist", "index.js")], env, stderr: "inherit" });
const client = new Client({ name: "sealkit-e2e-real", version: "0.1.0" });
await client.connect(transport);

async function step(name: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const started = Date.now();
  const res = await client.callTool({ name, arguments: input });
  const text = (res.content as { type: string; text: string }[])[0]?.text ?? "{}";
  const body = JSON.parse(text) as Record<string, unknown>;
  console.log(`\n=== ${name} (${String(Date.now() - started)} ms)${res.isError === true ? " FAILED" : ""}`);
  console.log(text.length > 4000 ? `${text.slice(0, 4000)}\n…` : text);
  if (res.isError === true) {
    await client.close();
    process.exit(1);
  }
  return body;
}

const goal = template === "flight" ? "an agent that books a flight for my customer without seeing their passport" : "an agent that checks a customer's KYC, age and income without seeing the data";
await step("sealkit_plan", { goal });
const account = (await step("sealkit_check_account", { projectDir })) as { account?: { credits: number } | null };
// Estimates, not measured: Terminal 3 docs put the Private Doc Scanner vault setup at about 1,100 credits,
// say flight registration costs about what the walkthrough vault did, and the flight agent needs 300.
if ((account.account?.credits ?? 0) < (template === "flight" ? 1500 : 1200)) {
  console.error("\nWarning: your balance may be too low for a full run (estimate: flight about 1,500 credits incl. 300 for the agent; vault about 1,200). Continuing.");
}
await step("sealkit_scaffold", { template, projectDir });
await step("sealkit_build", { projectDir });
const agent = (await step("sealkit_setup_agent", { projectDir })) as { agent: { status: string } };
await step("sealkit_register", { projectDir, ...(registerVersion !== undefined && { version: registerVersion }) });
if (template === "flight") await step("sealkit_seal_secret", { projectDir });
await step("sealkit_grant", { projectDir });
// Initial funding is the template's measured top-up size; afterwards sealkit_test_call keeps the agent above its floor itself.
const credits = refund !== undefined ? Number(refund) : agent.agent.status === "created" ? (template === "flight" ? 300 : 125) : 0;
if (credits > 0) await step("sealkit_fund_agent", { projectDir, credits });
await step("sealkit_test_call", { projectDir });
await step("sealkit_activity_log", { projectDir, limit: 10 });
await step("sealkit_traction", { projectDir, publish: Boolean(process.env.SEALKIT_TRACTION_URL) });
await client.close();
const m = JSON.parse(await readFile(join(projectDir, ".sealkit.json"), "utf8")) as { spend?: { step: string; charged: number; transfer?: number; failed?: boolean; at: string }[]; agentLedger?: unknown };
console.log("\nMeasured costs this project (credits, balance before minus after each step):");
for (const e of m.spend ?? []) console.log(`  ${e.at}  ${e.step.padEnd(22)} ${(e.charged / 1e6).toFixed(6)}${e.transfer === undefined ? "" : `  (+ ${String(e.transfer / 1e6)} moved to agent)`}${e.failed === true ? "  FAILED" : ""}`);
console.log("Agent ledger:", JSON.stringify(m.agentLedger));
console.log(`\nE2E passed on Terminal 3 testnet. Project: ${projectDir}`);
