/**
 * Sealkit traction Worker: one public page per Sealkit app showing what its
 * Terminal 3 activity log says (unique DIDs, calls, credits, receipts), with a
 * "Share on X" link that tags @terminal3io.
 *
 * Trust model, stated on every page: snapshots are submitted by the app owner
 * (authenticated with the per-app token issued at creation) and computed from
 * their own Terminal 3 activity log. The Worker cannot read Terminal 3 itself
 * (the log is sealed to the owner's session), so receipts carry the ledger
 * entry hashes Terminal 3 can check.
 */
import { snapshotSchema, shareUrl, type Snapshot } from "../../src/traction-schema.js";
import { z } from "zod";

export interface KV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export interface Env {
  APPS: KV;
}

interface AppRecord {
  name: string;
  template: string;
  contract: string;
  tokenHash: string;
  createdAt: string;
}

const MAX_BODY = 64 * 1024;
const CREATES_PER_IP_PER_HOUR = 10;
const REPO = "https://github.com/lcbasu/sealkit";

const createSchema = z.object({
  name: z.string().min(1).max(80),
  template: z.string().min(1).max(32),
  contract: z.string().regex(/^z:[0-9a-f]{40}:[A-Za-z0-9_.-]{1,128}$/),
});

const ID_RE = /^app_[a-z2-7]{16}$/;

const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
};

function json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...SECURITY_HEADERS, ...extra } });
}

function html(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=60",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'",
      ...SECURITY_HEADERS,
    },
  });
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
}

function randomBase32(n: number): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  return Array.from(bytes, (b) => alphabet[b % 32]).join("");
}

function hex(bytes: ArrayBuffer | Uint8Array): string {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(text: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

/** Constant-time comparison of two equal-length hex strings. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function readJson(req: Request): Promise<unknown> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY) throw new HttpError(413, "body too large");
  const text = await req.text();
  if (text.length > MAX_BODY) throw new HttpError(413, "body too large");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, "body is not JSON");
  }
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function getApp(env: Env, id: string): Promise<AppRecord | null> {
  if (!ID_RE.test(id)) return null;
  const raw = await env.APPS.get(`app:${id}`);
  return raw === null ? null : (JSON.parse(raw) as AppRecord);
}

async function getSnapshot(env: Env, id: string): Promise<Snapshot | null> {
  const raw = await env.APPS.get(`snap:${id}`);
  return raw === null ? null : (JSON.parse(raw) as Snapshot);
}

async function createApp(req: Request, env: Env, origin: string, now: Date): Promise<Response> {
  const ip = req.headers.get("cf-connecting-ip") ?? "unknown";
  const bucket = `rl:${ip}:${now.toISOString().slice(0, 13)}`;
  const used = Number((await env.APPS.get(bucket)) ?? "0");
  if (used >= CREATES_PER_IP_PER_HOUR) return json(429, { error: "too many apps created from this address; try again in an hour" });
  const parsed = createSchema.safeParse(await readJson(req));
  if (!parsed.success) return json(400, { error: "invalid app", issues: parsed.error.issues.map((i) => i.path.join(".") || i.message) });
  const appId = `app_${randomBase32(16)}`;
  const token = `skt_${hex(crypto.getRandomValues(new Uint8Array(32)))}`;
  const record: AppRecord = { ...parsed.data, tokenHash: await sha256Hex(token), createdAt: now.toISOString() };
  await env.APPS.put(`app:${appId}`, JSON.stringify(record));
  await env.APPS.put(bucket, String(used + 1), { expirationTtl: 3600 });
  return json(201, { appId, token, pageUrl: `${origin}/a/${appId}` });
}

async function putSnapshot(req: Request, env: Env, id: string, origin: string): Promise<Response> {
  const app = await getApp(env, id);
  if (app === null) return json(404, { error: "no such app" });
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (token === "" || !safeEqual(await sha256Hex(token), app.tokenHash)) return json(401, { error: "bad token" });
  const parsed = snapshotSchema.safeParse(await readJson(req));
  if (!parsed.success) return json(400, { error: "invalid snapshot", issues: parsed.error.issues.slice(0, 10).map((i) => i.path.join(".") || i.message) });
  if (parsed.data.app.contract !== app.contract) return json(409, { error: "snapshot is for a different contract than this app" });
  await env.APPS.put(`snap:${id}`, JSON.stringify(parsed.data));
  return json(200, { pageUrl: `${origin}/a/${id}` });
}

const STYLE = `
:root{--bg:#f7f5f0;--ink:#1d2321;--muted:#5d6763;--card:#fff;--line:#e4e0d6;--accent:#0f6b4f;--accent-soft:#e3f1ea;--warn:#8a5a00}
*{box-sizing:border-box}body{margin:0;font:16px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--bg);color:var(--ink)}
main{max-width:960px;margin:0 auto;padding:40px 20px 64px}
.top{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
.pill{display:inline-block;padding:2px 10px;border-radius:999px;background:var(--accent-soft);color:var(--accent);font-size:13px;font-weight:600}
h1{font-size:34px;line-height:1.15;margin:14px 0 6px;letter-spacing:-.01em}
.sub{color:var(--muted);margin:0 0 28px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:14px;margin-bottom:28px}
.stat{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:18px}
.stat b{display:block;font-size:30px;line-height:1.1}.stat span{color:var(--muted);font-size:14px}
section{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:20px;margin-bottom:18px}
h2{font-size:18px;margin:0 0 12px}
table{width:100%;border-collapse:collapse;font-size:14px}th,td{text-align:left;padding:8px 6px;border-bottom:1px solid var(--line);white-space:nowrap}
th{color:var(--muted);font-weight:600}.scroll{overflow-x:auto}
code{font:13px ui-monospace,SFMono-Regular,Menlo,monospace}
.share{display:inline-flex;align-items:center;gap:8px;background:var(--ink);color:#fff;text-decoration:none;padding:10px 16px;border-radius:10px;font-weight:600}
.note{color:var(--muted);font-size:13px}
.ok{color:var(--accent)}.bad{color:var(--warn)}
a{color:var(--accent)}
`;

function stat(value: string, label: string): string {
  return `<div class="stat"><b>${escapeHtml(value)}</b><span>${escapeHtml(label)}</span></div>`;
}

export function renderPage(app: AppRecord, snap: Snapshot | null, pageUrl: string): string {
  const title = `${app.name} on Terminal 3`;
  const head = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><meta name="description" content="Live usage of ${escapeHtml(app.name)}, a private-data agent on Terminal 3."><meta property="og:title" content="${escapeHtml(title)}"><style>${STYLE}</style></head><body><main>`;
  const foot = `<p class="note">Built with <a href="${REPO}">Sealkit</a> on Terminal 3 testnet. Figures are submitted by the app owner from their own Terminal 3 activity log; each receipt hash is a ledger entry hash Terminal 3 can check.</p></main></body></html>`;
  const top = `<div class="top"><span class="pill">Terminal 3 testnet · ${escapeHtml(app.template)} template</span></div><h1>${escapeHtml(app.name)}</h1><p class="sub">A private-data agent: it acts for people without seeing their data. Contract <code>${escapeHtml(app.contract)}</code></p>`;
  if (snap === null) return `${head}${top}<section><h2>No usage yet</h2><p>The owner has not published a snapshot. Run <code>sealkit_traction</code> with <code>publish: true</code>.</p></section>${foot}`;
  const stats = [
    stat(String(snap.uniqueDids), "unique DIDs"),
    stat(String(snap.customers), "customers served"),
    stat(String(snap.agents), "agents"),
    stat(String(snap.calls.total), "calls on the ledger"),
    stat(snap.credits.total.toLocaleString("en-US", { maximumFractionDigits: 2 }), "credits consumed"),
  ].join("");
  const outcomes = `<p><span class="ok">${String(snap.calls.success)} succeeded</span> · ${String(snap.calls.denied)} denied · <span class="bad">${String(snap.calls.error)} failed</span>${snap.firstCallAt === undefined ? "" : ` · first call ${escapeHtml(snap.firstCallAt.slice(0, 10))}`}${snap.truncated ? " · older history not counted" : ""}</p>`;
  const fns = Object.entries(snap.byFunction)
    .sort((a, b) => b[1] - a[1])
    .map(([f, n]) => `<tr><td><code>${escapeHtml(f)}</code></td><td>${String(n)}</td></tr>`)
    .join("");
  const receipts = snap.receipts
    .map(
      (r) =>
        `<tr><td>${String(r.seq)}</td><td>${escapeHtml(r.at.replace("T", " ").slice(0, 16))}</td><td><code>${escapeHtml(r.function)}</code></td><td>${escapeHtml(r.outcome)}</td><td>${escapeHtml(r.caller)}</td><td><code>${escapeHtml(r.actor)}</code></td><td><code>${escapeHtml(r.onBehalfOf)}</code></td><td><code title="${escapeHtml(r.hash)}">${escapeHtml(r.hash.slice(0, 12))}…</code></td></tr>`,
    )
    .join("");
  const share = `<p><a class="share" href="${escapeHtml(shareUrl(snap, pageUrl))}" rel="noopener" target="_blank">Share on X</a></p>`;
  return `${head}${top}<div class="grid">${stats}</div>${share}<section><h2>Calls</h2>${outcomes}<table><thead><tr><th>Function</th><th>Calls</th></tr></thead><tbody>${fns}</tbody></table></section><section><h2>Latest receipts</h2><div class="scroll"><table><thead><tr><th>Seq</th><th>UTC</th><th>Function</th><th>Outcome</th><th>Caller</th><th>Actor</th><th>For</th><th>Entry hash</th></tr></thead><tbody>${receipts}</tbody></table></div><p class="note">Credits: ${escapeHtml(snap.credits.developerCharges.toLocaleString("en-US", { maximumFractionDigits: 2 }))} charged to the owner, ${escapeHtml(snap.credits.agentEstimatedSpend.toLocaleString("en-US", { maximumFractionDigits: 2 }))} spent by agents (estimate) of ${escapeHtml(snap.credits.agentFunded.toLocaleString("en-US", { maximumFractionDigits: 2 }))} funded. Snapshot ${escapeHtml(snap.generatedAt)}. ${escapeHtml(snap.credits.note)}</p></section>${foot}`;
}

function landing(): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sealkit traction</title><style>${STYLE}</style></head><body><main><span class="pill">Terminal 3 testnet</span><h1>Sealkit traction pages</h1><p class="sub">Every app built with Sealkit gets a public page here showing its live usage on Terminal 3.</p><p><a href="${REPO}">Get Sealkit</a></p></main></body></html>`;
}

export async function handle(req: Request, env: Env, now = new Date()): Promise<Response> {
  const url = new URL(req.url);
  const origin = url.origin;
  const path = url.pathname.replace(/\/+$/, "") || "/";
  try {
    if (path === "/" && req.method === "GET") return html(200, landing());
    if (path === "/api/apps" && req.method === "POST") return await createApp(req, env, origin, now);
    const snapMatch = /^\/api\/apps\/([^/]+)\/snapshot$/.exec(path);
    if (snapMatch?.[1] !== undefined && req.method === "PUT") return await putSnapshot(req, env, snapMatch[1], origin);
    const apiMatch = /^\/api\/apps\/([^/]+)$/.exec(path);
    if (apiMatch?.[1] !== undefined && req.method === "GET") {
      const app = await getApp(env, apiMatch[1]);
      if (app === null) return json(404, { error: "no such app" });
      const { tokenHash: _omit, ...pub } = app;
      return json(200, { app: pub, snapshot: await getSnapshot(env, apiMatch[1]) }, { "access-control-allow-origin": "*" });
    }
    const pageMatch = /^\/a\/([^/]+)$/.exec(path);
    if (pageMatch?.[1] !== undefined && req.method === "GET") {
      const app = await getApp(env, pageMatch[1]);
      if (app === null) return html(404, `<!doctype html><title>Not found</title><p>No such app.</p>`);
      return html(200, renderPage(app, await getSnapshot(env, pageMatch[1]), `${origin}/a/${pageMatch[1]}`));
    }
    return json(404, { error: "not found" });
  } catch (err) {
    if (err instanceof HttpError) return json(err.status, { error: err.message });
    return json(500, { error: "internal error" });
  }
}

export default {
  fetch(req: Request, env: Env): Promise<Response> {
    return handle(req, env);
  },
};
