/**
 * The traction snapshot: what a Sealkit app reports about its own usage on
 * Terminal 3, computed from the developer's activity log and usage feed. Shared
 * by the MCP tool (which computes it) and the traction Worker (which validates
 * and renders it), so both agree on one shape.
 */
import { z } from "zod";

export const HEX64 = /^[0-9a-f]{64}$/;

export const receiptSchema = z.object({
  seq: z.number().int().nonnegative(),
  hash: z.string().regex(HEX64),
  at: z.iso.datetime(),
  function: z.string().min(1).max(64),
  outcome: z.enum(["success", "denied", "error"]),
  caller: z.enum(["agent", "human", "service"]),
  actor: z.string().max(40),
  onBehalfOf: z.string().max(40),
});

export const snapshotSchema = z.object({
  v: z.literal(1),
  network: z.literal("testnet"),
  app: z.object({
    name: z.string().min(1).max(80),
    template: z.string().min(1).max(32),
    contract: z.string().regex(/^z:[0-9a-f]{40}:[A-Za-z0-9_.-]{1,128}$/),
  }),
  generatedAt: z.iso.datetime(),
  uniqueDids: z.number().int().nonnegative(),
  customers: z.number().int().nonnegative(),
  agents: z.number().int().nonnegative(),
  calls: z.object({
    total: z.number().int().nonnegative(),
    success: z.number().int().nonnegative(),
    denied: z.number().int().nonnegative(),
    error: z.number().int().nonnegative(),
  }),
  byFunction: z.record(z.string().max(64), z.number().int().nonnegative()).refine((r) => Object.keys(r).length <= 32, "too many functions"),
  credits: z.object({ developerCharges: z.number().nonnegative(), note: z.string().max(300) }),
  firstCallAt: z.iso.datetime().optional(),
  lastCallAt: z.iso.datetime().optional(),
  truncated: z.boolean(),
  receipts: z.array(receiptSchema).max(25),
});

export type Snapshot = z.infer<typeof snapshotSchema>;

export interface SnapshotEntry {
  seq_no: number;
  hash: string;
  timestamp_ms: number;
  caller_type: "agent" | "human" | "service";
  actor: string;
  on_behalf_of: string;
  function: string;
  outcome: "success" | "denied" | "error";
}

export interface SnapshotUsage {
  kind: string;
  amount: number;
  direction: "in" | "out";
  reason?: { kind: string; script_name?: string; map?: string } | null;
}

export function shortDid(did: string): string {
  const m = /^did:t3n:([0-9a-fA-F]{40})$/.exec(did);
  if (m?.[1] === undefined) return did.length > 24 ? `${did.slice(0, 14)}…${did.slice(-4)}` : did;
  return `did:t3n:${m[1].slice(0, 6)}…${m[1].slice(-4)}`;
}

/** A charge's script_name belongs to the contract when it names it exactly or with a version/function suffix. */
export function chargeMatches(scriptName: string, contract: string): boolean {
  return scriptName === contract || scriptName.startsWith(`${contract}@`) || scriptName.startsWith(`${contract}:`) || scriptName.startsWith(`${contract}/`);
}

export const CREDITS_NOTE =
  "Charges billed to the developer's own DID for this app (registration, storage, self calls). Calls billed to agent DIDs are not readable through the SDK.";

export function computeSnapshot(input: {
  name: string;
  template: string;
  contract: string;
  maps: readonly string[];
  entries: readonly SnapshotEntry[];
  usage: readonly SnapshotUsage[];
  truncated: boolean;
  now: Date;
}): Snapshot {
  const dids = new Set<string>();
  const customers = new Set<string>();
  const agents = new Set<string>();
  const calls = { total: 0, success: 0, denied: 0, error: 0 };
  const byFunction: Record<string, number> = {};
  let first: number | undefined;
  let last: number | undefined;
  for (const e of input.entries) {
    dids.add(e.actor);
    dids.add(e.on_behalf_of);
    customers.add(e.on_behalf_of);
    if (e.caller_type === "agent") agents.add(e.actor);
    calls.total++;
    calls[e.outcome]++;
    byFunction[e.function] = (byFunction[e.function] ?? 0) + 1;
    first = first === undefined ? e.timestamp_ms : Math.min(first, e.timestamp_ms);
    last = last === undefined ? e.timestamp_ms : Math.max(last, e.timestamp_ms);
  }
  let charged = 0;
  for (const u of input.usage) {
    if (u.kind !== "charge" || u.direction !== "out" || u.reason == null) continue;
    const r = u.reason;
    const forContract = (r.kind === "contract_register" || r.kind === "invocation") && r.script_name !== undefined && chargeMatches(r.script_name, input.contract);
    const forMap = r.kind === "kv_bytes" && r.map !== undefined && input.maps.includes(r.map);
    if (forContract || forMap) charged += u.amount;
  }
  const receipts = [...input.entries]
    .sort((a, b) => b.seq_no - a.seq_no)
    .slice(0, 25)
    .map((e) => ({
      seq: e.seq_no,
      hash: e.hash.toLowerCase(),
      at: new Date(e.timestamp_ms).toISOString(),
      function: e.function.slice(0, 64),
      outcome: e.outcome,
      caller: e.caller_type,
      actor: shortDid(e.actor),
      onBehalfOf: shortDid(e.on_behalf_of),
    }));
  return {
    v: 1,
    network: "testnet",
    app: { name: input.name, template: input.template, contract: input.contract },
    generatedAt: input.now.toISOString(),
    uniqueDids: dids.size,
    customers: customers.size,
    agents: agents.size,
    calls,
    byFunction,
    credits: { developerCharges: Math.round(charged) / 1_000_000, note: CREDITS_NOTE },
    ...(first !== undefined && { firstCallAt: new Date(first).toISOString() }),
    ...(last !== undefined && { lastCallAt: new Date(last).toISOString() }),
    truncated: input.truncated,
    receipts,
  };
}

export function shareText(s: Snapshot): string {
  return `I just shipped "${s.app.name}", a private-data agent on @terminal3io: ${s.uniqueDids} unique DIDs, ${s.calls.total} calls, every one on the ledger. Built with Sealkit.`;
}

export function shareUrl(s: Snapshot, pageUrl: string): string {
  const params = new URLSearchParams({ text: shareText(s), url: pageUrl });
  return `https://x.com/intent/post?${params.toString()}`;
}
