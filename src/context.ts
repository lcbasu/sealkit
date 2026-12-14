import { readFile, writeFile, stat, rename } from "node:fs/promises";
import { isAbsolute, join, normalize, resolve, relative, sep } from "node:path";
import { z } from "zod";
import { SealkitError, errorMessage, isSealkitError } from "./errors.js";
import { readEnvFile, upsertEnvFile } from "./env-file.js";
import type { Runner } from "./exec.js";
import { Redactor } from "./redact.js";
import type { T3Environment, T3Gateway, T3Session } from "./t3/gateway.js";
import { getTemplate, type Template } from "./templates.js";

export type FetchFn = (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
}>;

export interface ToolDeps {
  gateway: T3Gateway;
  runner: Runner;
  fetch: FetchFn;
  now: () => Date;
  /** Process environment; the project's .env fills keys missing here. */
  env: Readonly<Record<string, string | undefined>>;
  sleep: (ms: number) => Promise<void>;
}

/** Per-server state: the redactor and a short-lived session cache, so a run of tools signs in once. */
export class ToolContext {
  readonly redactor = new Redactor();
  private readonly sessions = new Map<string, { session: T3Session; at: number }>();
  static readonly SESSION_TTL_MS = 10 * 60_000;

  constructor(readonly deps: ToolDeps) {}

  async projectEnv(projectDir: string): Promise<Record<string, string>> {
    const file = await readEnvFile(projectDir);
    const merged: Record<string, string> = { ...file };
    for (const [k, v] of Object.entries(this.deps.env)) if (v !== undefined && v !== "") merged[k] = v;
    for (const k of SECRET_ENV_KEYS) this.redactor.add(merged[k]);
    for (const [k, v] of Object.entries(merged)) if (/(_API_KEY|_TOKEN|_SECRET)$/.test(k)) this.redactor.add(v);
    return merged;
  }

  environment(env: Record<string, string>): T3Environment {
    const name = env.T3N_ENV ?? "testnet";
    if (name !== "testnet") {
      throw new SealkitError("UNSUPPORTED_ENV", `T3N_ENV=${name} is not supported. Sealkit runs on Terminal 3 testnet only.`, "Remove T3N_ENV from .env or set it to testnet.");
    }
    return "testnet";
  }

  requireEnv(env: Record<string, string>, key: string, hint: string): string {
    const v = env[key]?.trim();
    if (v === undefined || v === "") throw new SealkitError("CONFIG_MISSING", `${key} is not set in the project's .env or the environment.`, hint);
    return v;
  }

  async session(projectDir: string): Promise<{ session: T3Session; env: Record<string, string>; t3env: T3Environment }> {
    const env = await this.projectEnv(projectDir);
    const t3env = this.environment(env);
    const apiKey = this.requireEnv(env, "T3N_API_KEY", T3N_KEY_HINT);
    const cached = this.sessions.get(apiKey);
    if (cached !== undefined && this.deps.now().getTime() - cached.at < ToolContext.SESSION_TTL_MS) return { session: cached.session, env, t3env };
    const session = await this.deps.gateway.signIn(apiKey, t3env);
    this.sessions.set(apiKey, { session, at: this.deps.now().getTime() });
    return { session, env, t3env };
  }

  dropSessions(): void {
    this.sessions.clear();
  }

  /**
   * Run a spending step and record what it cost the developer, measured as the
   * balance before minus after. Terminal 3 testnet's usage feed (getUsage)
   * returns no entries, so balance deltas are the only reliable meter; reads
   * of the balance are free (measured: 0 base units). Failed attempts are
   * recorded too, because Terminal 3 charges on attempt.
   */
  async metered<T>(projectDir: string, session: T3Session, step: string, fn: () => Promise<T>, transfer = 0): Promise<{ result: T; charged: number }> {
    const before = (await this.retryRead(() => session.getBalance())).available;
    let failed = false;
    try {
      const result = await fn();
      const charged = await this.recordSpend(projectDir, session, step, before, transfer, false);
      return { result, charged };
    } catch (err) {
      failed = true;
      throw err;
    } finally {
      if (failed) await this.recordSpend(projectDir, session, step, before, 0, true).catch(() => undefined);
    }
  }

  private async recordSpend(projectDir: string, session: T3Session, step: string, before: number, transfer: number, failed: boolean): Promise<number> {
    const after = (await this.retryRead(() => session.getBalance())).available;
    const charged = Math.max(0, before - after - transfer);
    const { manifest } = await readManifest(projectDir);
    manifest.spend = [
      ...(manifest.spend ?? []),
      { step, charged, ...(transfer > 0 && { transfer }), ...(failed && { failed: true }), at: this.deps.now().toISOString() },
    ];
    await writeManifest(projectDir, manifest);
    return charged;
  }

  /** Retry an idempotent read on transient failures only (never a billable write or agent call). */
  async retryRead<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
    let last: unknown;
    for (let i = 0; i < attempts; i++) {
      try {
        return await fn();
      } catch (err) {
        last = err;
        if (!isTransient(err) || i === attempts - 1) throw err;
        await this.deps.sleep(250 * 2 ** i);
      }
    }
    /* c8 ignore next */
    throw last;
  }
}

export const SECRET_ENV_KEYS = ["T3N_API_KEY", "AGENT_API_KEY", "DUFFEL_API_KEY", "SEALKIT_TRACTION_TOKEN"] as const;

export const T3N_KEY_HINT =
  "Claim a free key and test credits at https://www.terminal3.io/claim-page (shown once), then add T3N_API_KEY=<key> to the project's .env in your own editor. Never paste it into the chat.";

export function isTransient(err: unknown): boolean {
  if (isSealkitError(err)) return err.retryable;
  return /fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|HTTP 50[234]/i.test(errorMessage(err));
}

/** zod schema for an absolute project directory. */
export const projectDirSchema = z
  .string()
  .min(2)
  .max(1024)
  .refine((p) => isAbsolute(p), "projectDir must be an absolute path")
  .refine((p) => !p.includes("\0"), "projectDir contains a NUL byte")
  .transform((p) => normalize(p))
  .refine((p) => p !== sep, "projectDir must not be the filesystem root")
  .describe("Absolute path of the agent project folder (created by sealkit_scaffold).");

/** Resolve a path a tool was given relative to the project, refusing anything that escapes it. */
export function resolveInside(projectDir: string, rel: string): string {
  if (isAbsolute(rel)) throw new SealkitError("INVALID_INPUT", "Paths must be relative to the project folder.", "Pass a path like examples/traveller.json.");
  const full = resolve(projectDir, rel);
  const r = relative(projectDir, full);
  if (r === "" || r.startsWith("..") || isAbsolute(r)) throw new SealkitError("INVALID_INPUT", `Path ${rel} is outside the project folder.`, "Pass a path inside the project folder.");
  return full;
}

export async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** One spending step, measured as the developer's balance before minus after (getBalance reads are free). Base units. */
export interface SpendEntry {
  step: string;
  /** Credits consumed by the step itself (base units), excluding any transfer to the agent. */
  charged: number;
  /** Credits moved to the agent in this step (base units), if any. */
  transfer?: number;
  failed?: boolean;
  at: string;
}

/** Sealkit's estimate of the agent's balance: Terminal 3 has no call that reads an agent's balance. Base units. */
export interface AgentLedger {
  did: string;
  funded: number;
  estSpent: number;
  calls: number;
}

export interface Manifest {
  sealkit: 1;
  template: Template["id"];
  upstream: { repo: string; commit: string; licence: string };
  tail: string;
  version: string;
  scaffoldedAt: string;
  registered?: { name: string; version: string; contractId: number; at: string };
  traction?: { appId: string; pageUrl: string };
  spend?: SpendEntry[];
  agentLedger?: AgentLedger;
  /** Maps last pointed at this contract id (skips a metered map-update on re-runs). */
  maps?: { contractId: number; tails: string[] };
  /** Last grant written (skips a metered delegation update on re-runs while it is unchanged and fresh). */
  granted?: { agent: string; contract: string; functions: string[]; hosts: string[]; at: string };
}

const manifestSchema = z.object({
  sealkit: z.literal(1),
  template: z.enum(["flight", "vault"]),
  upstream: z.object({ repo: z.string(), commit: z.string(), licence: z.string() }),
  tail: z.string(),
  version: z.string(),
  scaffoldedAt: z.string(),
  registered: z.object({ name: z.string(), version: z.string(), contractId: z.number().int().nonnegative(), at: z.string() }).optional(),
  traction: z.object({ appId: z.string(), pageUrl: z.string() }).optional(),
  spend: z
    .array(
      z.object({
        step: z.string(),
        charged: z.number(),
        transfer: z.number().optional(),
        failed: z.boolean().optional(),
        at: z.string(),
      }),
    )
    .optional(),
  agentLedger: z.object({ did: z.string(), funded: z.number(), estSpent: z.number(), calls: z.number().int() }).optional(),
  maps: z.object({ contractId: z.number().int(), tails: z.array(z.string()) }).optional(),
  granted: z.object({ agent: z.string(), contract: z.string(), functions: z.array(z.string()), hosts: z.array(z.string()), at: z.string() }).optional(),
});

export const MANIFEST = ".sealkit.json";

export async function readManifest(projectDir: string): Promise<{ manifest: Manifest; template: Template }> {
  let text: string;
  try {
    text = await readFile(join(projectDir, MANIFEST), "utf8");
  } catch {
    throw new SealkitError("NOT_SCAFFOLDED", `${projectDir} is not a Sealkit project (no ${MANIFEST}).`, "Run sealkit_scaffold first with this projectDir.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new SealkitError("NOT_SCAFFOLDED", `${MANIFEST} is not valid JSON.`, "Restore it from git or run sealkit_scaffold into a new folder.");
  }
  const result = manifestSchema.safeParse(parsed);
  if (!result.success) throw new SealkitError("NOT_SCAFFOLDED", `${MANIFEST} has an unexpected shape.`, "Restore it from git or run sealkit_scaffold into a new folder.");
  const manifest = result.data as Manifest;
  const template = getTemplate(manifest.template) as Template;
  return { manifest, template };
}

export async function writeManifest(projectDir: string, manifest: Manifest): Promise<void> {
  const path = join(projectDir, MANIFEST);
  const tmp = `${path}.tmp`;
  await writeFile(tmp, JSON.stringify(manifest, null, 2) + "\n");
  await rename(tmp, path);
}

export { upsertEnvFile };
