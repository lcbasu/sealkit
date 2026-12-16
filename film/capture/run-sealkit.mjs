// Real Sealkit run for the film: spawns the PUBLISHED package (npx -y sealkit-mcp@0.1.1) over MCP stdio,
// exactly as Claude Code would, and records every tool call with its real result and timing.
//   node capture/run-sealkit.mjs check            # free: tools/list + sealkit_check_account only
//   node capture/run-sealkit.mjs run <projectDir>  # full flight run on Terminal 3 TESTNET (testnet credits only)
// Keys come from ../.env or the environment and are passed to the server's environment, never printed.
// Output: capture/run.jsonl (one line per call). Aborts before writing if any key value appears in a result.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const here = path.dirname(new URL(import.meta.url).pathname);
const [mode = "check", dirArg] = process.argv.slice(2);
const envFile = path.resolve(here, "../../.env");
const fileEnv = {};
if (existsSync(envFile)) for (const l of readFileSync(envFile, "utf8").split("\n")) { const m = l.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/); if (m) fileEnv[m[1]] = m[2].trim(); }
const env = { ...process.env, ...fileEnv };
const secrets = Object.entries(env).filter(([k, v]) => /(_API_KEY|_TOKEN|_SECRET)$/.test(k) && v && v.length > 8).map(([, v]) => v);
const projectDir = dirArg ? path.resolve(dirArg.replace(/^~/, process.env.HOME)) : path.resolve(here, "../../.sealkit-e2e/flight");

const transport = new StdioClientTransport({ command: "npx", args: ["-y", "sealkit-mcp@0.1.1"], env, cwd: process.env.HOME, stderr: "inherit" });
const client = new Client({ name: "sealkit-film", version: "0.1.0" });
const t0 = Date.now();
await client.connect(transport);
const rows = [];
const rec = (r) => { const s = JSON.stringify(r); for (const v of secrets) if (s.includes(v)) { console.error("ABORT: a key value appeared in output"); process.exit(3); } rows.push(r); console.log(`[${((r.t) / 1000).toFixed(1)}s] ${r.tool} ${r.ms ?? ""}ms${r.isError ? " ERROR" : ""}`); };

const tools = await client.listTools();
rec({ t: Date.now() - t0, tool: "tools/list", tools: tools.tools.map((x) => ({ name: x.name, title: x.title })) });

async function step(name, args) {
  const a = Date.now();
  const res = await client.callTool({ name, arguments: args }, undefined, { timeout: 900000 });
  const text = res.content?.[0]?.text ?? "{}";
  let body; try { body = JSON.parse(text); } catch { body = text; }
  rec({ t: a - t0, tool: name, args, ms: Date.now() - a, isError: res.isError === true, body });
  if (res.isError) { save(); console.error(text.slice(0, 2000)); process.exit(1); }
  return body;
}
const out = path.join(here, mode === "check" ? "check.jsonl" : "run.jsonl");
const save = () => writeFileSync(out, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");

if (mode === "check") {
  const acct = await step("sealkit_check_account", { projectDir });
  console.log(JSON.stringify(acct.account ?? acct, null, 1).slice(0, 1500));
} else {
  await step("sealkit_plan", { goal: "an agent that books a flight for my customer without seeing their passport" });
  await step("sealkit_check_account", { projectDir });
  await step("sealkit_scaffold", { template: "flight", projectDir });
  await step("sealkit_build", { projectDir });
  const ag = await step("sealkit_setup_agent", { projectDir });
  await step("sealkit_register", { projectDir, version: process.env.REG_VERSION || "0.7.1" });
  await step("sealkit_seal_secret", { projectDir });
  await step("sealkit_grant", { projectDir });
  if (ag?.agent?.status === "created") await step("sealkit_fund_agent", { projectDir, credits: 300 });
  const tc = await step("sealkit_test_call", { projectDir });
  const offers = tc.calls?.find((c) => c.function === "search-offers")?.result?.offers ?? [];
  const o = offers[0];
  if (o) await step("sealkit_test_call", { projectDir, function: "book-offer", as: "agent", input: { offer_id: o.id, passenger_id: o.passenger_ids[0], total_amount: o.total_amount, total_currency: o.total_currency } });
  await step("sealkit_activity_log", { projectDir, limit: 10 });
  await step("sealkit_traction", { projectDir, appName: "Blind Booker", publish: Boolean(env.SEALKIT_TRACTION_URL) });
}
save();
await client.close();
console.log("saved", out);
