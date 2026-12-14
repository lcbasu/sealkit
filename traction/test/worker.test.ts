import { describe, expect, it } from "vitest";
import { computeSnapshot } from "../../src/traction-schema.js";
import worker, { escapeHtml, handle, renderPage, safeEqual, sha256Hex, type KV } from "../src/worker.js";

const TID = "ab".repeat(20);
const CONTRACT = `z:${TID}:flight`;
const ORIGIN = "https://traction.example.dev";

class MemKV implements KV {
  data = new Map<string, string>();
  async get(k: string) {
    return this.data.get(k) ?? null;
  }
  async put(k: string, v: string) {
    this.data.set(k, v);
  }
}

function req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    ...(body !== undefined && { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
}

function snapshot(name = "Blind <booker>", contract = CONTRACT) {
  const did = `did:t3n:${TID}`;
  const agent = `did:t3n:${"cd".repeat(20)}`;
  return computeSnapshot({
    name,
    template: "flight",
    contract,
    maps: [],
    entries: [
      { seq_no: 1, hash: "a".repeat(64), timestamp_ms: 1_765_000_000_000, caller_type: "human", actor: did, on_behalf_of: did, function: "save-traveller", outcome: "success" },
      { seq_no: 2, hash: "b".repeat(64), timestamp_ms: 1_765_000_001_000, caller_type: "agent", actor: agent, on_behalf_of: did, function: "search-offers", outcome: "error" },
    ],
    usage: [],
    truncated: true,
    now: new Date("2026-12-14T00:00:00Z"),
  });
}

async function createApp(env: { APPS: MemKV }) {
  const res = await handle(req("POST", "/api/apps", { name: "Blind <booker>", template: "flight", contract: CONTRACT }, { "cf-connecting-ip": "1.2.3.4" }), env);
  expect(res.status).toBe(201);
  return (await res.json()) as { appId: string; token: string; pageUrl: string };
}

describe("traction worker", () => {
  it("creates an app, stores only the token hash, accepts a snapshot and renders the page", async () => {
    const env = { APPS: new MemKV() };
    const { appId, token, pageUrl } = await createApp(env);
    expect(appId).toMatch(/^app_[a-z2-7]{16}$/);
    expect(token).toMatch(/^skt_[0-9a-f]{64}$/);
    expect(pageUrl).toBe(`${ORIGIN}/a/${appId}`);
    expect([...env.APPS.data.values()].join("")).not.toContain(token);

    const empty = await handle(req("GET", `/a/${appId}`), env);
    expect(await empty.text()).toContain("No usage yet");

    const put = await handle(req("PUT", `/api/apps/${appId}/snapshot`, snapshot(), { authorization: `Bearer ${token}` }), env);
    expect(put.status).toBe(200);

    const page = await handle(req("GET", `/a/${appId}/`), env);
    expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
    const body = await page.text();
    expect(body).toContain("Blind &lt;booker&gt;");
    expect(body).not.toContain("<booker>");
    expect(body).toContain("unique DIDs");
    expect(body).toContain("x.com/intent/post?text=");
    expect(body).toContain("40terminal3io");
    expect(body).toContain("older history not counted");

    const api = await handle(req("GET", `/api/apps/${appId}`), env);
    const data = (await api.json()) as { app: Record<string, unknown>; snapshot: { uniqueDids: number } };
    expect(data.app.tokenHash).toBeUndefined();
    expect(data.snapshot.uniqueDids).toBe(2);
  });

  it("rejects bad tokens, bad snapshots, other contracts and big bodies", async () => {
    const env = { APPS: new MemKV() };
    const { appId, token } = await createApp(env);
    const path = `/api/apps/${appId}/snapshot`;
    expect((await handle(req("PUT", path, snapshot()), env)).status).toBe(401);
    expect((await handle(req("PUT", path, snapshot(), { authorization: "Bearer skt_wrong" }), env)).status).toBe(401);
    expect((await handle(req("PUT", path, { v: 2 }, { authorization: `Bearer ${token}` }), env)).status).toBe(400);
    expect((await handle(req("PUT", path, snapshot("x", `z:${"ef".repeat(20)}:flight`), { authorization: `Bearer ${token}` }), env)).status).toBe(409);
    expect((await handle(req("PUT", path, "{nope", { authorization: `Bearer ${token}` }), env)).status).toBe(400);
    expect((await handle(req("PUT", path, "x".repeat(70_000), { authorization: `Bearer ${token}` }), env)).status).toBe(413);
    expect((await handle(req("PUT", path, "{}", { authorization: `Bearer ${token}`, "content-length": "999999" }), env)).status).toBe(413);
    expect((await handle(req("PUT", "/api/apps/app_aaaaaaaaaaaaaaaa/snapshot", snapshot(), { authorization: `Bearer ${token}` }), env)).status).toBe(404);
  });

  it("validates app creation and rate-limits per address", async () => {
    const env = { APPS: new MemKV() };
    expect((await handle(req("POST", "/api/apps", { name: "", template: "flight", contract: "nope" }), env)).status).toBe(400);
    expect((await handle(req("POST", "/api/apps", {}), env)).status).toBe(400);
    for (let i = 0; i < 10; i++) await createApp(env);
    const res = await handle(req("POST", "/api/apps", { name: "x", template: "flight", contract: CONTRACT }, { "cf-connecting-ip": "1.2.3.4" }), env);
    expect(res.status).toBe(429);
    // A request with no client address shares one bucket.
    expect((await handle(req("POST", "/api/apps", { name: "x", template: "flight", contract: CONTRACT }), env)).status).toBe(201);
  });

  it("serves the landing page and 404s", async () => {
    const env = { APPS: new MemKV() };
    expect(await (await worker.fetch(req("GET", "/"), env)).text()).toContain("Sealkit traction pages");
    expect((await handle(req("GET", "/a/../../etc"), env)).status).toBe(404);
    expect((await handle(req("GET", "/a/app_bbbbbbbbbbbbbbbb"), env)).status).toBe(404);
    expect((await handle(req("GET", "/api/apps/app_bbbbbbbbbbbbbbbb"), env)).status).toBe(404);
    expect((await handle(req("DELETE", "/api/apps"), env)).status).toBe(404);
  });

  it("returns 500 without details when storage fails", async () => {
    const env = { APPS: { get: () => Promise.reject(new Error("kv down")), put: () => Promise.resolve() } };
    const res = await handle(req("GET", "/a/app_bbbbbbbbbbbbbbbb"), env);
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("kv down");
  });

  it("escapes, hashes and compares safely", async () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(safeEqual("ab", "ab")).toBe(true);
    expect(safeEqual("ab", "ac")).toBe(false);
    expect(safeEqual("ab", "abc")).toBe(false);
    const html = renderPage({ name: "n", template: "vault", contract: CONTRACT, tokenHash: "", createdAt: "" }, { ...snapshot(), firstCallAt: undefined } as never, "https://p");
    expect(html).not.toContain("first call");
  });
});
