import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { estimatedBalance } from "../src/agent-credits.js";
import { SealkitError } from "../src/errors.js";
import { computeSnapshot } from "../src/traction-schema.js";
import { AGENT, AGENT_KEY, API_KEY, COST, ORG, TID, call, harness, tmp, writeEnv, type Harness } from "./helpers.js";

/** A registered vault project whose agent exists but was funded outside this project (the e2e run-1 state). */
async function vaultProject(env: Record<string, string> = {}): Promise<{ h: Harness; dir: string }> {
  const h = harness();
  const dir = join(await tmp(), "vault");
  await call(h, "sealkit_scaffold", { template: "vault", projectDir: dir });
  await writeEnv(dir, { T3N_API_KEY: API_KEY, ORG_DID: ORG, AGENT_DID: AGENT, AGENT_API_KEY: AGENT_KEY, ...env });
  await call(h, "sealkit_build", { projectDir: dir });
  await call(h, "sealkit_register", { projectDir: dir });
  await call(h, "sealkit_grant", { projectDir: dir });
  return { h, dir };
}

async function manifest(dir: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(dir, ".sealkit.json"), "utf8")) as Record<string, unknown>;
}

describe("agent credit floor", () => {
  it("re-runs never fail on credit: the e2e regression (5-credit agent, two rounds)", async () => {
    const { h, dir } = await vaultProject();
    // Run 1: the agent was funded 5 credits, as the e2e did.
    await call(h, "sealkit_fund_agent", { projectDir: dir, credits: 5 });
    const run1 = await call(h, "sealkit_test_call", { projectDir: dir });
    expect(run1.ok).toBe(true);
    // 5 is under the 82-credit floor, so Sealkit topped up before the agent call.
    expect((run1.body.calls as { agentTopUps?: unknown[] }[])[1]!.agentTopUps).toEqual([
      { credits: 125, reason: expect.stringContaining("below the 82-credit floor") as unknown, transferFeeCredits: 0 },
    ]);
    const run2 = await call(h, "sealkit_test_call", { projectDir: dir });
    const run3 = await call(h, "sealkit_test_call", { projectDir: dir });
    expect(run2.ok && run3.ok).toBe(true);
    expect(h.t3.agentCalls).toHaveLength(3);
    const ledger = (await manifest(dir)).agentLedger as { funded: number; estSpent: number; calls: number };
    expect(ledger).toMatchObject({ did: AGENT, calls: 3 });
    expect(ledger.estSpent).toBe(3 * 41_000_000);
  });

  it("tops up an agent with no recorded funding before its first call", async () => {
    const { h, dir } = await vaultProject();
    const r = await call(h, "sealkit_test_call", { projectDir: dir, function: "check", inputFile: "examples/rules.json" });
    expect((r.body.calls as { agentTopUps: { reason: string }[] }[])[0]!.agentTopUps[0]!.reason).toContain("no funding recorded");
    expect(h.t3.funded).toEqual([{ did: AGENT, amount: 125_000_000 }]);
  });

  it("tops up and retries once when the node refuses for credit despite the estimate", async () => {
    const { h, dir } = await vaultProject();
    await call(h, "sealkit_fund_agent", { projectDir: dir, credits: 500 });
    h.t3.agentBalance = 0; // the estimate says 500, the node says 0
    const r = await call(h, "sealkit_test_call", { projectDir: dir, function: "check", inputFile: "examples/rules.json" });
    expect(r.ok).toBe(true);
    expect((r.body.calls as { agentTopUps: { reason: string }[] }[])[0]!.agentTopUps[0]!.reason).toContain("insufficient_credit");
    expect(h.t3.activity.filter((e) => e.outcome === "denied")).toHaveLength(1);
  });

  it("does not loop: a second refusal after the top-up is returned as an error", async () => {
    const { h, dir } = await vaultProject();
    await call(h, "sealkit_fund_agent", { projectDir: dir, credits: 500 });
    h.t3.agentBalance = 0;
    h.t3.costs.agentCall = 10_000 * 1_000_000;
    const r = await call(h, "sealkit_test_call", { projectDir: dir, function: "check", inputFile: "examples/rules.json" });
    expect(r.body.error).toMatchObject({ code: "INSUFFICIENT_CREDIT" });
    expect(h.t3.funded).toHaveLength(2);
  });

  it("can be turned off with SEALKIT_AUTO_TOPUP=off", async () => {
    const { h, dir } = await vaultProject({ SEALKIT_AUTO_TOPUP: "off" });
    const r = await call(h, "sealkit_test_call", { projectDir: dir, function: "check", inputFile: "examples/rules.json" });
    expect(r.body.error).toMatchObject({ code: "INSUFFICIENT_CREDIT" });
    expect(h.t3.funded).toHaveLength(0);
  });

  it("refuses a top-up the developer cannot afford", async () => {
    const { h, dir } = await vaultProject();
    h.t3.balance = 10 * 1_000_000;
    const r = await call(h, "sealkit_test_call", { projectDir: dir, function: "check", inputFile: "examples/rules.json" });
    expect(r.body.error).toMatchObject({ code: "INSUFFICIENT_CREDIT" });
  });

  it("passes other agent errors through untouched", async () => {
    const { h, dir } = await vaultProject();
    await call(h, "sealkit_fund_agent", { projectDir: dir, credits: 200 });
    h.t3.fail.invokeAsAgent = new SealkitError("AGENT_FORBIDDEN", "not granted", "grant");
    expect((await call(h, "sealkit_test_call", { projectDir: dir, function: "check", inputFile: "examples/rules.json" })).body.error).toMatchObject({ code: "AGENT_FORBIDDEN" });
  });

  it("needs AGENT_DID for agent calls", async () => {
    const { h, dir } = await vaultProject();
    await writeEnv(dir, { T3N_API_KEY: API_KEY, AGENT_API_KEY: AGENT_KEY });
    expect((await call(h, "sealkit_test_call", { projectDir: dir, function: "check" })).body.error).toMatchObject({ code: "CONFIG_MISSING" });
  });

  it("estimates zero for a different agent", () => {
    expect(estimatedBalance({ did: "x", funded: 5, estSpent: 1, calls: 0 }, AGENT)).toBe(0);
    expect(estimatedBalance(undefined, AGENT)).toBe(0);
  });
});

describe("credits ledger (balance deltas)", () => {
  it("records every spending step, including failed attempts", async () => {
    const { h, dir } = await vaultProject();
    h.t3.fail.executeSelf = new SealkitError("T3_RPC", "trap", "x");
    await call(h, "sealkit_test_call", { projectDir: dir, function: "store", inputFile: "examples/customer.json" });
    const spend = (await manifest(dir)).spend as { step: string; charged: number; failed?: boolean }[];
    expect(spend.map((s) => s.step)).toEqual(["register 0.1.0", "map vault", "grant", "call store"]);
    expect(spend[0]!.charged).toBe(COST.register);
    expect(spend.at(-1)).toMatchObject({ failed: true });
  });

  it("traction reports credits from the ledger when the usage feed is empty (real testnet shape)", async () => {
    const { h, dir } = await vaultProject();
    await call(h, "sealkit_fund_agent", { projectDir: dir, credits: 125 });
    await call(h, "sealkit_test_call", { projectDir: dir });
    expect(h.t3.usage).toEqual([]); // testnet getUsage returned { entries: [] } for this account
    const r = await call(h, "sealkit_traction", { projectDir: dir });
    const credits = (r.body.snapshot as { credits: Record<string, unknown> }).credits;
    const dev = COST.register + COST.map + COST.grant + COST.fundFee + COST.store;
    expect(credits).toMatchObject({ source: "balance-ledger", developerCharges: dev / 1e6, agentFunded: 125, agentEstimatedSpend: 41, total: dev / 1e6 + 41 });
  });

  it("falls back to the usage feed, and reports none when both are empty", () => {
    const base = { name: "a", template: "vault", contract: `z:${TID}:vault`, maps: [], entries: [], truncated: false, now: new Date(0) };
    const viaFeed = computeSnapshot({ ...base, usage: [{ kind: "charge", direction: "out", amount: 2_000_000, reason: { kind: "contract_register", script_name: `z:${TID}:vault` } }] });
    expect(viaFeed.credits).toMatchObject({ source: "usage-feed", developerCharges: 2, total: 2 });
    expect(computeSnapshot({ ...base, usage: [] }).credits).toMatchObject({ source: "none", total: 0 });
    // Agent spend never exceeds what was funded.
    expect(computeSnapshot({ ...base, usage: [], agentLedger: { funded: 5_000_000, estSpent: 41_000_000 } }).credits).toMatchObject({ agentEstimatedSpend: 5 });
  });
});

describe("re-runs skip paid steps that would change nothing", () => {
  it("writes the grant once, skips it while unchanged, rewrites on change, force, or near expiry", async () => {
    const { h, dir } = await vaultProject();
    expect(h.t3.grants).toHaveLength(1);
    const again = await call(h, "sealkit_grant", { projectDir: dir });
    expect(String(again.body.status)).toContain("unchanged");
    expect(h.t3.grants).toHaveLength(1);
    await call(h, "sealkit_grant", { projectDir: dir, force: true });
    expect(h.t3.grants).toHaveLength(2);
    await call(h, "sealkit_grant", { projectDir: dir, hosts: ["api.example.com"] });
    expect(h.t3.grants).toHaveLength(3);
    (h.ctx.deps as { now: () => Date }).now = () => new Date("2027-03-20T00:00:00Z");
    await call(h, "sealkit_grant", { projectDir: dir, hosts: ["api.example.com"] });
    expect(h.t3.grants).toHaveLength(4);
  });

  it("re-registering the same version leaves maps alone", async () => {
    const { h, dir } = await vaultProject();
    const before = h.t3.balance;
    const r = await call(h, "sealkit_register", { projectDir: dir });
    expect(r.body).toMatchObject({ status: "already-registered", maps: { vault: "unchanged" } });
    expect(h.t3.balance).toBe(before);
  });
});
