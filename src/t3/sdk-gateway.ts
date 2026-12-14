/**
 * The real Terminal 3 gateway, over @terminal3/t3n-sdk 5.47.1. Every call here
 * exists in the package's published types (node_modules/@terminal3/t3n-sdk/
 * dist/index.d.ts and @terminal3/t3n-client/dist/index.d.ts); the sign-in
 * sequence is the one in the Terminal 3 Quickstart and the z-tenant-flight
 * starter. Unit tests mock the SDK module and assert these exact call shapes.
 */
import {
  T3nClient,
  TenantClient,
  setEnvironment,
  loadWasmComponent,
  resolveTrustAnchor,
  eth_get_address,
  metamask_sign,
  createEthAuthInput,
  getNodeUrl,
  getContractVersion,
  invoke,
  InvokeError,
  RpcError,
  AuthenticationError,
  HandshakeError,
  type BoundGrant,
} from "@terminal3/t3n-sdk";
import { InsufficientCreditError } from "@terminal3/t3n-client";
import { SealkitError, errorMessage } from "../errors.js";
import type { ActivityPage, ActivityQuery, AgentInvokeRequest, Balance, Grant, T3Environment, T3Gateway, T3Session, UsagePage } from "./gateway.js";

const HEX_KEY = /^(0x)?[0-9a-fA-F]{64}$/;

export function assertApiKeyFormat(apiKey: string): void {
  if (!HEX_KEY.test(apiKey)) {
    throw new SealkitError(
      "CONFIG_MISSING",
      "T3N_API_KEY is not in the expected format (a 64-hex-character key from the Terminal 3 claim page).",
      "Copy the key from https://www.terminal3.io/claim-page into the project's .env as T3N_API_KEY=... yourself. Never paste it into the chat.",
    );
  }
}

/** Translate SDK errors into typed Sealkit errors. Messages carry no request data. */
export function mapT3Error(err: unknown, action: string): SealkitError {
  if (err instanceof SealkitError) return err;
  if (err instanceof InsufficientCreditError) {
    return new SealkitError(
      "INSUFFICIENT_CREDIT",
      `${action}: not enough credit on ${err.account} (required ${err.required.toString()} base units, available ${err.available.toString()}).`,
      "Top up: your own balance comes from the claim page; an agent is funded from yours with sealkit_fund_agent. Do not retry until topped up.",
      { cause: err },
    );
  }
  if (err instanceof InvokeError) {
    if (err.reason === "insufficient_credit") {
      return new SealkitError(
        "INSUFFICIENT_CREDIT",
        `${action}: the node refused the call: the calling DID is out of credit (HTTP ${String(err.status ?? "?")}, insufficient_credit).`,
        "For an agent: sealkit_test_call tops it up automatically (unless SEALKIT_AUTO_TOPUP=off), or run sealkit_fund_agent. For you: claim more test credits.",
        { cause: err },
      );
    }
    if (err.status === 403) {
      return new SealkitError(
        "AGENT_FORBIDDEN",
        `${action}: the node refused the agent's call (HTTP 403${err.reason === undefined ? "" : `, ${err.reason}`}).`,
        "Usually the agent is out of credit (run sealkit_fund_agent) or not granted this function (run sealkit_grant). The SDK drops the node's error body by design, so it cannot say which.",
        { cause: err },
      );
    }
    return new SealkitError(
      "T3_RPC",
      `${action}: ${err.message}${err.reason === undefined ? "" : ` (${err.reason})`}.`,
      err.status === 503 ? "The node asked for a retry (write conflict). Run the step again." : "Check your network and the Terminal 3 status, then run the step again.",
      { retryable: err.status === 503, cause: err },
    );
  }
  if (err instanceof AuthenticationError || err instanceof HandshakeError) {
    return new SealkitError("T3_AUTH", `${action}: could not sign in to Terminal 3 (${err.message}).`, "Check T3N_API_KEY in .env is the key from the claim page, and that you are on testnet.", {
      cause: err,
    });
  }
  if (err instanceof RpcError) {
    const detail = err.detail ?? err.message;
    return new SealkitError("T3_RPC", `${action}: ${detail}${err.reason === undefined ? "" : ` (${err.reason})`}.`, rpcHint(detail), { cause: err });
  }
  return new SealkitError("T3_RPC", `${action}: ${errorMessage(err)}`, rpcHint(errorMessage(err)), { cause: err });
}

function rpcHint(detail: string): string {
  if (/not higher than current version/i.test(detail)) return "This version is already registered. Raise the version (e.g. 0.7.1) to register a new build.";
  if (/egress/i.test(detail)) return "The grant does not allow this host. Run sealkit_grant with the exact host the contract calls.";
  if (/access denied/i.test(detail)) return "The map ACL does not include this contract id. Run sealkit_register again to move the maps to the current contract id.";
  if (/tenant not found/i.test(detail)) return "Your DID is not admitted as a tenant yet. Claim your key at https://www.terminal3.io/claim-page first.";
  return "See https://docs.terminal3.io/developers/adk/tips/common-errors for this message.";
}

function isAlreadyExists(err: unknown): boolean {
  return /already.?exists/i.test(errorMessage(err));
}

function isNotRegistered(err: unknown): boolean {
  return /not.?registered|not.?found|404/i.test(errorMessage(err));
}

async function guard<T>(action: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw mapT3Error(err, action);
  }
}

class SdkSession implements T3Session {
  constructor(
    private readonly t3n: T3nClient,
    private readonly tenant: TenantClient,
    readonly tenantDid: string,
  ) {}

  getBalance(): Promise<Balance> {
    return guard("read balance", async () => {
      const b = await this.t3n.getBalance();
      return { available: b.available, reserved: b.reserved, creditExhausted: b.credit_exhausted };
    });
  }

  myOrgs(): Promise<string[]> {
    return guard("list organisations", async () => (await this.t3n.myOrgs()).map((d) => d.value));
  }

  createOrganisation(name: string): Promise<string> {
    return guard("create organisation", async () => (await this.t3n.createOrganisation(name)).value);
  }

  createAgent(orgDid: string, name: string): Promise<{ agentDid: string; apiKey: string }> {
    return guard("create agent", async () => {
      const a = await this.t3n.createAgent(orgDid, name);
      return { agentDid: a.agentDid.value, apiKey: a.apiKey };
    });
  }

  fundAgent(agentDid: string, baseUnits: number): Promise<{ seqNo: number }> {
    return guard("fund agent", () => this.t3n.fundAgent(agentDid, baseUnits, { note: "sealkit" }));
  }

  getContractVersion(contract: string): Promise<string | null> {
    return guard("look up contract version", async () => {
      try {
        return await getContractVersion(getNodeUrl(), contract);
      } catch (err) {
        if (isNotRegistered(err)) return null;
        throw err;
      }
    });
  }

  registerContract(input: { tail: string; version: string; wasm: Uint8Array }): Promise<{ name: string; contractId: number }> {
    return guard("register contract", async () => {
      const r = await this.tenant.contracts.register({ tail: input.tail, version: input.version, wasm: input.wasm });
      return { name: r.name, contractId: r.contract_id };
    });
  }

  upsertPrivateMap(tail: string, contractIds: number[]): Promise<"created" | "updated"> {
    return guard(`create map ${tail}`, async () => {
      const acl = { readers: { only: contractIds }, writers: { only: contractIds } };
      try {
        await this.tenant.maps.create({ tail, visibility: "private", ...acl });
        return "created" as const;
      } catch (err) {
        if (!isAlreadyExists(err)) throw err;
        await this.tenant.maps.update(tail, acl);
        return "updated" as const;
      }
    });
  }

  sealSecret(mapTail: string, key: string, value: string): Promise<void> {
    return guard(`seal ${key}`, () => this.tenant.maps.entrySet(mapTail, key, value));
  }

  grant(grants: Grant[]): Promise<void> {
    return guard("update member delegation", async () => {
      const rows: BoundGrant[] = grants.map((g) => ({ grantee: g.grantee, contract_id: g.contract_id, function: g.function, scopes: [], allowed_hosts: [...g.allowed_hosts] }));
      await this.t3n.updateMemberDelegation(rows);
    });
  }

  executeSelf(input: { contract: string; version: string; functionName: string; input: unknown }): Promise<unknown> {
    return guard(`call ${input.functionName}`, () =>
      this.t3n.executeAndDecode({ contract_id: input.contract, contract_version: input.version, function_name: input.functionName, input: input.input }),
    );
  }

  getActivityLog(query: ActivityQuery): Promise<ActivityPage> {
    return guard("read activity log", async () => {
      const page = await this.t3n.getActivityLog({
        ...(query.limit !== undefined && { limit: query.limit }),
        ...(query.before_seq !== undefined && { before_seq: query.before_seq }),
        ...(query.contract !== undefined && { contract: query.contract }),
        ...(query.from_ms !== undefined && { from_ms: query.from_ms }),
      });
      return {
        entries: page.entries.map((e) => ({
          seq_no: e.seq_no,
          hash: e.hash,
          timestamp_ms: e.timestamp_ms,
          caller_type: e.caller_type,
          actor: e.actor,
          on_behalf_of: e.on_behalf_of,
          org: e.org,
          contract: e.contract,
          function: e.function,
          outcome: e.outcome,
          ...(e.custom !== undefined && { custom: e.custom }),
        })),
        next_seq: page.next_seq,
      };
    });
  }

  getUsage(opts: { limit?: number; after_seq?: number }): Promise<UsagePage> {
    return guard("read usage", async () => {
      const page = await this.t3n.getUsage({
        ...(opts.limit !== undefined && { limit: opts.limit }),
        ...(opts.after_seq !== undefined && { after_seq: opts.after_seq }),
      });
      return {
        balance: { available: page.balance.available, reserved: page.balance.reserved, creditExhausted: page.balance.credit_exhausted },
        entries: page.entries.map((e) => ({
          seq_no: e.seq_no,
          kind: e.kind,
          amount: e.amount,
          timestamp_ms: e.timestamp_ms,
          direction: e.direction,
          reason: e.reason ?? null,
        })),
        next_cursor: page.next_cursor ?? null,
      };
    });
  }
}

export const sdkGateway: T3Gateway = {
  async signIn(apiKey: string, env: T3Environment): Promise<T3Session> {
    assertApiKeyFormat(apiKey);
    try {
      setEnvironment(env);
      const address = eth_get_address(apiKey);
      const t3n = new T3nClient({
        trustAnchor: await resolveTrustAnchor(env),
        wasmComponent: await loadWasmComponent(),
        handlers: { EthSign: metamask_sign(address, undefined, apiKey) },
      });
      await t3n.handshake();
      const tenantDid = (await t3n.authenticate(createEthAuthInput(address))).value;
      const tenant = new TenantClient({ t3n, baseUrl: getNodeUrl(), tenantDid });
      return new SdkSession(t3n, tenant, tenantDid);
    } catch (err) {
      throw mapT3Error(err, "sign in");
    }
  },

  invokeAsAgent(agentApiKey: string, env: T3Environment, request: AgentInvokeRequest): Promise<unknown> {
    setEnvironment(env);
    return guard(`agent call ${request.functionName}`, () => invoke({
      baseUrl: getNodeUrl(),
      apiKey: agentApiKey,
      request: {
        contract_id: request.contract,
        contract_version: request.version,
        function_name: request.functionName,
        pii_did: request.piiDid,
        input: request.input,
      },
    }));
  },
};
