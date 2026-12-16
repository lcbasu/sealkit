import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SealkitError } from "../src/errors.js";
import { AGENT, AGENT_KEY, API_KEY, DUFFEL_KEY, ORG, call, harness, jsonResponse, tmp, writeEnv, type Harness } from "./helpers.js";

async function scaffolded(template: "flight" | "vault" = "flight", env: Record<string, string> = { T3N_API_KEY: API_KEY }): Promise<{ h: Harness; dir: string }> {
  const h = harness();
  const dir = join(await tmp(), "p");
  await call(h, "sealkit_scaffold", { template, projectDir: dir });
  await writeEnv(dir, env);
  return { h, dir };
}

async function registered(env: Record<string, string> = { T3N_API_KEY: API_KEY, AGENT_DID: AGENT, AGENT_API_KEY: AGENT_KEY, ORG_DID: ORG, DUFFEL_API_KEY: DUFFEL_KEY }) {
  const r = await scaffolded("flight", env);
  await call(r.h, "sealkit_build", { projectDir: r.dir });
  await call(r.h, "sealkit_register", { projectDir: r.dir });
  return r;
}

describe("sealkit_check_account", () => {
  it("reports a missing key without signing in", async () => {
    const h = harness();
    const dir = await tmp();
    const r = await call(h, "sealkit_check_account", { projectDir: dir });
    expect(r.ok).toBe(true);
    expect(r.body.account).toBeNull();
    expect(String(r.body.next)).toContain("claim-page");
    expect(h.t3.signIns).toBe(0);
  });

  it("reports a broken toolchain with fixes", async () => {
    const h = harness({ T3N_API_KEY: API_KEY });
    h.runner.fail.git = new Error("no git");
    h.runner.fail.cargo = new Error("no cargo");
    h.runner.targets = "aarch64-apple-darwin\n";
    const r = await call(h, "sealkit_check_account", { projectDir: await tmp() });
    expect(r.body.toolchain).toMatchObject({ git: false, cargo: false, wasm32Wasip2: false });
    expect(String(r.body.next)).toContain("rustup target add wasm32-wasip2");
  });

  it("refuses non-testnet environments", async () => {
    const h = harness({ T3N_API_KEY: API_KEY, T3N_ENV: "production" });
    const r = await call(h, "sealkit_check_account", { projectDir: await tmp() });
    expect(r.body.error).toMatchObject({ code: "UNSUPPORTED_ENV" });
  });

  it("retries a transient read, then gives up", async () => {
    const h = harness({ T3N_API_KEY: API_KEY });
    h.t3.failOnce.getBalance = new Error("fetch failed");
    expect((await call(h, "sealkit_check_account", { projectDir: await tmp() })).ok).toBe(true);
    h.t3.fail.myOrgs = new SealkitError("T3_RPC", "busy", "retry", { retryable: true });
    const r = await call(h, "sealkit_check_account", { projectDir: await tmp() });
    expect(r.body.error).toMatchObject({ code: "T3_RPC", retryable: true });
  });

  it("does not retry a non-transient failure and drops the session on auth errors", async () => {
    const h = harness({ T3N_API_KEY: API_KEY });
    h.t3.fail.signIn = new SealkitError("T3_AUTH", "bad", "fix key");
    const r = await call(h, "sealkit_check_account", { projectDir: await tmp() });
    expect(r.body.error).toMatchObject({ code: "T3_AUTH" });
    h.t3.fail.getBalance = new Error("boom");
    delete h.t3.fail.signIn;
    const r2 = await call(h, "sealkit_check_account", { projectDir: await tmp() });
    expect(r2.body.error).toMatchObject({ code: "T3_RPC", message: "boom" });
  });

  it("re-signs in after the session cache expires", async () => {
    const h = harness({ T3N_API_KEY: API_KEY });
    const dir = await tmp();
    await call(h, "sealkit_check_account", { projectDir: dir });
    let t = new Date("2026-12-14T10:00:00Z").getTime();
    (h.ctx.deps as { now: () => Date }).now = () => new Date((t += 11 * 60_000));
    await call(h, "sealkit_check_account", { projectDir: dir });
    expect(h.t3.signIns).toBe(2);
  });
});

describe("sealkit_scaffold", () => {
  it("refuses a non-empty folder and a different template", async () => {
    const h = harness();
    const dir = await tmp();
    await writeFile(join(dir, "x"), "x");
    expect((await call(h, "sealkit_scaffold", { template: "flight", projectDir: dir })).body.error).toMatchObject({ code: "SCAFFOLD_CONFLICT" });
    const { h: h2, dir: d2 } = await scaffolded("flight");
    expect((await call(h2, "sealkit_scaffold", { template: "vault", projectDir: d2 })).body.error).toMatchObject({ code: "SCAFFOLD_CONFLICT" });
  });

  it("scaffolds into a folder that only holds the developer's .env, and keeps it", async () => {
    const h = harness();
    const dir = await tmp();
    await writeFile(join(dir, ".env"), "T3N_API_KEY=placeholder\n");
    await writeFile(join(dir, ".DS_Store"), "");
    const r = await call(h, "sealkit_scaffold", { template: "vault", projectDir: dir });
    expect(r.body.error).toBeUndefined();
    expect(String(r.body.developerMustDo)).toMatch(/^Your \.env is kept/);
    expect(await readFile(join(dir, ".env"), "utf8")).toBe("T3N_API_KEY=placeholder\n");
  });

  it("still refuses a folder with anything beyond env files, naming what it found", async () => {
    const h = harness();
    const dir = await tmp();
    await writeFile(join(dir, ".env"), "x");
    await writeFile(join(dir, "notes.txt"), "x");
    const err = (await call(h, "sealkit_scaffold", { template: "vault", projectDir: dir })).body.error as { code: string; message: string };
    expect(err.code).toBe("SCAFFOLD_CONFLICT");
    expect(err.message).toContain("notes.txt");
    expect(err.message).not.toContain(".env");
  });

  it("refuses a fetched commit that does not match the pin", async () => {
    const h = harness();
    h.runner.headOverride = "0".repeat(40);
    const r = await call(h, "sealkit_scaffold", { template: "vault", projectDir: join(await tmp(), "v") });
    expect(r.body.error).toMatchObject({ code: "EXEC_FAILED" });
  });

  it("keeps an upstream .env.example and an existing .gitignore", async () => {
    const h = harness();
    const dir = join(await tmp(), "p");
    await mkdir(dir);
    // Pre-seed via a runner that writes upstream files on fetch.
    const orig = h.runner.run.bind(h.runner);
    h.runner.run = async (cmd, args, opts) => {
      const res = await orig(cmd, args, opts);
      if (cmd === "git" && args[0] === "fetch") {
        await writeFile(join(dir, ".env.example"), "UPSTREAM=1\n");
        await writeFile(join(dir, ".gitignore"), "target");
      }
      return res;
    };
    const r = await call(h, "sealkit_scaffold", { template: "flight", projectDir: dir });
    expect(r.body.envTemplate).toBe(".env.example.sealkit");
    expect(await readFile(join(dir, ".env.example"), "utf8")).toBe("UPSTREAM=1\n");
    expect(await readFile(join(dir, ".gitignore"), "utf8")).toBe("target\n# Sealkit: keys stay out of git\n.env\n.env.*\n!.env.example\n");
  });

  it("surfaces a missing git", async () => {
    const h = harness();
    h.runner.fail.git = new SealkitError("TOOLCHAIN_MISSING", "git is not installed", "install git");
    expect((await call(h, "sealkit_scaffold", { template: "flight", projectDir: join(await tmp(), "p") })).body.error).toMatchObject({ code: "TOOLCHAIN_MISSING" });
  });
});

describe("manifest checks", () => {
  it("every project tool needs a scaffold", async () => {
    const h = harness({ T3N_API_KEY: API_KEY });
    const dir = await tmp();
    for (const name of ["sealkit_build", "sealkit_setup_agent", "sealkit_register", "sealkit_seal_secret", "sealkit_grant", "sealkit_fund_agent", "sealkit_test_call", "sealkit_activity_log", "sealkit_traction"]) {
      const r = await call(h, name, name === "sealkit_fund_agent" ? { projectDir: dir, credits: 1 } : { projectDir: dir });
      expect(r.body.error, name).toMatchObject({ code: "NOT_SCAFFOLDED" });
    }
  });

  it("rejects a corrupt or foreign manifest", async () => {
    const h = harness();
    const dir = await tmp();
    await writeFile(join(dir, ".sealkit.json"), "{not json");
    expect((await call(h, "sealkit_build", { projectDir: dir })).body.error).toMatchObject({ code: "NOT_SCAFFOLDED" });
    await writeFile(join(dir, ".sealkit.json"), JSON.stringify({ sealkit: 2 }));
    expect((await call(h, "sealkit_build", { projectDir: dir })).body.error).toMatchObject({ code: "NOT_SCAFFOLDED" });
  });
});

describe("sealkit_build", () => {
  it("needs the wasm32-wasip2 target", async () => {
    const { h, dir } = await scaffolded();
    h.runner.targets = "aarch64-apple-darwin\n";
    expect((await call(h, "sealkit_build", { projectDir: dir })).body.error).toMatchObject({ code: "TOOLCHAIN_MISSING" });
  });

  it("turns a cargo failure into BUILD_FAILED and passes other errors through", async () => {
    const { h, dir } = await scaffolded();
    h.runner.fail["cargo build"] = new SealkitError("EXEC_FAILED", "error[E0425]: cannot find value", "fix");
    expect((await call(h, "sealkit_build", { projectDir: dir })).body.error).toMatchObject({ code: "BUILD_FAILED" });
    h.runner.fail["cargo build"] = new SealkitError("TOOLCHAIN_MISSING", "cargo missing", "install");
    expect((await call(h, "sealkit_build", { projectDir: dir })).body.error).toMatchObject({ code: "TOOLCHAIN_MISSING" });
  });

  it("register needs a built wasm", async () => {
    const { h, dir } = await scaffolded();
    expect((await call(h, "sealkit_register", { projectDir: dir })).body.error).toMatchObject({ code: "WASM_MISSING" });
  });
});

describe("sealkit_setup_agent", () => {
  it("reuses a valid ORG_DID and refuses malformed DIDs", async () => {
    const { h, dir } = await scaffolded("flight", { T3N_API_KEY: API_KEY, ORG_DID: ORG });
    const r = await call(h, "sealkit_setup_agent", { projectDir: dir, orgName: "x" });
    expect(r.body.organisation).toMatchObject({ status: "from-env" });
    await writeEnv(dir, { T3N_API_KEY: API_KEY, ORG_DID: "not-a-did" });
    expect((await call(h, "sealkit_setup_agent", { projectDir: dir })).body.error).toMatchObject({ code: "INVALID_INPUT" });
    await writeEnv(dir, { T3N_API_KEY: API_KEY, ORG_DID: ORG, AGENT_DID: "nope" });
    expect((await call(h, "sealkit_setup_agent", { projectDir: dir })).body.error).toMatchObject({ code: "INVALID_INPUT" });
  });

  it("refuses an agent DID without its key", async () => {
    const { h, dir } = await scaffolded("flight", { T3N_API_KEY: API_KEY, ORG_DID: ORG, AGENT_DID: AGENT });
    expect((await call(h, "sealkit_setup_agent", { projectDir: dir })).body.error).toMatchObject({ code: "CONFIG_MISSING" });
  });

  it("creates a named organisation and records it before creating the agent", async () => {
    const { h, dir } = await scaffolded();
    h.t3.fail.createAgent = new SealkitError("T3_RPC", "agent refused", "x");
    const r = await call(h, "sealkit_setup_agent", { projectDir: dir, orgName: "Acme" });
    expect(r.body.error).toMatchObject({ code: "T3_RPC" });
    expect(await readFile(join(dir, ".env"), "utf8")).toContain("ORG_DID=did:t3n:");
  });

  it("needs a key", async () => {
    const { h, dir } = await scaffolded("flight", {});
    expect((await call(h, "sealkit_setup_agent", { projectDir: dir })).body.error).toMatchObject({ code: "CONFIG_MISSING" });
  });
});

describe("sealkit_register", () => {
  it("needs the contract id when the version exists but was registered elsewhere", async () => {
    const { h, dir } = await scaffolded();
    await call(h, "sealkit_build", { projectDir: dir });
    h.t3.contracts.set(`z:${"ab".repeat(20)}:flight`, { version: "0.7.0", id: 9 });
    expect((await call(h, "sealkit_register", { projectDir: dir })).body.error).toMatchObject({ code: "CONTRACT_ID_UNKNOWN" });
    const r = await call(h, "sealkit_register", { projectDir: dir, contractId: 9 });
    expect(r.body).toMatchObject({ status: "already-registered", contractId: 9 });
  });

  it("registers a raised version and moves the maps", async () => {
    const { h, dir } = await registered();
    const r = await call(h, "sealkit_register", { projectDir: dir, version: "0.7.1" });
    expect(r.body).toMatchObject({ status: "registered", version: "0.7.1", contractId: 42, deployedBefore: "0.7.0", maps: { secrets: "updated", travellers: "updated" } });
    expect(h.t3.maps.get("secrets")).toEqual([42]);
  });

  it("surfaces a registration refusal", async () => {
    const { h, dir } = await scaffolded();
    await call(h, "sealkit_build", { projectDir: dir });
    h.t3.fail.registerContract = new SealkitError("INSUFFICIENT_CREDIT", "no credit", "top up");
    expect((await call(h, "sealkit_register", { projectDir: dir })).body.error).toMatchObject({ code: "INSUFFICIENT_CREDIT" });
  });
});

describe("sealkit_seal_secret", () => {
  it("needs registration first", async () => {
    const { h, dir } = await scaffolded("flight", { T3N_API_KEY: API_KEY, DUFFEL_API_KEY: DUFFEL_KEY });
    expect((await call(h, "sealkit_seal_secret", { projectDir: dir })).body.error).toMatchObject({ code: "CONTRACT_ID_UNKNOWN" });
  });

  it("refuses a live key without echoing it, and a missing key", async () => {
    const live = "duffel_live_supersecretvalue";
    const { h, dir } = await registered({ T3N_API_KEY: API_KEY, DUFFEL_API_KEY: live });
    const r = await call(h, "sealkit_seal_secret", { projectDir: dir });
    expect(r.body.error).toMatchObject({ code: "INVALID_INPUT" });
    expect(r.text).not.toContain(live);
    await writeEnv(dir, { T3N_API_KEY: API_KEY });
    expect((await call(h, "sealkit_seal_secret", { projectDir: dir })).body.error).toMatchObject({ code: "CONFIG_MISSING" });
  });

  it("seals one named secret and refuses an unknown one", async () => {
    const { h, dir } = await registered();
    expect((await call(h, "sealkit_seal_secret", { projectDir: dir, env: "DUFFEL_API_KEY" })).ok).toBe(true);
    expect((await call(h, "sealkit_seal_secret", { projectDir: dir, env: "STRIPE_KEY" })).body.error).toMatchObject({ code: "INVALID_INPUT" });
  });
});

describe("sealkit_grant", () => {
  it("refuses customer-only functions and bad hosts", async () => {
    const { h, dir } = await registered();
    expect((await call(h, "sealkit_grant", { projectDir: dir, functions: ["save-traveller"] })).body.error).toMatchObject({ code: "INVALID_INPUT" });
    for (const host of ["https://api.duffel.com", "localhost", "10.0.0.1", "api.duffel.com:443", "metadata.internal", "a.local", "x"]) {
      expect((await call(h, "sealkit_grant", { projectDir: dir, hosts: [host] })).body.error, host).toMatchObject({ code: "INVALID_INPUT" });
    }
    expect(h.t3.grants).toHaveLength(0);
  });

  it("warns when egress is widened beyond the contract's host", async () => {
    const { h, dir } = await registered();
    const r = await call(h, "sealkit_grant", { projectDir: dir, functions: ["search-offers"], hosts: ["api.duffel.com", "API.Example.com"] });
    expect(String(r.body.warning)).toContain("api.example.com");
  });

  it("needs an agent", async () => {
    const { h, dir } = await registered({ T3N_API_KEY: API_KEY });
    expect((await call(h, "sealkit_grant", { projectDir: dir })).body.error).toMatchObject({ code: "CONFIG_MISSING" });
  });
});

describe("sealkit_fund_agent", () => {
  it("refuses more than the balance and warns under the template minimum", async () => {
    const { h, dir } = await registered();
    h.t3.balance = 100 * 1_000_000;
    expect((await call(h, "sealkit_fund_agent", { projectDir: dir, credits: 300 })).body.error).toMatchObject({ code: "INSUFFICIENT_CREDIT" });
    const r = await call(h, "sealkit_fund_agent", { projectDir: dir, credits: 50 });
    expect(r.body.funded).toMatchObject({ credits: 50, transferFeeCredits: 0 });
    expect(r.body.agentEstimatedCredits).toBe(50);
  });
});

describe("sealkit_activity_log", () => {
  it("pages through short pages and can include all contracts", async () => {
    const { h, dir } = await registered();
    for (let i = 0; i < 5; i++) await call(h, "sealkit_test_call", { projectDir: dir, function: "search-offers", input: {} });
    h.t3.activityPageSize = 2;
    const r = await call(h, "sealkit_activity_log", { projectDir: dir, limit: 5 });
    expect(r.body.count).toBe(5);
    const all = await call(h, "sealkit_activity_log", { projectDir: dir, allContracts: true, limit: 3 });
    expect(all.body.contract).toBe("all");
  });
});

describe("sealkit_traction publish", () => {
  async function withCalls() {
    const r = await registered({ T3N_API_KEY: API_KEY, AGENT_DID: AGENT, AGENT_API_KEY: AGENT_KEY, SEALKIT_TRACTION_URL: "https://traction.example.dev/x" });
    await call(r.h, "sealkit_test_call", { projectDir: r.dir });
    return r;
  }

  it("creates the app once, stores its token in .env, then publishes", async () => {
    const { h, dir } = await withCalls();
    h.setFetch((url) =>
      url.endsWith("/api/apps")
        ? jsonResponse(201, { appId: "app_123", token: "tok_abcdefghijklmnop", pageUrl: "https://traction.example.dev/a/app_123" })
        : jsonResponse(200, { pageUrl: "https://traction.example.dev/a/app_123" }),
    );
    const r = await call(h, "sealkit_traction", { projectDir: dir, publish: true, appName: "Blind booker" });
    expect(r.body).toMatchObject({ published: true, pageUrl: "https://traction.example.dev/a/app_123" });
    expect(String(r.body.shareOnX)).toContain("%40terminal3io");
    expect(r.text).not.toContain("tok_abcdefghijklmnop");
    expect(h.fetchCalls.map((c) => [c.init?.method, c.url])).toEqual([
      ["POST", "https://traction.example.dev/api/apps"],
      ["PUT", "https://traction.example.dev/api/apps/app_123/snapshot"],
    ]);
    expect(h.fetchCalls[1]!.init?.headers?.authorization).toBe("Bearer tok_abcdefghijklmnop");
    expect(await readFile(join(dir, ".env"), "utf8")).toContain("SEALKIT_APP_ID=app_123");
    // Second publish reuses the stored app.
    await call(h, "sealkit_traction", { projectDir: dir, publish: true });
    expect(h.fetchCalls).toHaveLength(3);
  });

  it("falls back to the default page URL", async () => {
    const { h, dir } = await withCalls();
    h.setFetch((url) => (url.endsWith("/api/apps") ? jsonResponse(201, { appId: "a1", token: "tok_zzzzzzzzzzzz" }) : jsonResponse(200, {})));
    const r = await call(h, "sealkit_traction", { projectDir: dir, publish: true });
    expect(r.body.pageUrl).toBe("https://traction.example.dev/a/a1");
  });

  it("maps Worker failures to TRACTION_PUBLISH_FAILED", async () => {
    const { h, dir } = await withCalls();
    for (const impl of [
      () => Promise.reject(new Error("ECONNREFUSED")),
      () => jsonResponse(401, "unauthorised"),
      () => jsonResponse(500, "boom"),
      () => jsonResponse(200, "<html>"),
      () => jsonResponse(201, { nope: true }),
    ]) {
      h.setFetch(impl);
      expect((await call(h, "sealkit_traction", { projectDir: dir, publish: true })).body.error).toMatchObject({ code: "TRACTION_PUBLISH_FAILED" });
    }
  });

  it("validates the Worker URL and requires it", async () => {
    const { h, dir } = await withCalls();
    for (const url of ["not a url", "http://traction.example.dev", "ftp://x.dev"]) {
      await writeEnv(dir, { T3N_API_KEY: API_KEY, SEALKIT_TRACTION_URL: url });
      expect((await call(h, "sealkit_traction", { projectDir: dir, publish: true })).body.error, url).toMatchObject({ code: "INVALID_INPUT" });
    }
    await writeEnv(dir, { T3N_API_KEY: API_KEY });
    expect((await call(h, "sealkit_traction", { projectDir: dir, publish: true })).body.error).toMatchObject({ code: "CONFIG_MISSING" });
    await writeEnv(dir, { T3N_API_KEY: API_KEY, SEALKIT_TRACTION_URL: "http://localhost:8787" });
    h.setFetch((url) => (url.endsWith("/api/apps") ? jsonResponse(201, { appId: "a1", token: "tok_zzzzzzzzzzzz" }) : jsonResponse(200, {})));
    expect((await call(h, "sealkit_traction", { projectDir: dir, publish: true })).ok).toBe(true);
  });

  it("marks a snapshot truncated when the log is longer than the page cap", async () => {
    const { h, dir } = await withCalls();
    h.t3.activityPageSize = 1;
    for (let i = 0; i < 25; i++) await call(h, "sealkit_test_call", { projectDir: dir, function: "search-offers", input: {} });
    h.t3.usage.push(...Array.from({ length: 300 }, (_, i) => ({ seq_no: 100 + i, kind: "mint", amount: 1, timestamp_ms: 1, direction: "in" as const })));
    const r = await call(h, "sealkit_traction", { projectDir: dir });
    expect((r.body.snapshot as { truncated: boolean }).truncated).toBe(true);
  });
});
