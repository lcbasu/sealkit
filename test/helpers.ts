import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { runTool, TOOLS } from "../src/server.js";
import type { AnyToolDef } from "../src/tools/types.js";
import { ToolContext, type FetchFn, type ToolDeps } from "../src/context.js";
import { SealkitError } from "../src/errors.js";
import type { RunOptions, RunResult, Runner } from "../src/exec.js";
import type {
  ActivityEntry,
  ActivityPage,
  ActivityQuery,
  AgentInvokeRequest,
  Balance,
  Grant,
  T3Environment,
  T3Gateway,
  T3Session,
  UsageEntry,
  UsagePage,
} from "../src/t3/gateway.js";
import { getTemplate } from "../src/templates.js";

export const TID = "ab".repeat(20);

/**
 * Base-unit costs measured on Terminal 3 testnet on 14 Dec 2026 (balance
 * before minus after, Sealkit e2e on the vault): register, map, grant, store,
 * check, fundFee. Not measured (stand-ins): seal, org, agent. agentCall: an
 * agent funded 5 credits ran exactly one check, so one call is at most 5.
 */
export const COST = {
  register: 1_350_116_309,
  map: 70_097_440,
  seal: 10_000_000,
  grant: 190_608_543,
  store: 90_098_749,
  check: 40_106_772,
  fundFee: 0,
  org: 30_000_000,
  agent: 30_000_000,
  agentCall: 4_000_000,
};
export const DID = `did:t3n:${TID}`;
export const AGENT = `did:t3n:${"cd".repeat(20)}`;
export const ORG = `did:t3n:${"ef".repeat(20)}`;
export const API_KEY = `0x${"1f".repeat(32)}`;
export const AGENT_KEY = "t3n_key_secretagentkey123";
export const DUFFEL_KEY = "duffel_test_abcdefghijklmnop";

export async function tmp(): Promise<string> {
  return mkdtemp(join(tmpdir(), "sealkit-test-"));
}

type Method = keyof T3Session | "signIn" | "invokeAsAgent";

/** In-memory Terminal 3: enough state to exercise every tool, with per-method failure injection. */
export class FakeT3 implements T3Gateway {
  balance = 20_000 * 1_000_000;
  /**
   * Costs in base units, shaped like Terminal 3 testnet on 14 Dec 2026: balance
   * moves on every metered step while getUsage returns no entries.
   */
  costs = { register: COST.register, map: COST.map, seal: COST.seal, grant: COST.grant, store: COST.store, check: COST.check, fundFee: COST.fundFee, org: COST.org, agent: COST.agent, agentCall: COST.agentCall };
  agentBalance = 0;
  orgs: string[] = [];
  agents: { did: string; org: string; name: string }[] = [];
  contracts = new Map<string, { version: string; id: number }>();
  maps = new Map<string, number[]>();
  secrets = new Map<string, string>();
  grants: Grant[] = [];
  funded: { did: string; amount: number }[] = [];
  selfCalls: { contract: string; version: string; functionName: string; input: unknown }[] = [];
  agentCalls: { key: string; request: AgentInvokeRequest }[] = [];
  activity: ActivityEntry[] = [];
  usage: UsageEntry[] = [];
  signIns = 0;
  nextId = 41;
  fail: Partial<Record<Method, unknown>> = {};
  failOnce: Partial<Record<Method, unknown>> = {};
  activityPageSize = 200;
  agentResult: unknown = { offers: [{ id: "off_1", total_amount: "199.00", total_currency: "GBP", passenger_ids: ["pas_1"] }] };
  selfResult: unknown = { saved: true, has_passport: true };

  private check(m: Method): void {
    const once = this.failOnce[m];
    if (once !== undefined) {
      delete this.failOnce[m];
      throw once;
    }
    const f = this.fail[m];
    if (f !== undefined) throw f;
  }

  signIn(apiKey: string, env: T3Environment): Promise<T3Session> {
    this.check("signIn");
    if (apiKey !== API_KEY || env !== "testnet") throw new SealkitError("T3_AUTH", "bad key", "fix");
    this.signIns++;
    return Promise.resolve(this.session());
  }

  invokeAsAgent(key: string, _env: T3Environment, request: AgentInvokeRequest): Promise<unknown> {
    this.check("invokeAsAgent");
    if (this.agentBalance < this.costs.agentCall) {
      this.activity.push({ ...entry(this.activity.length + 1, request.contract, request.functionName, "agent", AGENT, request.piiDid), outcome: "denied" });
      throw new SealkitError("INSUFFICIENT_CREDIT", "agent call: the calling DID is out of credit (HTTP 403, insufficient_credit).", "top up");
    }
    this.agentBalance -= this.costs.agentCall;
    this.agentCalls.push({ key, request });
    this.activity.push(entry(this.activity.length + 1, request.contract, request.functionName, "agent", AGENT, request.piiDid));
    return Promise.resolve(this.agentResult);
  }

  session(): T3Session {
    const self = this;
    const s: T3Session = {
      tenantDid: DID,
      async getBalance(): Promise<Balance> {
        self.check("getBalance");
        return { available: self.balance, reserved: 0, creditExhausted: self.balance === 0 };
      },
      async myOrgs() {
        self.check("myOrgs");
        return [...self.orgs];
      },
      async createOrganisation(name: string) {
        self.check("createOrganisation");
        self.balance -= self.costs.org;
        const did = name === "Sealkit apps" ? ORG : `did:t3n:${"99".repeat(20)}`;
        self.orgs.push(did);
        return did;
      },
      async createAgent(org: string, name: string) {
        self.check("createAgent");
        self.balance -= self.costs.agent;
        self.agents.push({ did: AGENT, org, name });
        return { agentDid: AGENT, apiKey: AGENT_KEY };
      },
      async fundAgent(did: string, amount: number) {
        self.check("fundAgent");
        self.balance -= amount + self.costs.fundFee;
        self.agentBalance += amount;
        self.funded.push({ did, amount });
        return { seqNo: 7 };
      },
      async getContractVersion(contract: string) {
        self.check("getContractVersion");
        return self.contracts.get(contract)?.version ?? null;
      },
      async registerContract(input: { tail: string; version: string; wasm: Uint8Array }) {
        self.check("registerContract");
        const name = `z:${TID}:${input.tail}`;
        const id = self.nextId++;
        self.contracts.set(name, { version: input.version, id });
        self.balance -= self.costs.register;
        return { name, contractId: id };
      },
      async upsertPrivateMap(tail: string, ids: number[]) {
        self.check("upsertPrivateMap");
        self.balance -= self.costs.map;
        const existed = self.maps.has(tail);
        self.maps.set(tail, ids);
        return existed ? "updated" : "created";
      },
      async sealSecret(map: string, key: string, value: string) {
        self.check("sealSecret");
        self.balance -= self.costs.seal;
        self.secrets.set(`${map}/${key}`, value);
      },
      async grant(grants: Grant[]) {
        self.check("grant");
        self.balance -= self.costs.grant;
        self.grants.push(...grants);
      },
      async executeSelf(input) {
        self.check("executeSelf");
        self.balance -= input.functionName === "store" || input.functionName === "save-traveller" ? self.costs.store : self.costs.check;
        self.selfCalls.push(input);
        self.activity.push(entry(self.activity.length + 1, input.contract, input.functionName, "human", DID, DID));
        return self.selfResult;
      },
      async getActivityLog(q: ActivityQuery): Promise<ActivityPage> {
        self.check("getActivityLog");
        const all = [...self.activity].filter((e) => q.contract === undefined || e.contract.includes(q.contract)).sort((a, b) => b.seq_no - a.seq_no);
        const from = q.before_seq === undefined ? all : all.filter((e) => e.seq_no <= q.before_seq!);
        const n = Math.min(q.limit ?? 200, self.activityPageSize);
        const page = from.slice(0, n);
        const rest = from.slice(n);
        return { entries: page, next_seq: rest[0]?.seq_no ?? null };
      },
      async getUsage(opts: { limit?: number; after_seq?: number }): Promise<UsagePage> {
        self.check("getUsage");
        const all = [...self.usage].sort((a, b) => b.seq_no - a.seq_no).filter((u) => opts.after_seq === undefined || u.seq_no <= opts.after_seq);
        const n = opts.limit ?? 50;
        const rest = all.slice(n);
        return { balance: { available: self.balance, reserved: 0, creditExhausted: false }, entries: all.slice(0, n), next_cursor: rest[0]?.seq_no ?? null };
      },
    };
    return s;
  }
}

export function entry(seq: number, contract: string, fn: string, caller: ActivityEntry["caller_type"], actor: string, onBehalfOf: string): ActivityEntry {
  return {
    seq_no: seq,
    hash: seq.toString(16).padStart(64, "0"),
    timestamp_ms: 1_765_000_000_000 + seq * 1000,
    caller_type: caller,
    actor,
    on_behalf_of: onBehalfOf,
    org: ORG,
    contract,
    function: fn,
    outcome: "success",
  };
}

/** Records every command; simulates git (fetching a sample) and cargo (writing the wasm). */
export class FakeRunner implements Runner {
  calls: { cmd: string; args: readonly string[]; cwd: string | undefined }[] = [];
  targets = "aarch64-apple-darwin\nwasm32-wasip2\n";
  headOverride: string | undefined;
  fail: Partial<Record<string, unknown>> = {};

  async run(cmd: string, args: readonly string[], opts?: RunOptions): Promise<RunResult> {
    this.calls.push({ cmd, args, cwd: opts?.cwd });
    const f = this.fail[`${cmd} ${args[0] ?? ""}`] ?? this.fail[cmd];
    if (f !== undefined) throw f;
    const cwd = opts?.cwd ?? "";
    if (cmd === "rustup") return { stdout: this.targets, stderr: "" };
    if (cmd === "git" && args[0] === "fetch") {
      const commit = args.at(-1)!;
      const t = ["flight", "vault"].map((id) => getTemplate(id)!).find((x) => x.upstream.commit === commit)!;
      await writeFile(join(cwd, "Cargo.toml"), `[package]\nname = "${t.id}"\n`);
      await mkdir(join(cwd, "examples"), { recursive: true });
      await writeFile(join(cwd, "examples", t.id === "flight" ? "traveller.json" : "customer.json"), JSON.stringify({ title: "ms" }));
      if (t.id === "vault") await writeFile(join(cwd, "examples", "rules.json"), JSON.stringify({ rules: { min_age: 18 } }));
      this.fetched = commit;
      return { stdout: "", stderr: "" };
    }
    if (cmd === "git" && args[0] === "rev-parse") return { stdout: `${this.headOverride ?? this.fetched ?? ""}\n`, stderr: "" };
    if (cmd === "cargo" && args[0] === "build") {
      const manifest = JSON.parse(await import("node:fs/promises").then((fs) => fs.readFile(join(cwd, ".sealkit.json"), "utf8"))) as { template: string };
      const t = getTemplate(manifest.template)!;
      await mkdir(dirname(join(cwd, t.wasmPath)), { recursive: true });
      await writeFile(join(cwd, t.wasmPath), new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
      return { stdout: "", stderr: "Finished" };
    }
    return { stdout: `${cmd} 1.0.0\n`, stderr: "" };
  }

  fetched: string | undefined;
}

export interface Harness {
  ctx: ToolContext;
  t3: FakeT3;
  runner: FakeRunner;
  fetchCalls: { url: string; init?: Parameters<FetchFn>[1] }[];
  setFetch: (fn: FetchFn) => void;
}

export function harness(env: Record<string, string | undefined> = {}): Harness {
  const t3 = new FakeT3();
  const runner = new FakeRunner();
  const fetchCalls: Harness["fetchCalls"] = [];
  let impl: FetchFn = () => Promise.reject(new Error("no fetch configured"));
  const deps: ToolDeps = {
    gateway: t3,
    runner,
    fetch: (url, init) => {
      fetchCalls.push({ url, ...(init !== undefined && { init }) });
      return impl(url, init);
    },
    now: () => new Date("2026-12-14T10:00:00Z"),
    env,
    sleep: () => Promise.resolve(),
  };
  return { ctx: new ToolContext(deps), t3, runner, fetchCalls, setFetch: (fn) => (impl = fn) };
}

export async function writeEnv(dir: string, values: Record<string, string>): Promise<void> {
  await writeFile(join(dir, ".env"), Object.entries(values).map(([k, v]) => `${k}=${v}`).join("\n") + "\n");
}

export function jsonResponse(status: number, body: unknown): ReturnType<FetchFn> {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, text: () => Promise.resolve(typeof body === "string" ? body : JSON.stringify(body)) });
}

export async function call(h: Harness, name: string, args: Record<string, unknown>): Promise<{ ok: boolean; body: Record<string, unknown>; text: string }> {
  const def = TOOLS.find((t) => t.name === name) as AnyToolDef;
  const parsed = z.object(def.input).parse(args);
  const res = await runTool(def, parsed, h.ctx);
  const text = res.content[0]!.text;
  return { ok: res.isError !== true, body: JSON.parse(text) as Record<string, unknown>, text };
}

