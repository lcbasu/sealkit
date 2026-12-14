/**
 * Keep the agent funded so a re-run never fails on credit.
 *
 * Terminal 3 has no call that reads an agent's balance (docs: Create Your
 * Organisation, "There is currently no call that shows you an agent's
 * balance"), so Sealkit keeps an estimate per project: credits it funded minus
 * calls made times the template's per-call cost. Before an agent call it tops
 * the agent up when the estimate is under the template's floor; if the node
 * still refuses with insufficient_credit, it tops up once more and retries
 * once (a call refused for credit never ran, so the retry is not a duplicate).
 * Set SEALKIT_AUTO_TOPUP=off to disable both.
 */
import { readManifest, writeManifest, type AgentLedger, type ToolContext } from "./context.js";
import { SealkitError } from "./errors.js";
import { BASE_UNITS_PER_CREDIT, type T3Session } from "./t3/gateway.js";
import type { Template } from "./templates.js";

export interface TopUp {
  credits: number;
  reason: string;
  /** Credits the transfer itself cost the developer beyond the amount moved (base units). */
  feeBaseUnits: number;
}

export function estimatedBalance(ledger: AgentLedger | undefined, agentDid: string): number {
  if (ledger?.did !== agentDid) return 0;
  return ledger.funded - ledger.estSpent;
}

async function updateLedger(projectDir: string, agentDid: string, change: (l: AgentLedger) => AgentLedger): Promise<void> {
  const { manifest } = await readManifest(projectDir);
  const current = manifest.agentLedger?.did === agentDid ? manifest.agentLedger : { did: agentDid, funded: 0, estSpent: 0, calls: 0 };
  manifest.agentLedger = change(current);
  await writeManifest(projectDir, manifest);
}

/** Fund the agent and record it in the spend ledger and the agent ledger. */
export async function fundAndRecord(ctx: ToolContext, projectDir: string, session: T3Session, agentDid: string, credits: number, step: string): Promise<{ seqNo: number; feeBaseUnits: number }> {
  const baseUnits = Math.round(credits * BASE_UNITS_PER_CREDIT);
  const balance = await ctx.retryRead(() => session.getBalance());
  if (balance.available < baseUnits) {
    throw new SealkitError(
      "INSUFFICIENT_CREDIT",
      `Your balance is ${String(balance.available / BASE_UNITS_PER_CREDIT)} credits; funding the agent ${String(credits)} needs more.`,
      "Claim more test credits (campaign codes on the claim page add credits), or fund a smaller amount.",
    );
  }
  const { result, charged } = await ctx.metered(projectDir, session, step, () => session.fundAgent(agentDid, baseUnits), baseUnits);
  await updateLedger(projectDir, agentDid, (l) => ({ ...l, funded: l.funded + baseUnits }));
  return { seqNo: result.seqNo, feeBaseUnits: charged };
}

export function autoTopUpEnabled(env: Record<string, string>): boolean {
  return (env.SEALKIT_AUTO_TOPUP ?? "on").toLowerCase() !== "off";
}

/** Top the agent up if its estimated balance is below the floor. Returns what was done, or null. */
export async function ensureAgentFloor(ctx: ToolContext, projectDir: string, session: T3Session, template: Template, agentDid: string, env: Record<string, string>): Promise<TopUp | null> {
  if (!autoTopUpEnabled(env)) return null;
  const { manifest } = await readManifest(projectDir);
  const est = estimatedBalance(manifest.agentLedger, agentDid);
  if (est >= template.agentCredits.floor * BASE_UNITS_PER_CREDIT) return null;
  const credits = template.agentCredits.topUp;
  const { feeBaseUnits } = await fundAndRecord(ctx, projectDir, session, agentDid, credits, "auto_top_up");
  const reason =
    manifest.agentLedger?.did === agentDid
      ? `estimated agent balance ${String(est / BASE_UNITS_PER_CREDIT)} credits is below the ${String(template.agentCredits.floor)}-credit floor`
      : "no funding recorded for this agent in this project, so its balance is unknown";
  return { credits, reason, feeBaseUnits };
}

/** After the node refused a call for credit: the estimate was wrong, so zero it and top up. */
export async function topUpAfterRefusal(ctx: ToolContext, projectDir: string, session: T3Session, template: Template, agentDid: string): Promise<TopUp> {
  await updateLedger(projectDir, agentDid, (l) => ({ ...l, estSpent: l.funded }));
  const credits = template.agentCredits.topUp;
  const { feeBaseUnits } = await fundAndRecord(ctx, projectDir, session, agentDid, credits, "auto_top_up");
  return { credits, reason: "the node refused the agent's call with insufficient_credit", feeBaseUnits };
}

export async function recordAgentCall(projectDir: string, template: Template, agentDid: string): Promise<void> {
  await updateLedger(projectDir, agentDid, (l) => ({ ...l, calls: l.calls + 1, estSpent: l.estSpent + template.agentCredits.perCall * BASE_UNITS_PER_CREDIT }));
}
