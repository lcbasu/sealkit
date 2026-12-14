import { z } from "zod";
import { projectDirSchema, readManifest, writeManifest } from "../context.js";
import { SealkitError } from "../errors.js";
import { canonicalContract, type Grant } from "../t3/gateway.js";
import { readWasm } from "./build.js";
import { defineTool } from "./types.js";

const GRANT_REFRESH_MS = 80 * 86_400_000;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export const registerTool = defineTool({
  name: "sealkit_register",
  title: "Register the contract and create its private maps",
  description:
    "Registers the built WASM under the developer's own tenant as z:<tid>:<tail> at the template version (skipped if that version is already registered), records the numeric contract id in .sealkit.json, and creates the contract's private maps readable and writable only by that id (or moves existing maps to it). Registration is metered on the developer's DID.",
  input: {
    projectDir: projectDirSchema,
    version: z.string().regex(SEMVER, "MAJOR.MINOR.PATCH").optional().describe("Version to register. Default: the template version. Raise it after changing the contract."),
    contractId: z.number().int().nonnegative().optional().describe("Only if this version was registered outside Sealkit: the contract id Terminal 3 printed then."),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler({ projectDir, version: requested, contractId: givenId }, ctx) {
    const { manifest, template } = await readManifest(projectDir);
    const wasm = await readWasm(projectDir, template);
    const { session } = await ctx.session(projectDir);
    const contract = canonicalContract(session.tenantDid, manifest.tail);
    const version = requested ?? manifest.version;
    const deployed = await ctx.retryRead(() => session.getContractVersion(contract));

    let contractId: number;
    let status: "registered" | "already-registered";
    if (deployed === version) {
      const recorded = manifest.registered?.name === contract && manifest.registered.version === version ? manifest.registered.contractId : undefined;
      const id = givenId ?? recorded;
      if (id === undefined) {
        throw new SealkitError(
          "CONTRACT_ID_UNKNOWN",
          `${contract} ${version} is already registered, but its contract id is not recorded, and Terminal 3 has no call to look it up.`,
          "Pass the id printed when it was registered as contractId, or raise version (e.g. bump the patch) to register a new build.",
        );
      }
      contractId = id;
      status = "already-registered";
    } else {
      const { result } = await ctx.metered(projectDir, session, `register ${version}`, () => session.registerContract({ tail: manifest.tail, version, wasm: wasm.bytes }));
      contractId = result.contractId;
      status = "registered";
    }
    const fresh = (await readManifest(projectDir)).manifest;
    fresh.version = version;
    fresh.registered = { name: contract, version, contractId, at: ctx.deps.now().toISOString() };
    await writeManifest(projectDir, fresh);

    const maps: Record<string, "created" | "updated" | "unchanged"> = {};
    const known = fresh.maps?.contractId === contractId ? fresh.maps.tails : [];
    for (const tail of template.maps) {
      // A map-update costs ~70 credits (measured); skip it when the map already points at this contract id.
      maps[tail] = known.includes(tail) ? "unchanged" : (await ctx.metered(projectDir, session, `map ${tail}`, () => session.upsertPrivateMap(tail, [contractId]))).result;
    }
    const after = (await readManifest(projectDir)).manifest;
    after.maps = { contractId, tails: [...template.maps] };
    await writeManifest(projectDir, after);
    return {
      status,
      contract,
      version,
      contractId,
      deployedBefore: deployed,
      wasmSha256: wasm.sha256,
      maps,
      next: template.secrets.length > 0 ? "sealkit_seal_secret" : "sealkit_grant",
    };
  },
});

export const sealSecretTool = defineTool({
  name: "sealkit_seal_secret",
  title: "Seal the vendor API key inside the enclave",
  description:
    "Reads the vendor key named by the template (e.g. DUFFEL_API_KEY) from the project's .env and writes it into the contract's private secrets map with the tenant control call. The value never passes through the chat or the tool result; only the contract can read it back. Test keys only. Safe to re-run (overwrites).",
  input: {
    projectDir: projectDirSchema,
    env: z
      .string()
      .regex(/^[A-Z][A-Z0-9_]*$/)
      .optional()
      .describe("Which template secret to seal, by env var name. Default: all of them."),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler({ projectDir, env: only }, ctx) {
    const { manifest, template } = await readManifest(projectDir);
    if (template.secrets.length === 0) return { sealed: [], note: `The ${template.id} template uses no secrets.`, next: "sealkit_grant" };
    const specs = template.secrets.filter((s) => only === undefined || s.env === only);
    if (specs.length === 0) {
      throw new SealkitError("INVALID_INPUT", `${only ?? ""} is not a secret of the ${template.id} template.`, `Use one of: ${template.secrets.map((s) => s.env).join(", ")}.`);
    }
    if (manifest.registered === undefined) throw new SealkitError("CONTRACT_ID_UNKNOWN", "The contract is not registered yet, so its secrets map does not exist.", "Run sealkit_register first.");
    const { session, env } = await ctx.session(projectDir);
    const sealed: { env: string; map: string; key: string }[] = [];
    for (const s of specs) {
      const value = ctx.requireEnv(env, s.env, s.hint);
      if (s.mustMatch !== undefined && !s.mustMatch.test(value)) {
        throw new SealkitError("INVALID_INPUT", `${s.env} is not a test-mode key. Sealkit seals test keys only (testnet).`, s.hint);
      }
      await ctx.metered(projectDir, session, `seal ${s.key}`, () => session.sealSecret(s.map, s.key, value));
      sealed.push({ env: s.env, map: `z:<tid>:${s.map}`, key: s.key });
    }
    return { sealed, value: "not shown", next: "sealkit_grant" };
  },
});

const HOST_RE = /^(?=.{4,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/;

export function validateHost(host: string): string {
  const h = host.trim().toLowerCase();
  if (!HOST_RE.test(h) || /^\d+(\.\d+){3}$/.test(h) || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".internal") || h.endsWith(".local")) {
    throw new SealkitError("INVALID_INPUT", `"${host}" is not a public host name.`, "Pass a bare host such as api.duffel.com: no scheme, port, path or IP address.");
  }
  return h;
}

export const grantTool = defineTool({
  name: "sealkit_grant",
  title: "Grant the agent its functions and one egress host",
  description:
    "Writes the developer's member-delegation grant: the agent may call only the template's agent functions on this contract, and the contract may reach only the listed egress hosts on those calls. Read-merge-write on Terminal 3, so other grants survive; safe to re-run. Grants expire after 90 days by default.",
  input: {
    projectDir: projectDirSchema,
    functions: z.array(z.string().regex(/^[a-z][a-z0-9-]*$/)).min(1).max(10).optional().describe("Functions to grant. Default: the template's agent functions."),
    hosts: z.array(z.string().max(253)).max(5).optional().describe("Egress hosts. Default: the template's single host (or none)."),
    force: z.boolean().optional().describe("Write the grant even if the same one was written in the last 80 days."),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler({ projectDir, functions, hosts, force }, ctx) {
    const { manifest, template } = await readManifest(projectDir);
    const fns = functions ?? [...template.agentFunctions];
    const refused = fns.filter((f) => !template.agentFunctions.includes(f));
    if (refused.length > 0) {
      throw new SealkitError(
        "INVALID_INPUT",
        `Refusing to grant ${refused.join(", ")}: not an agent function of the ${template.id} template.`,
        `Agent functions: ${template.agentFunctions.join(", ")}. Customer-only functions (${template.selfFunctions.join(", ")}) must never be delegated.`,
      );
    }
    const allowed = (hosts ?? [...template.egressHosts]).map(validateHost);
    const { session, env } = await ctx.session(projectDir);
    const agentDid = ctx.requireEnv(env, "AGENT_DID", "Run sealkit_setup_agent first.");
    const contract = canonicalContract(session.tenantDid, manifest.tail);
    const grants: Grant[] = fns.map((fn) => ({ grantee: agentDid, contract_id: contract, function: fn, scopes: [], allowed_hosts: allowed }));
    const same = (a: readonly string[], b: readonly string[]) => [...a].sort().join(",") === [...b].sort().join(",");
    const prev = manifest.granted;
    const fresh = prev !== undefined && ctx.deps.now().getTime() - Date.parse(prev.at) < GRANT_REFRESH_MS;
    const unchanged = force !== true && fresh && prev.agent === agentDid && prev.contract === contract && same(prev.functions, fns) && same(prev.hosts, allowed);
    if (!unchanged) {
      // A delegation update costs ~190 credits (measured), so it is written only when something changed or it nears the 90-day expiry.
      await ctx.metered(projectDir, session, "grant", () => session.grant(grants));
      const m = (await readManifest(projectDir)).manifest;
      m.granted = { agent: agentDid, contract, functions: fns, hosts: allowed, at: ctx.deps.now().toISOString() };
      await writeManifest(projectDir, m);
    }
    const extra = allowed.filter((h) => !template.egressHosts.includes(h));
    return {
      granted: { agent: agentDid, contract, functions: fns, egressHosts: allowed },
      status: unchanged ? "unchanged (same grant written within 80 days; pass force: true to rewrite)" : "written",
      ...(extra.length > 0 && { warning: `The ${template.id} contract only calls ${template.egressHosts.join(", ") || "no host"}; ${extra.join(", ")} widens egress for no reason.` }),
      expires: "90 days after this call (Terminal 3 default); run again to renew.",
      next: "sealkit_fund_agent",
    };
  },
});
