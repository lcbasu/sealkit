/**
 * The seam between Sealkit's tools and Terminal 3. Tools depend only on these
 * interfaces; `sdk-gateway.ts` implements them over @terminal3/t3n-sdk and the
 * tests implement them with an in-memory fake. Shapes mirror the SDK's own
 * types (see docs/research.html for the type file references).
 */
export type T3Environment = "testnet";

export interface Balance {
  /** Spendable balance in base units (1 credit = 1,000,000). */
  available: number;
  reserved: number;
  creditExhausted: boolean;
}

export interface Grant {
  grantee: string;
  contract_id: string;
  function: string;
  scopes: [];
  allowed_hosts: string[];
}

export interface ActivityEntry {
  seq_no: number;
  hash: string;
  timestamp_ms: number;
  caller_type: "agent" | "human" | "service";
  actor: string;
  on_behalf_of: string;
  org: string;
  contract: string;
  function: string;
  outcome: "success" | "denied" | "error";
  custom?: Record<string, string>;
}

export interface ActivityPage {
  entries: ActivityEntry[];
  next_seq: number | null;
}

export interface ActivityQuery {
  limit?: number;
  before_seq?: number;
  contract?: string;
  from_ms?: number;
}

export type ChargeReason =
  | { kind: "contract_register"; script_name: string; version: string }
  | { kind: "invocation"; script_name: string; function: string }
  | { kind: "kv_bytes"; map: string }
  | { kind: "cas_bytes"; backend: string }
  | { kind: "outbox_egress"; upstream: string };

export interface UsageEntry {
  seq_no: number;
  kind: string;
  amount: number;
  timestamp_ms: number;
  direction: "in" | "out";
  reason?: ChargeReason | null;
}

export interface UsagePage {
  balance: Balance;
  entries: UsageEntry[];
  next_cursor: number | null;
}

/** An authenticated session as the developer (their own T3 DID). */
export interface T3Session {
  readonly tenantDid: string;
  getBalance(): Promise<Balance>;
  myOrgs(): Promise<string[]>;
  createOrganisation(name: string): Promise<string>;
  createAgent(orgDid: string, name: string): Promise<{ agentDid: string; apiKey: string }>;
  fundAgent(agentDid: string, baseUnits: number): Promise<{ seqNo: number }>;
  /** Current registered version of a canonical contract name, or null if it is not registered. */
  getContractVersion(contract: string): Promise<string | null>;
  registerContract(input: { tail: string; version: string; wasm: Uint8Array }): Promise<{ name: string; contractId: number }>;
  /** Create a private map readable and writable only by `contractIds`, or move an existing one to them. */
  upsertPrivateMap(tail: string, contractIds: number[]): Promise<"created" | "updated">;
  sealSecret(mapTail: string, key: string, value: string): Promise<void>;
  grant(grants: Grant[]): Promise<void>;
  executeSelf(input: { contract: string; version: string; functionName: string; input: unknown }): Promise<unknown>;
  getActivityLog(query: ActivityQuery): Promise<ActivityPage>;
  getUsage(opts: { limit?: number; after_seq?: number }): Promise<UsagePage>;
}

export interface AgentInvokeRequest {
  contract: string;
  version: string;
  functionName: string;
  piiDid: string;
  input: unknown;
}

export interface T3Gateway {
  signIn(apiKey: string, env: T3Environment): Promise<T3Session>;
  /** Call a contract as the org agent with its API key (stateless; no session). */
  invokeAsAgent(agentApiKey: string, env: T3Environment, request: AgentInvokeRequest): Promise<unknown>;
}

export const BASE_UNITS_PER_CREDIT = 1_000_000;

export function canonicalContract(tenantDid: string, tail: string): string {
  return `z:${tenantDid.replace(/^did:t3n:/, "")}:${tail}`;
}
