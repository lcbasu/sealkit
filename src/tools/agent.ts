import { z } from "zod";
import { projectDirSchema, readManifest, upsertEnvFile } from "../context.js";
import { SealkitError } from "../errors.js";
import { BASE_UNITS_PER_CREDIT } from "../t3/gateway.js";
import { credits, defineTool } from "./types.js";

const DID_RE = /^did:t3n:[0-9a-fA-F]{40}$/;
const nameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[\w .'-]+$/, "letters, digits, spaces and . ' - _ only");

export const setupAgentTool = defineTool({
  name: "sealkit_setup_agent",
  title: "Create or reuse the organisation and agent",
  description:
    "Agents on Terminal 3 are created through an organisation and pay for their own calls. Reuses ORG_DID/AGENT_DID from .env (or an organisation you already administer), creates only what is missing, and writes ORG_DID, AGENT_DID and AGENT_API_KEY to the project's git-ignored .env. The agent key is never returned to the chat.",
  input: {
    projectDir: projectDirSchema,
    orgName: nameSchema.optional().describe("Organisation name if one must be created. Default: 'Sealkit apps'."),
    agentName: nameSchema.optional().describe("Agent name if one must be created. Default: '<template> agent'."),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler({ projectDir, orgName, agentName }, ctx) {
    const { template } = await readManifest(projectDir);
    const { session, env } = await ctx.session(projectDir);
    let orgDid = env.ORG_DID?.trim();
    let orgStatus: "from-env" | "reused" | "created" = "from-env";
    if (orgDid === undefined || orgDid === "") {
      const orgs = await ctx.retryRead(() => session.myOrgs());
      if (orgs[0] !== undefined) {
        orgDid = orgs[0];
        orgStatus = "reused";
      } else {
        // Not idempotent on Terminal 3: every call makes a new organisation, so record it straight away.
        orgDid = await session.createOrganisation(orgName ?? "Sealkit apps");
        orgStatus = "created";
      }
      await upsertEnvFile(projectDir, { ORG_DID: orgDid });
    } else if (!DID_RE.test(orgDid)) {
      throw new SealkitError("INVALID_INPUT", "ORG_DID in .env is not a did:t3n DID.", "Fix or remove ORG_DID in .env, then run this again.");
    }

    const existingAgent = env.AGENT_DID?.trim();
    const existingKey = env.AGENT_API_KEY?.trim();
    if (existingAgent !== undefined && existingAgent !== "") {
      if (!DID_RE.test(existingAgent)) throw new SealkitError("INVALID_INPUT", "AGENT_DID in .env is not a did:t3n DID.", "Fix or remove AGENT_DID in .env, then run this again.");
      if (existingKey === undefined || existingKey === "") {
        throw new SealkitError(
          "CONFIG_MISSING",
          "AGENT_DID is set but AGENT_API_KEY is missing. Terminal 3 shows an agent key only once.",
          "Add the saved AGENT_API_KEY to .env yourself, or remove AGENT_DID from .env to create a new agent.",
        );
      }
      return { organisation: { did: orgDid, status: orgStatus }, agent: { did: existingAgent, status: "from-env" }, next: "sealkit_register" };
    }

    const created = await session.createAgent(orgDid, agentName ?? `${template.id} agent`);
    ctx.redactor.add(created.apiKey);
    await upsertEnvFile(projectDir, { AGENT_DID: created.agentDid, AGENT_API_KEY: created.apiKey });
    return {
      organisation: { did: orgDid, status: orgStatus },
      agent: { did: created.agentDid, status: "created", apiKey: "saved to .env as AGENT_API_KEY (not shown)" },
      next: `sealkit_register, then sealkit_fund_agent with at least ${template.minAgentCredits} credits`,
    };
  },
});

export const fundAgentTool = defineTool({
  name: "sealkit_fund_agent",
  title: "Fund the agent from your own credits",
  description:
    "Moves test credits from the developer's own Terminal 3 balance to their agent (agents pay for their own calls and start at zero). Not idempotent: each call moves credits, so call it once per top-up.",
  input: {
    projectDir: projectDirSchema,
    credits: z.number().int().min(1).max(2000).describe("Whole credits to move (1 credit = 1,000,000 base units). The flight template needs at least 300."),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  async handler({ projectDir, credits: amount }, ctx) {
    const { template } = await readManifest(projectDir);
    const { session, env } = await ctx.session(projectDir);
    const agentDid = ctx.requireEnv(env, "AGENT_DID", "Run sealkit_setup_agent first.");
    const before = await ctx.retryRead(() => session.getBalance());
    const baseUnits = amount * BASE_UNITS_PER_CREDIT;
    if (before.available < baseUnits) {
      throw new SealkitError(
        "INSUFFICIENT_CREDIT",
        `Your balance is ${credits(before.available)} credits; funding ${amount} needs more.`,
        "Fund a smaller amount, or claim more test credits (campaign codes on the claim page add credits).",
      );
    }
    const { seqNo } = await session.fundAgent(agentDid, baseUnits);
    return {
      funded: { agent: agentDid, credits: amount, ledgerSeq: seqNo },
      yourCreditsBefore: credits(before.available),
      note:
        amount < template.minAgentCredits
          ? `The ${template.id} template's agent needs at least ${template.minAgentCredits} credits in total; Terminal 3 has no call to read an agent's balance, so keep track of what you fund.`
          : "Terminal 3 has no call to read an agent's balance, so keep track of what you fund.",
      next: "sealkit_test_call",
    };
  },
});
