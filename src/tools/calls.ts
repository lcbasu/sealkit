import { readFile } from "node:fs/promises";
import { z } from "zod";
import { projectDirSchema, readManifest, resolveInside, type ToolContext, type Manifest } from "../context.js";
import { autoTopUpEnabled, ensureAgentFloor, recordAgentCall, topUpAfterRefusal, type TopUp } from "../agent-credits.js";
import { SealkitError, isSealkitError } from "../errors.js";
import { canonicalContract, type ActivityEntry } from "../t3/gateway.js";
import { flightSearchInput, type SampleCall, type Template } from "../templates.js";
import { defineTool, shortDid } from "./types.js";

const MAX_INPUT_BYTES = 64 * 1024;
const MAX_RESULT_CHARS = 20_000;

function clip(value: unknown): unknown {
  const text = (JSON.stringify(value) as string | undefined) ?? "null";
  if (text.length <= MAX_RESULT_CHARS) return value;
  return { truncated: true, chars: text.length, preview: text.slice(0, MAX_RESULT_CHARS) };
}

async function loadInput(projectDir: string, call: { input?: unknown; inputFile?: string }): Promise<unknown> {
  if (call.inputFile !== undefined) {
    const path = resolveInside(projectDir, call.inputFile);
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch {
      throw new SealkitError("INVALID_INPUT", `Cannot read ${call.inputFile}.`, "Pass a JSON file inside the project folder, e.g. examples/traveller.json.");
    }
    if (Buffer.byteLength(text) > MAX_INPUT_BYTES) throw new SealkitError("INVALID_INPUT", `${call.inputFile} is larger than 64 KiB.`, "Contract inputs are small JSON documents.");
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new SealkitError("INVALID_INPUT", `${call.inputFile} is not valid JSON.`, "Fix the JSON and try again.");
    }
  }
  return call.input ?? {};
}

async function runCall(ctx: ToolContext, projectDir: string, manifest: Manifest, template: Template, call: SampleCall): Promise<Record<string, unknown>> {
  if (manifest.registered === undefined) throw new SealkitError("CONTRACT_ID_UNKNOWN", "The contract is not registered yet.", "Run sealkit_register first.");
  const input = await loadInput(projectDir, call);
  if (Buffer.byteLength(JSON.stringify(input)) > MAX_INPUT_BYTES) throw new SealkitError("INVALID_INPUT", "Input is larger than 64 KiB.", "Contract inputs are small JSON documents.");
  const { session, env, t3env } = await ctx.session(projectDir);
  const contract = canonicalContract(session.tenantDid, manifest.tail);
  const version = manifest.registered.version;
  const started = ctx.deps.now().getTime();
  let result: unknown;
  const topUps: TopUp[] = [];
  if (call.as === "self") {
    result = (await ctx.metered(projectDir, session, `call ${call.function}`, () => session.executeSelf({ contract, version, functionName: call.function, input }))).result;
  } else {
    const agentKey = ctx.requireEnv(env, "AGENT_API_KEY", "Run sealkit_setup_agent first (it saves AGENT_API_KEY to .env).");
    const agentDid = ctx.requireEnv(env, "AGENT_DID", "Run sealkit_setup_agent first (it saves AGENT_DID to .env).");
    const pre = await ensureAgentFloor(ctx, projectDir, session, template, agentDid, env);
    if (pre !== null) topUps.push(pre);
    const invokeOnce = () => ctx.deps.gateway.invokeAsAgent(agentKey, t3env, { contract, version, functionName: call.function, piiDid: session.tenantDid, input });
    try {
      // Not retried on other errors: a contract call is billed on attempt and may have sent an outbound request.
      result = await invokeOnce();
    } catch (err) {
      if (!(isSealkitError(err) && err.code === "INSUFFICIENT_CREDIT" && autoTopUpEnabled(env))) throw err;
      // Refused for credit before the contract ran, so one retry after a top-up is not a duplicate call.
      topUps.push(await topUpAfterRefusal(ctx, projectDir, session, template, agentDid));
      result = await invokeOnce();
    }
    await recordAgentCall(projectDir, template, agentDid);
  }
  const privateFile = call.as === "self" && call.inputFile !== undefined && !call.inputFile.startsWith("examples/");
  return {
    function: call.function,
    as: call.as === "self" ? `you (${shortDid(session.tenantDid)})` : "your agent, on your behalf",
    ms: ctx.deps.now().getTime() - started,
    result: clip(result),
    ...(topUps.length > 0 && {
      agentTopUps: topUps.map((t) => ({ credits: t.credits, reason: t.reason, transferFeeCredits: t.feeBaseUnits / 1_000_000 })),
    }),
    ...(privateFile && { reminder: `Sealed. Ask the developer to delete ${call.inputFile ?? ""} now so no copy is left for an AI assistant to read.` }),
  };
}

export const testCallTool = defineTool({
  name: "sealkit_test_call",
  title: "Run a test call against the deployed contract",
  description:
    "Calls the registered contract once, either as the developer (the customer, a self call over their session) or as their agent (with AGENT_API_KEY, on the developer's behalf). With no function given, runs the template's sample calls in order (flight: seal the fictional sample traveller, then search Duffel test offers). Every call is billed on attempt and is not retried. Never put real personal data in input: customers seal their own data from files they edit themselves.",
  input: {
    projectDir: projectDirSchema,
    function: z
      .string()
      .regex(/^[a-z][a-z0-9-]*$/)
      .optional()
      .describe("Contract function. Omit to run the template's sample calls."),
    as: z.enum(["self", "agent"]).optional().describe("Who calls. Default: agent for agent functions, self otherwise."),
    input: z.record(z.string(), z.unknown()).optional().describe("JSON input for the function (no personal data)."),
    inputFile: z.string().max(512).optional().describe("Or: a JSON file inside the project folder, e.g. examples/traveller.json."),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  async handler({ projectDir, function: fn, as, input, inputFile }, ctx) {
    const { manifest, template } = await readManifest(projectDir);
    if (fn === undefined) {
      const results: Record<string, unknown>[] = [];
      for (const sample of template.sampleCalls) {
        const call: SampleCall = sample.function === "search-offers" && sample.input === undefined ? { ...sample, input: flightSearchInput(ctx.deps.now()) } : sample;
        results.push({ ...(await runCall(ctx, projectDir, manifest, template, call)), note: sample.note });
      }
      return { calls: results, next: "sealkit_activity_log" };
    }
    const known = [...template.agentFunctions, ...template.selfFunctions];
    if (!known.includes(fn)) throw new SealkitError("INVALID_INPUT", `${fn} is not a function of the ${template.id} contract.`, `Functions: ${known.join(", ")}.`);
    const who = as ?? (template.agentFunctions.includes(fn) ? "agent" : "self");
    if (who === "agent" && !template.agentFunctions.includes(fn)) {
      throw new SealkitError("INVALID_INPUT", `${fn} is customer-only; the contract refuses delegated calls to it.`, "Call it with as: self.");
    }
    const call: SampleCall = { function: fn, as: who, note: "", ...(input !== undefined && { input }), ...(inputFile !== undefined && { inputFile }) };
    return { calls: [await runCall(ctx, projectDir, manifest, template, call)], next: "sealkit_activity_log" };
  },
});

export function presentEntry(e: ActivityEntry): Record<string, unknown> {
  return {
    seq: e.seq_no,
    hash: e.hash,
    at: new Date(e.timestamp_ms).toISOString(),
    caller: e.caller_type,
    actor: e.actor,
    onBehalfOf: e.on_behalf_of,
    function: e.function,
    outcome: e.outcome,
    ...(e.custom !== undefined && { labels: e.custom }),
  };
}

export const activityLogTool = defineTool({
  name: "sealkit_activity_log",
  title: "Read the activity log for this contract",
  description:
    "Reads the developer's organisation activity log from Terminal 3 (tamper-evident ledger: who called, for whom, which function, outcome, entry hash), filtered to this contract by default. Metadata only; no call arguments or payloads.",
  input: {
    projectDir: projectDirSchema,
    limit: z.number().int().min(1).max(200).optional().describe("Entries to return, newest first. Default 20."),
    allContracts: z.boolean().optional().describe("Include every contract in the organisation, not just this one."),
  },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  async handler({ projectDir, limit, allContracts }, ctx) {
    const { manifest } = await readManifest(projectDir);
    const { session } = await ctx.session(projectDir);
    const contract = canonicalContract(session.tenantDid, manifest.tail);
    const want = limit ?? 20;
    const entries: ActivityEntry[] = [];
    let cursor: number | undefined;
    // The node caps how much ledger one read decrypts, so short pages are normal: page until full or next_seq is null.
    for (let page = 0; page < 10 && entries.length < want; page++) {
      const res = await ctx.retryRead(() =>
        session.getActivityLog({ limit: want - entries.length, ...(cursor !== undefined && { before_seq: cursor }), ...(allContracts !== true && { contract }) }),
      );
      entries.push(...res.entries);
      if (res.next_seq === null) break;
      cursor = res.next_seq;
    }
    return { contract: allContracts === true ? "all" : contract, count: entries.length, entries: entries.slice(0, want).map(presentEntry), next: "sealkit_traction" };
  },
});
