import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The real gateway against a mocked @terminal3/t3n-sdk: asserts Sealkit calls
 * the SDK with exactly the shapes its published types declare, and maps every
 * SDK error class to a typed Sealkit error.
 */
const sdk = vi.hoisted(() => {
  class T3nError extends Error {}
  class RpcError extends T3nError {
    constructor(
      message: string,
      readonly rpcMethod?: string,
      readonly httpStatus?: number,
      readonly detail?: string,
      readonly requestId?: string,
      readonly reason?: string,
    ) {
      super(message);
    }
  }
  class InvokeError extends T3nError {
    constructor(
      message: string,
      readonly status?: number,
      readonly reason?: string,
    ) {
      super(message);
    }
  }
  class AuthenticationError extends T3nError {}
  class HandshakeError extends T3nError {}
  class InsufficientCreditError extends RpcError {
    constructor(
      message: string,
      readonly account: string,
      readonly required: bigint,
      readonly available: bigint,
    ) {
      super(message);
    }
  }
  const client = {
    handshake: vi.fn(async () => ({})),
    authenticate: vi.fn(async () => ({ value: `did:t3n:${"ab".repeat(20)}` })),
    getBalance: vi.fn(async () => ({ available: 5_000_000, reserved: 1, credit_exhausted: false, last_settled_seq_no: 0, version: 1 })),
    myOrgs: vi.fn(async () => [{ value: "did:t3n:org" }]),
    createOrganisation: vi.fn(async () => ({ value: "did:t3n:neworg" })),
    createAgent: vi.fn(async () => ({ agentDid: { value: "did:t3n:agent" }, apiKey: "t3n_key_x", keyId: "k" })),
    fundAgent: vi.fn(async () => ({ seqNo: 3 })),
    updateMemberDelegation: vi.fn(async () => ({ preservedRows: [] })),
    executeAndDecode: vi.fn(async () => ({ ok: true })),
    getActivityLog: vi.fn(async () => ({
      entries: [
        { seq_no: 2, hash: "h", timestamp_ms: 1, caller_type: "agent", actor: "a", on_behalf_of: "b", org: "o", contract: "c", function: "f", outcome: "success", custom: { k: "v" } },
        { seq_no: 1, hash: "h", timestamp_ms: 1, caller_type: "human", actor: "a", on_behalf_of: "a", org: "o", contract: "c", function: "f", outcome: "error" },
      ],
      next_seq: null,
    })),
    getUsage: vi.fn(async () => ({
      balance: { available: 1, reserved: 0, credit_exhausted: true, last_settled_seq_no: 0, version: 1 },
      entries: [
        { seq_no: 1, kind: "charge", amount: 5, timestamp_ms: 1, direction: "out", reason: { kind: "kv_bytes", map: "m" } },
        { seq_no: 0, kind: "mint", amount: 5, timestamp_ms: 1, direction: "in" },
      ],
    })),
  };
  const tenant = {
    contracts: { register: vi.fn(async () => ({ name: "z:t:flight", contract_id: 12 })) },
    maps: { create: vi.fn(async () => ({})), update: vi.fn(async () => ({})), entrySet: vi.fn(async () => undefined) },
  };
  return {
    T3nError,
    RpcError,
    InvokeError,
    AuthenticationError,
    HandshakeError,
    InsufficientCreditError,
    client,
    tenant,
    T3nClient: vi.fn(function () {
      return client;
    }),
    TenantClient: vi.fn(function () {
      return tenant;
    }),
    setEnvironment: vi.fn(),
    loadWasmComponent: vi.fn(async () => ({ wasm: true })),
    resolveTrustAnchor: vi.fn(async () => ({ anchor: true })),
    eth_get_address: vi.fn(() => "0xaddr"),
    metamask_sign: vi.fn(() => "signer"),
    createEthAuthInput: vi.fn(() => ({ method: "eth" })),
    getNodeUrl: vi.fn(() => "https://cn-api.sg.testnet.t3n.terminal3.io"),
    getContractVersion: vi.fn(async () => "0.7.0"),
    invoke: vi.fn(async () => ({ offers: [] })),
  };
});

vi.mock("@terminal3/t3n-sdk", () => sdk);
vi.mock("@terminal3/t3n-client", () => ({ InsufficientCreditError: sdk.InsufficientCreditError }));

const { sdkGateway, mapT3Error, assertApiKeyFormat } = await import("../src/t3/sdk-gateway.js");
const KEY = `0x${"1f".repeat(32)}`;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("sdkGateway.signIn", () => {
  it("follows the Quickstart sequence on testnet", async () => {
    const s = await sdkGateway.signIn(KEY, "testnet");
    expect(sdk.setEnvironment).toHaveBeenCalledWith("testnet");
    expect(sdk.eth_get_address).toHaveBeenCalledWith(KEY);
    expect(sdk.resolveTrustAnchor).toHaveBeenCalledWith("testnet");
    expect(sdk.metamask_sign).toHaveBeenCalledWith("0xaddr", undefined, KEY);
    expect(sdk.T3nClient).toHaveBeenCalledWith({ trustAnchor: { anchor: true }, wasmComponent: { wasm: true }, handlers: { EthSign: "signer" } });
    expect(sdk.client.handshake).toHaveBeenCalled();
    expect(sdk.createEthAuthInput).toHaveBeenCalledWith("0xaddr");
    expect(sdk.TenantClient).toHaveBeenCalledWith({ t3n: sdk.client, baseUrl: "https://cn-api.sg.testnet.t3n.terminal3.io", tenantDid: s.tenantDid });
    expect(s.tenantDid).toBe(`did:t3n:${"ab".repeat(20)}`);
  });

  it("rejects a malformed key before any network call", async () => {
    await expect(sdkGateway.signIn("nope", "testnet")).rejects.toMatchObject({ code: "CONFIG_MISSING" });
    expect(sdk.T3nClient).not.toHaveBeenCalled();
    expect(() => assertApiKeyFormat("1f".repeat(32))).not.toThrow();
  });

  it("maps handshake failures to T3_AUTH", async () => {
    sdk.client.handshake.mockRejectedValueOnce(new sdk.HandshakeError("attestation failed"));
    await expect(sdkGateway.signIn(KEY, "testnet")).rejects.toMatchObject({ code: "T3_AUTH" });
  });
});

describe("session methods", () => {
  it("call the SDK with the typed shapes", async () => {
    const s = await sdkGateway.signIn(KEY, "testnet");
    expect(await s.getBalance()).toEqual({ available: 5_000_000, reserved: 1, creditExhausted: false });
    expect(await s.myOrgs()).toEqual(["did:t3n:org"]);
    expect(await s.createOrganisation("Acme")).toBe("did:t3n:neworg");
    expect(await s.createAgent("did:t3n:org", "bot")).toEqual({ agentDid: "did:t3n:agent", apiKey: "t3n_key_x" });
    expect(await s.fundAgent("did:t3n:agent", 300_000_000)).toEqual({ seqNo: 3 });
    expect(sdk.client.fundAgent).toHaveBeenCalledWith("did:t3n:agent", 300_000_000, { note: "sealkit" });
    expect(await s.getContractVersion("z:t:flight")).toBe("0.7.0");
    expect(sdk.getContractVersion).toHaveBeenCalledWith("https://cn-api.sg.testnet.t3n.terminal3.io", "z:t:flight");
    const wasm = new Uint8Array([1]);
    expect(await s.registerContract({ tail: "flight", version: "0.7.0", wasm })).toEqual({ name: "z:t:flight", contractId: 12 });
    expect(sdk.tenant.contracts.register).toHaveBeenCalledWith({ tail: "flight", version: "0.7.0", wasm });
    expect(await s.upsertPrivateMap("secrets", [12])).toBe("created");
    expect(sdk.tenant.maps.create).toHaveBeenCalledWith({ tail: "secrets", visibility: "private", readers: { only: [12] }, writers: { only: [12] } });
    await s.sealSecret("secrets", "duffel_api_key", "duffel_test_x");
    expect(sdk.tenant.maps.entrySet).toHaveBeenCalledWith("secrets", "duffel_api_key", "duffel_test_x");
    await s.grant([{ grantee: "did:t3n:agent", contract_id: "z:t:flight", function: "search-offers", scopes: [], allowed_hosts: ["api.duffel.com"] }]);
    expect(sdk.client.updateMemberDelegation).toHaveBeenCalledWith([{ grantee: "did:t3n:agent", contract_id: "z:t:flight", function: "search-offers", scopes: [], allowed_hosts: ["api.duffel.com"] }]);
    expect(await s.executeSelf({ contract: "z:t:flight", version: "0.7.0", functionName: "save-traveller", input: { a: 1 } })).toEqual({ ok: true });
    expect(sdk.client.executeAndDecode).toHaveBeenCalledWith({ contract_id: "z:t:flight", contract_version: "0.7.0", function_name: "save-traveller", input: { a: 1 } });
    const log = await s.getActivityLog({ limit: 5, before_seq: 9, contract: "z:t:flight", from_ms: 1 });
    expect(sdk.client.getActivityLog).toHaveBeenCalledWith({ limit: 5, before_seq: 9, contract: "z:t:flight", from_ms: 1 });
    expect(log.entries[0]!.custom).toEqual({ k: "v" });
    expect(log.entries[1]!.custom).toBeUndefined();
    await s.getActivityLog({});
    expect(sdk.client.getActivityLog).toHaveBeenLastCalledWith({});
    const usage = await s.getUsage({ limit: 10, after_seq: 4 });
    expect(sdk.client.getUsage).toHaveBeenCalledWith({ limit: 10, after_seq: 4 });
    expect(usage.next_cursor).toBeNull();
    expect(usage.entries[1]!.reason).toBeNull();
    expect(usage.balance.creditExhausted).toBe(true);
    await s.getUsage({});
    expect(sdk.client.getUsage).toHaveBeenLastCalledWith({});
  });

  it("treats an unregistered contract as null and an existing map as an update", async () => {
    const s = await sdkGateway.signIn(KEY, "testnet");
    sdk.getContractVersion.mockRejectedValueOnce(new Error("contract z:t:flight is not registered"));
    expect(await s.getContractVersion("z:t:flight")).toBeNull();
    sdk.getContractVersion.mockRejectedValueOnce(new Error("network down"));
    await expect(s.getContractVersion("z:t:flight")).rejects.toMatchObject({ code: "T3_RPC" });
    sdk.tenant.maps.create.mockRejectedValueOnce(new Error("map already exists"));
    expect(await s.upsertPrivateMap("secrets", [13])).toBe("updated");
    expect(sdk.tenant.maps.update).toHaveBeenCalledWith("secrets", { readers: { only: [13] }, writers: { only: [13] } });
    sdk.tenant.maps.create.mockRejectedValueOnce(new Error("quota exceeded: max_maps"));
    await expect(s.upsertPrivateMap("secrets", [13])).rejects.toMatchObject({ code: "T3_RPC" });
  });

  it("invokes as the agent with the stateless key", async () => {
    await sdkGateway.invokeAsAgent("t3n_key_x", "testnet", { contract: "z:t:flight", version: "0.7.0", functionName: "search-offers", piiDid: "did:t3n:me", input: { a: 1 } });
    expect(sdk.invoke).toHaveBeenCalledWith({
      baseUrl: "https://cn-api.sg.testnet.t3n.terminal3.io",
      apiKey: "t3n_key_x",
      request: { contract_id: "z:t:flight", contract_version: "0.7.0", function_name: "search-offers", pii_did: "did:t3n:me", input: { a: 1 } },
    });
    sdk.invoke.mockRejectedValueOnce(new sdk.InvokeError("invoke request failed: server returned HTTP 403", 403));
    await expect(sdkGateway.invokeAsAgent("k", "testnet", { contract: "c", version: "v", functionName: "f", piiDid: "d", input: {} })).rejects.toMatchObject({ code: "AGENT_FORBIDDEN" });
  });
});

describe("mapT3Error", () => {
  it("maps each SDK error class", () => {
    expect(mapT3Error(new sdk.InsufficientCreditError("x", "abc", 10n, 2n), "register").toJSON()).toMatchObject({ code: "INSUFFICIENT_CREDIT", message: expect.stringContaining("required 10") as unknown });
    expect(mapT3Error(new sdk.InvokeError("m", 403, "function_not_delegated"), "call").message).toContain("function_not_delegated");
    expect(mapT3Error(new sdk.InvokeError("m", 503), "call")).toMatchObject({ code: "T3_RPC", retryable: true });
    expect(mapT3Error(new sdk.InvokeError("m", 500, "internal"), "call")).toMatchObject({ code: "T3_RPC", retryable: false });
    expect(mapT3Error(new sdk.AuthenticationError("no"), "sign in").code).toBe("T3_AUTH");
    const cases: [string, string][] = [
      ["version 0.7.0 is not higher than current version 0.7.0", "Raise the version"],
      ["egress host(s) [x] not in the resolved allowlist", "sealkit_grant"],
      ['access denied: 1 cannot read map "m"', "sealkit_register"],
      ["tenant not found", "claim-page"],
      ["something else", "common-errors"],
    ];
    for (const [detail, hint] of cases) {
      expect(mapT3Error(new sdk.RpcError("rpc", "m", 400, detail, "r", "bad_request"), "x").hint).toContain(hint);
    }
    expect(mapT3Error(new sdk.RpcError("plain message"), "x").message).toContain("plain message");
    expect(mapT3Error("weird", "x").message).toContain("weird");
    const own = mapT3Error(new Error("e"), "x");
    expect(mapT3Error(own, "y")).toBe(own);
  });
});

describe("insufficient_credit from invoke", () => {
  it("maps the node's insufficient_credit reason to INSUFFICIENT_CREDIT", () => {
    // Shape observed on testnet 14 Dec 2026: invoke() threw InvokeError status 403, reason "insufficient_credit".
    const e = mapT3Error(new sdk.InvokeError("invoke request failed: server returned HTTP 403", 403, "insufficient_credit"), "agent call check");
    expect(e.code).toBe("INSUFFICIENT_CREDIT");
    expect(e.message).toContain("HTTP 403");
    expect(mapT3Error(new sdk.InvokeError("x", undefined, "insufficient_credit"), "a").message).toContain("HTTP ?");
  });
});
