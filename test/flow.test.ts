import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AGENT, AGENT_KEY, API_KEY, DID, DUFFEL_KEY, ORG, TID, call, harness, tmp, writeEnv, type Harness } from "./helpers.js";

describe("flight template, prompt to traction", () => {
  it("runs every step and never leaks a secret", async () => {
    const h = harness();
    const dir = join(await tmp(), "flight-agent");

    const plan = await call(h, "sealkit_plan", { goal: "build me an agent that books flights without seeing the passport" });
    expect(plan.body.template).toBe("flight");
    expect(plan.body.confidence).toBe("high");

    const scaffold = await call(h, "sealkit_scaffold", { template: "flight", projectDir: dir });
    expect(scaffold.ok).toBe(true);
    expect(scaffold.body.status).toBe("scaffolded");
    expect(h.runner.calls.find((c) => c.args[0] === "fetch")?.args).toContain("57567d7ac179f32d2de8d00247ae391506bd10f1");
    const gitignore = await readFile(join(dir, ".gitignore"), "utf8");
    expect(gitignore).toContain(".env");
    expect(await readFile(join(dir, "NOTICE.sealkit"), "utf8")).toContain("Terminal-3/z-tenant-flight");

    await writeEnv(dir, { T3N_API_KEY: API_KEY, DUFFEL_API_KEY: DUFFEL_KEY });

    const account = await call(h, "sealkit_check_account", { projectDir: dir });
    expect(account.ok).toBe(true);
    expect((account.body.account as { did: string }).did).toBe(DID);
    expect((account.body.account as { credits: number }).credits).toBe(20000);

    const build = await call(h, "sealkit_build", { projectDir: dir });
    expect(build.body.status).toBe("built");
    expect(h.runner.calls.find((c) => c.cmd === "cargo" && c.args[0] === "build")?.args).toEqual(["build", "--release", "--locked", "--target", "wasm32-wasip2"]);

    const agent = await call(h, "sealkit_setup_agent", { projectDir: dir });
    expect(agent.body.agent).toMatchObject({ did: AGENT, status: "created" });
    expect(agent.body.organisation).toMatchObject({ did: ORG, status: "created" });
    const env = await readFile(join(dir, ".env"), "utf8");
    expect(env).toContain(`AGENT_API_KEY=${AGENT_KEY}`);
    expect((await stat(join(dir, ".env"))).mode & 0o777).toBe(0o600);

    const reg = await call(h, "sealkit_register", { projectDir: dir });
    expect(reg.body).toMatchObject({ status: "registered", contract: `z:${TID}:flight`, version: "0.7.0", contractId: 41, maps: { secrets: "created", travellers: "created" } });

    const seal = await call(h, "sealkit_seal_secret", { projectDir: dir });
    expect(seal.ok).toBe(true);
    expect(h.t3.secrets.get("secrets/duffel_api_key")).toBe(DUFFEL_KEY);

    const grant = await call(h, "sealkit_grant", { projectDir: dir });
    expect(h.t3.grants).toEqual([
      { grantee: AGENT, contract_id: `z:${TID}:flight`, function: "search-offers", scopes: [], allowed_hosts: ["api.duffel.com"] },
      { grantee: AGENT, contract_id: `z:${TID}:flight`, function: "book-offer", scopes: [], allowed_hosts: ["api.duffel.com"] },
    ]);
    expect(grant.body.warning).toBeUndefined();

    const fund = await call(h, "sealkit_fund_agent", { projectDir: dir, credits: 300 });
    expect(fund.body.funded).toMatchObject({ agent: AGENT, credits: 300 });
    expect(h.t3.funded).toEqual([{ did: AGENT, amount: 300_000_000 }]);

    const test = await call(h, "sealkit_test_call", { projectDir: dir });
    expect(test.ok).toBe(true);
    expect(h.t3.selfCalls[0]).toMatchObject({ contract: `z:${TID}:flight`, version: "0.7.0", functionName: "save-traveller", input: { title: "ms" } });
    expect(h.t3.agentCalls[0]!.request).toMatchObject({ functionName: "search-offers", piiDid: DID, input: { origin: "LHR", destination: "JFK", departure_date: "2027-01-13" } });
    expect(h.t3.agentCalls[0]!.key).toBe(AGENT_KEY);

    const log = await call(h, "sealkit_activity_log", { projectDir: dir });
    expect(log.body.count).toBe(2);

    const traction = await call(h, "sealkit_traction", { projectDir: dir, appName: "Blind flight booker" });
    const snap = traction.body.snapshot as Record<string, unknown>;
    expect(snap).toMatchObject({ uniqueDids: 2, customers: 1, agents: 1, calls: { total: 2, success: 2, denied: 0, error: 0 }, credits: { developerCharges: 1841.018481, agentFunded: 300, agentEstimatedSpend: 50, total: 1891.018481, source: "balance-ledger" } });
    expect(traction.body.published).toBe(false);

    // One sign-in for the whole run: the session is cached.
    expect(h.t3.signIns).toBe(1);
    // No tool output ever contained a key.
    for (const r of [plan, scaffold, account, build, agent, reg, seal, grant, fund, test, log, traction]) {
      expect(r.text).not.toContain(API_KEY);
      expect(r.text).not.toContain(AGENT_KEY);
      expect(r.text).not.toContain(DUFFEL_KEY);
    }

    // Re-running the idempotent steps changes nothing.
    expect((await call(h, "sealkit_scaffold", { template: "flight", projectDir: dir })).body.status).toBe("already-scaffolded");
    expect((await call(h, "sealkit_register", { projectDir: dir })).body).toMatchObject({ status: "already-registered", contractId: 41, maps: { secrets: "unchanged" } });
    expect((await call(h, "sealkit_setup_agent", { projectDir: dir })).body.agent).toMatchObject({ status: "from-env" });
  });
});

describe("vault template", () => {
  it("runs with no secrets and no egress", async () => {
    const h = harness({ T3N_API_KEY: API_KEY });
    const dir = join(await tmp(), "vault");
    expect((await call(h, "sealkit_plan", { goal: "check KYC and age for a loan without seeing the data" })).body.template).toBe("vault");
    await call(h, "sealkit_scaffold", { template: "vault", projectDir: dir });
    await call(h, "sealkit_build", { projectDir: dir });
    h.t3.orgs = [ORG];
    const agent = await call(h, "sealkit_setup_agent", { projectDir: dir, agentName: "Vault checker" });
    expect(agent.body.organisation).toMatchObject({ status: "reused" });
    await call(h, "sealkit_register", { projectDir: dir });
    const seal = await call(h, "sealkit_seal_secret", { projectDir: dir });
    expect(seal.body.sealed).toEqual([]);
    await call(h, "sealkit_grant", { projectDir: dir });
    expect(h.t3.grants.map((g) => [g.function, g.allowed_hosts])).toEqual([["check", []]]);
    await call(h, "sealkit_fund_agent", { projectDir: dir, credits: 5 });
    const res = await call(h, "sealkit_test_call", { projectDir: dir });
    expect(h.t3.selfCalls[0]!.functionName).toBe("store");
    expect(h.t3.agentCalls[0]!.request).toMatchObject({ functionName: "check", input: { rules: { min_age: 18 } } });
    expect(res.ok).toBe(true);
  });
});

describe("explicit test calls", () => {
  async function ready(): Promise<{ h: Harness; dir: string }> {
    const h = harness();
    const dir = join(await tmp(), "p");
    await call(h, "sealkit_scaffold", { template: "flight", projectDir: dir });
    await writeEnv(dir, { T3N_API_KEY: API_KEY, AGENT_DID: AGENT, AGENT_API_KEY: AGENT_KEY, ORG_DID: ORG, DUFFEL_API_KEY: DUFFEL_KEY });
    await call(h, "sealkit_build", { projectDir: dir });
    await call(h, "sealkit_register", { projectDir: dir });
    return { h, dir };
  }

  it("calls one agent function with given input", async () => {
    const { h, dir } = await ready();
    const r = await call(h, "sealkit_test_call", { projectDir: dir, function: "book-offer", input: { offer_id: "off_1", passenger_id: "pas_1", total_amount: "1", total_currency: "GBP" } });
    expect(r.ok).toBe(true);
    expect(h.t3.agentCalls[0]!.request.functionName).toBe("book-offer");
  });

  it("calls a self function from a private file and reminds to delete it", async () => {
    const { h, dir } = await ready();
    await writeFile(join(dir, "my-traveller.json"), JSON.stringify({ title: "mr" }));
    const r = await call(h, "sealkit_test_call", { projectDir: dir, function: "save-traveller", inputFile: "my-traveller.json" });
    expect(r.body.calls).toMatchObject([{ reminder: expect.stringContaining("delete my-traveller.json") as unknown }]);
  });

  it("clips very large results", async () => {
    const { h, dir } = await ready();
    h.t3.agentResult = { offers: Array.from({ length: 2000 }, (_, i) => ({ id: `off_${String(i)}` })) };
    const r = await call(h, "sealkit_test_call", { projectDir: dir, function: "search-offers", input: {} });
    expect((r.body.calls as { result: { truncated: boolean } }[])[0]!.result.truncated).toBe(true);
  });

  it("refuses unknown and customer-only functions for the agent", async () => {
    const { h, dir } = await ready();
    const unknown = await call(h, "sealkit_test_call", { projectDir: dir, function: "steal-passport" });
    expect(unknown.body.error).toMatchObject({ code: "INVALID_INPUT" });
    const selfOnly = await call(h, "sealkit_test_call", { projectDir: dir, function: "save-traveller", as: "agent" });
    expect(selfOnly.body.error).toMatchObject({ code: "INVALID_INPUT" });
  });

  it("refuses paths outside the project, bad JSON and big files", async () => {
    const { h, dir } = await ready();
    expect((await call(h, "sealkit_test_call", { projectDir: dir, function: "save-traveller", inputFile: "../x.json" })).body.error).toMatchObject({ code: "INVALID_INPUT" });
    expect((await call(h, "sealkit_test_call", { projectDir: dir, function: "save-traveller", inputFile: "/etc/passwd" })).body.error).toMatchObject({ code: "INVALID_INPUT" });
    expect((await call(h, "sealkit_test_call", { projectDir: dir, function: "save-traveller", inputFile: "missing.json" })).body.error).toMatchObject({ code: "INVALID_INPUT" });
    await writeFile(join(dir, "bad.json"), "{nope");
    expect((await call(h, "sealkit_test_call", { projectDir: dir, function: "save-traveller", inputFile: "bad.json" })).body.error).toMatchObject({ code: "INVALID_INPUT" });
    await writeFile(join(dir, "big.json"), JSON.stringify({ x: "a".repeat(70_000) }));
    expect((await call(h, "sealkit_test_call", { projectDir: dir, function: "save-traveller", inputFile: "big.json" })).body.error).toMatchObject({ code: "INVALID_INPUT" });
    expect((await call(h, "sealkit_test_call", { projectDir: dir, function: "search-offers", input: { x: "a".repeat(70_000) } })).body.error).toMatchObject({ code: "INVALID_INPUT" });
  });

  it("surfaces an agent 403 as a typed error and does not retry", async () => {
    const { h, dir } = await ready();
    const { SealkitError } = await import("../src/errors.js");
    h.t3.fail.invokeAsAgent = new SealkitError("AGENT_FORBIDDEN", "refused", "fund or grant");
    const r = await call(h, "sealkit_test_call", { projectDir: dir, function: "search-offers", input: {} });
    expect(r.body.error).toMatchObject({ code: "AGENT_FORBIDDEN" });
    expect(h.t3.agentCalls).toHaveLength(0);
  });

  it("needs the agent key for agent calls", async () => {
    const h = harness();
    const dir = join(await tmp(), "p");
    await call(h, "sealkit_scaffold", { template: "flight", projectDir: dir });
    await writeEnv(dir, { T3N_API_KEY: API_KEY });
    await call(h, "sealkit_build", { projectDir: dir });
    await call(h, "sealkit_register", { projectDir: dir });
    const r = await call(h, "sealkit_test_call", { projectDir: dir, function: "search-offers" });
    expect(r.body.error).toMatchObject({ code: "CONFIG_MISSING" });
  });
});
