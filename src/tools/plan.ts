import { z } from "zod";
import { TEMPLATES, matchTemplate } from "../templates.js";
import { OFFICIAL_SKILL } from "./account.js";
import { defineTool } from "./types.js";

export const planTool = defineTool({
  name: "sealkit_plan",
  title: "Plan a private-data agent on Terminal 3",
  description:
    "Start here. Given what the developer wants (e.g. 'an agent that books flights without seeing the passport'), pick the matching Terminal 3 sample template and return the ordered Sealkit steps and what the developer must do by hand. Makes no network calls.",
  input: {
    goal: z.string().min(3).max(2000).describe("What the agent should do, in the developer's words."),
  },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  handler({ goal }) {
    const { template, score, matched } = matchTemplate(goal);
    const secretSteps = template.secrets.map((s) => `Developer adds ${s.env} to the project's .env themselves. ${s.hint}`);
    return Promise.resolve({
      template: template.id,
      title: template.title,
      summary: template.summary,
      confidence: score >= 2 ? "high" : score === 1 ? "moderate" : "low (no keyword matched; defaulted to the vault)",
      matchedKeywords: matched,
      alternatives: TEMPLATES.filter((t) => t.id !== template.id).map((t) => ({ id: t.id, title: t.title })),
      network: "Terminal 3 testnet only",
      developerMustDo: [
        "Claim a free Terminal 3 key and test credits at https://www.terminal3.io/claim-page (the key is shown once).",
        "Put T3N_API_KEY=<key> in the project's .env in their own editor. Never paste a key into this chat; Sealkit reads it from .env.",
        ...secretSteps,
        "Install Rust and the WASM target if missing: rustup target add wasm32-wasip2",
      ],
      complements: {
        officialSkill: OFFICIAL_SKILL,
        how: "Optional: add Terminal 3's official t3n-adk-quickstart skill so the assistant also knows the platform's pitfalls when you change the contract. Sealkit's tools run the steps; the skill explains them.",
      },
      steps: [
        { tool: "sealkit_check_account", why: "Confirm the key, DID, credits and toolchain before spending anything." },
        { tool: "sealkit_scaffold", why: `Fetch ${template.upstream.repo} at pinned commit ${template.upstream.commit.slice(0, 7)} (${template.upstream.licence}).` },
        { tool: "sealkit_build", why: "Compile the contract to a wasm32-wasip2 component." },
        { tool: "sealkit_setup_agent", why: "Create (or reuse) your organisation and the agent DID that will call the contract." },
        { tool: "sealkit_register", why: `Register z:<your tid>:${template.tail} ${template.version} and create its private maps (${template.maps.join(", ")}).` },
        ...(template.secrets.length > 0 ? [{ tool: "sealkit_seal_secret", why: `Seal ${template.secrets.map((s) => s.env).join(", ")} inside the enclave.` }] : []),
        {
          tool: "sealkit_grant",
          why: `Let the agent call ${template.agentFunctions.join(", ")}${template.egressHosts.length > 0 ? ` with egress to ${template.egressHosts.join(", ")} only` : " (no egress)"}.`,
        },
        { tool: "sealkit_fund_agent", why: `The agent pays for its own calls; it needs at least ${template.agentCredits.topUp} credits.` },
        { tool: "sealkit_test_call", why: "Run the sample calls: as the customer, then as the agent." },
        { tool: "sealkit_activity_log", why: "Show the tamper-evident activity log entries for the calls." },
        { tool: "sealkit_traction", why: "Build the app's traction snapshot (unique DIDs, calls, credits, receipts) and optionally publish it." },
      ],
    });
  },
});
