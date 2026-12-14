import { z } from "zod";
import { projectDirSchema, readManifest, upsertEnvFile, writeManifest, type ToolContext } from "../context.js";
import { SealkitError, errorMessage } from "../errors.js";
import { canonicalContract, type ActivityEntry, type UsageEntry } from "../t3/gateway.js";
import { computeSnapshot, shareUrl, snapshotSchema, type Snapshot } from "../traction-schema.js";
import { defineTool } from "./types.js";

const MAX_ACTIVITY_PAGES = 20;
const MAX_USAGE_PAGES = 10;

export function tractionBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SealkitError("INVALID_INPUT", "SEALKIT_TRACTION_URL is not a URL.", "Set it to your deployed traction Worker, e.g. https://sealkit-traction.<you>.workers.dev");
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    throw new SealkitError("INVALID_INPUT", "SEALKIT_TRACTION_URL must use https.", "Use the https URL of your deployed traction Worker.");
  }
  return url.origin;
}

async function postJson(ctx: ToolContext, url: string, body: unknown, token?: string): Promise<Record<string, unknown>> {
  let res: Awaited<ReturnType<ToolContext["deps"]["fetch"]>>;
  try {
    res = await ctx.deps.fetch(url, {
      method: token === undefined ? "POST" : "PUT",
      headers: { "content-type": "application/json", ...(token !== undefined && { authorization: `Bearer ${token}` }) },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new SealkitError("TRACTION_PUBLISH_FAILED", `Could not reach the traction Worker: ${errorMessage(err)}`, "Check SEALKIT_TRACTION_URL and your network.", { retryable: true });
  }
  const text = await res.text();
  if (!res.ok) {
    throw new SealkitError("TRACTION_PUBLISH_FAILED", `Traction Worker answered HTTP ${String(res.status)}: ${text.slice(0, 300)}`, res.status === 401 ? "SEALKIT_TRACTION_TOKEN does not match this app. Remove SEALKIT_APP_ID and the token from .env to register a new page." : "Check the Worker logs.");
  }
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new SealkitError("TRACTION_PUBLISH_FAILED", "Traction Worker returned a non-JSON response.", "Check SEALKIT_TRACTION_URL points at the Sealkit traction Worker.");
  }
}

export const tractionTool = defineTool({
  name: "sealkit_traction",
  title: "Build (and optionally publish) the app's traction snapshot",
  description:
    "Computes this app's usage from the developer's own Terminal 3 activity log and usage feed: unique DIDs, customers, agents, calls by outcome and function, credits charged to the developer for the app, and the latest ledger receipts (entry hashes, shortened DIDs). With publish: true, sends it to the traction Worker at SEALKIT_TRACTION_URL and returns the public page and a 'Share on X' link that tags @terminal3io. Reports only what the ledger shows.",
  input: {
    projectDir: projectDirSchema,
    appName: z.string().min(1).max(80).optional().describe("Public name of the app. Default: the template title."),
    publish: z.boolean().optional().describe("Publish to the traction Worker. Default false (compute only)."),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler({ projectDir, appName, publish }, ctx) {
    const { manifest, template } = await readManifest(projectDir);
    const { session, env } = await ctx.session(projectDir);
    const contract = canonicalContract(session.tenantDid, manifest.tail);
    const tid = session.tenantDid.replace(/^did:t3n:/, "");

    const entries: ActivityEntry[] = [];
    let cursor: number | undefined;
    let truncated = true;
    for (let i = 0; i < MAX_ACTIVITY_PAGES; i++) {
      const page = await ctx.retryRead(() => session.getActivityLog({ limit: 200, contract, ...(cursor !== undefined && { before_seq: cursor }) }));
      entries.push(...page.entries.filter((e) => e.contract === contract));
      if (page.next_seq === null) {
        truncated = false;
        break;
      }
      cursor = page.next_seq;
    }
    const usage: UsageEntry[] = [];
    let after: number | undefined;
    for (let i = 0; i < MAX_USAGE_PAGES; i++) {
      const page = await ctx.retryRead(() => session.getUsage({ limit: 200, ...(after !== undefined && { after_seq: after }) }));
      usage.push(...page.entries);
      if (page.next_cursor === null) break;
      after = page.next_cursor;
    }

    const snapshot: Snapshot = snapshotSchema.parse(
      computeSnapshot({
        name: appName ?? template.title,
        template: template.id,
        contract,
        maps: template.maps.map((m) => `z:${tid}:${m}`),
        entries,
        usage,
        ...(manifest.spend !== undefined && { spend: manifest.spend }),
        ...(manifest.agentLedger !== undefined && { agentLedger: manifest.agentLedger }),
        truncated,
        now: ctx.deps.now(),
      }),
    );
    if (publish !== true) return { snapshot, published: false, next: "Set SEALKIT_TRACTION_URL in .env and call again with publish: true to get a public page." };

    const base = tractionBaseUrl(ctx.requireEnv(env, "SEALKIT_TRACTION_URL", "Deploy the traction Worker in traction/ (see README) and add SEALKIT_TRACTION_URL=<its URL> to .env."));
    let appId = env.SEALKIT_APP_ID;
    let token = env.SEALKIT_TRACTION_TOKEN;
    if (appId === undefined || appId === "" || token === undefined || token === "") {
      const created = await postJson(ctx, `${base}/api/apps`, { name: snapshot.app.name, template: template.id, contract });
      if (typeof created.appId !== "string" || typeof created.token !== "string") {
        throw new SealkitError("TRACTION_PUBLISH_FAILED", "Traction Worker did not return an app id and token.", "Check the Worker version matches this Sealkit.");
      }
      appId = created.appId;
      token = created.token;
      ctx.redactor.add(token);
      await upsertEnvFile(projectDir, { SEALKIT_APP_ID: appId, SEALKIT_TRACTION_TOKEN: token });
    }
    const res = await postJson(ctx, `${base}/api/apps/${encodeURIComponent(appId)}/snapshot`, snapshot, token);
    const pageUrl = typeof res.pageUrl === "string" ? res.pageUrl : `${base}/a/${encodeURIComponent(appId)}`;
    manifest.traction = { appId, pageUrl };
    await writeManifest(projectDir, manifest);
    return { snapshot, published: true, pageUrl, shareOnX: shareUrl(snapshot, pageUrl) };
  },
});
