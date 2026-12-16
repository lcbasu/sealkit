// Sealkit film. Every frame is a pure function of t (seconds): window.seek(t) sets the whole stage.
// Captions only, no voice. Every product value on screen comes from capture/run.jsonl (via prep.py -> assets/data.js):
// the published sealkit-mcp@0.1.1 run on Terminal 3 testnet, 16 Dec 2026. The traction scene is a screenshot of the
// live page that run published (capture/web/). window.TIMELINE and window.EVENTS drive audio.py and mix.py.
// Adapted from the Leapfrog film.
(function () {
  const $ = (id) => document.getElementById(id);
  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
  const ease = (x) => { x = clamp(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
  const out = (x) => 1 - Math.pow(1 - clamp(x), 3);
  const seg = (u, a, b) => ease((u - a) / (b - a));
  const segO = (u, a, b) => out((u - a) / (b - a));
  const lerp = (a, b, p) => a + (b - a) * p;
  const css = (el, o) => { for (const k in o) el.style[k] = o[k]; };
  const show = (el, p, dy = 18) => css(el, { opacity: p, transform: `translateY(${(1 - p) * dy}px)` });
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const CHECK = `<svg><use href="#i-check"/></svg>`;
  const short = (d) => d.replace(/^(did:t3n:)?([0-9a-f]{6})[0-9a-f]+([0-9a-f]{4})$/, (m, p, a, b) => `${p || ""}${a}…${b}`);
  const shortC = (c) => c.replace(/^z:([0-9a-f]{6})[0-9a-f]+([0-9a-f]{4}):/, "z:$1…$2:");
  const fmt = (n, d = 0) => Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });

  // ---------- data ----------
  const CALLS = window.DATA.calls;
  const call = (tool, k = 0) => CALLS.filter((c) => c.tool === tool)[k];
  const LIST = call("tools/list").tools;
  const ACCT = call("sealkit_check_account").body;
  const PLAN = call("sealkit_plan");
  const TC = call("sealkit_test_call", 0), BK = call("sealkit_test_call", 1);
  const LOG = call("sealkit_activity_log").body, TR = call("sealkit_traction").body;

  // ---------- timeline ----------
  const ORDER = ["hook", "brand", "install", "prompt", "setup", "book", "traction", "close"];
  const LEN = { hook: 8.5, brand: 6.5, install: 18, prompt: 13, setup: 24, book: 23, traction: 17, close: 10.5 };
  const T = {}; let acc = 0.2;
  for (const id of ORDER) { T[id] = { start: acc, voice: acc, len: LEN[id] }; acc += LEN[id]; }
  const TOTAL = +acc.toFixed(3);
  const EVENTS = [];
  const ev = (t, type, o = {}) => EVENTS.push({ t: +t.toFixed(3), type, ...o });
  window.TIMELINE = { order: ORDER, beats: ORDER, T, total: TOTAL, duck: [] };
  window.EVENTS = EVENTS; window.DIEGETIC = [];

  const FADE = 0.55, WIN = {};
  ORDER.forEach((id, i) => { WIN["s-" + id] = [i ? T[id].start : -1, i < ORDER.length - 1 ? T[ORDER[i + 1]].start + FADE + 0.05 : TOTAL + 2]; });
  for (const id in WIN) if (id !== "s-hook") ev(WIN[id][0] - 0.05, "whoosh", { v: 0.4 });
  const caption = (sec, t) => { const c = sec.querySelector(".cap"); if (c) show(c, seg(t - WIN[sec.id][0], 0.5, 1.1), 20); };

  // 1 · hook
  const HK = T.hook.start;
  ev(HK + 0.4, "pop", { v: 0.5 }); ev(HK + 4.2, "pop", { v: 0.6 }); ev(HK + 5.4, "chime", { v: 0.8 });
  function hook(t) {
    const u = t - HK;
    const p = segO(u, 0.1, 0.9); css($("pp"), { opacity: p, transform: `translateY(${(1 - p) * 40}px) rotate(${-4 + 4 * p}deg)` });
    show($("hk0"), seg(u, 0.5, 1.2), 22);
    show($("hk1"), seg(u, 3.6, 4.3), 22);
    $("hk-hl").style.setProperty("--hl-w", `${100 * seg(u, 4.6, 5.6)}%`);
    const s = seg(u, 5.2, 6.0);
    css($("pp-blur"), { backdropFilter: `blur(${14 * s}px)`, background: `rgb(12 122 98 / ${0.35 * s})` });
    css($("pp-lock"), { opacity: s, transform: `scale(${0.6 + 0.4 * segO(u, 5.2, 6.0)})` });
  }

  // 2 · brand
  ev(T.brand.start + 0.15, "chime");
  function brand(t) {
    const u = t - T.brand.start;
    const m = segO(u, 0.1, 0.9); css($("br-wm"), { opacity: m, transform: `translateY(${(1 - m) * 30}px)` });
    show($("br-tag"), seg(u, 0.9, 1.5), 16);
    $("br-hl").style.setProperty("--hl-w", `${100 * seg(u, 1.6, 2.4)}%`);
    [...$("br-chips").children].forEach((c, i) => show(c, seg(u, 2.4 + i * 0.25, 2.9 + i * 0.25), 14));
  }
  [0, 1, 2, 3].forEach((i) => ev(T.brand.start + 2.5 + i * 0.25, "tick"));

  // 3 · step 1: npx, the 12 tools, .env, check_account
  const IN = T.install.start;
  const inRows = [
    { t: 0.6, h: `<span class="cmd">$ npx -y sealkit-mcp@0.1.1</span>` },
    { t: 1.6, h: `<span class="dim">sealkit MCP server ready (stdio, Terminal 3 testnet)</span>` },
    { t: 2.4, h: `<span class="ok">tools/list → ${LIST.length} tools</span>` },
    ...LIST.map((x, i) => ({ t: 3.0 + i * 0.32, h: `  <span class="k">${esc(x.name.padEnd(22))}</span><span class="dim">${esc(x.title.length > 46 ? x.title.slice(0, 45) + "…" : x.title)}</span>` })),
  ];
  inRows.forEach((r) => ev(IN + r.t, "tick"));
  const cfg = ACCT.configured, tch = ACCT.toolchain;
  $("in-chips").innerHTML = [
    ["T3N key", cfg.T3N_API_KEY], ["Duffel test key", cfg.DUFFEL_API_KEY], ["git", tch.git], ["cargo", tch.cargo], ["wasm32-wasip2", tch.wasm32Wasip2],
  ].filter((x) => x[1]).map((x) => `<span class="chip ok">${CHECK}${x[0]}</span>`).join("") +
    `<span class="chip sky">${fmt(ACCT.account.credits, 2)} testnet credits</span>`;
  const INC = [...$("in-chips").children];
  ev(IN + 8.2, "pop", { v: 0.4 }); ev(IN + 10.6, "pop", { v: 0.4 });
  INC.forEach((c, i) => ev(IN + 13.0 + i * 0.22, "check", { k: i }));
  function install(t) {
    const u = t - IN;
    show($("in-tm"), segO(u, 0, 0.6), 24);
    $("in-pre").innerHTML = inRows.filter((r) => u >= r.t).map((r) => r.h).join("\n");
    show($("in-cc"), seg(u, 8.0, 8.6), 20);
    show($("in-env"), seg(u, 10.4, 11.0), 20);
    show($("in-acct"), seg(u, 12.6, 13.1), 20);
    INC.forEach((c, i) => show(c, seg(u, 13.0 + i * 0.22, 13.4 + i * 0.22), 10));
  }

  // 4 · step 2: prompt typed, then the real sealkit_plan result
  const PR = T.prompt.start;
  const PROMPT = "Build me an agent that books a flight for my customer without seeing their passport.";
  const TY = [0.8, 4.6];
  for (let k = 0; k < PROMPT.length; k += 3) ev(PR + lerp(TY[0], TY[1], k / PROMPT.length), "tick", { v: 0.6 });
  ev(PR + 5.6, "pop", { v: 0.5 });
  $("pr-ms").textContent = `· ${PLAN.ms} ms`;
  $("pr-tpl").textContent = PLAN.body.template;
  $("pr-title").textContent = PLAN.body.title;
  $("pr-kw").innerHTML = PLAN.body.matchedKeywords.map((k) => `<span class="chip ok">${esc(k)}</span>`).join("");
  $("pr-conf").innerHTML = `<span class="chip ok">${CHECK}${esc(PLAN.body.confidence)}</span><span class="chip sky">${esc(PLAN.body.network)}</span>`;
  const KW = [...$("pr-kw").children];
  KW.forEach((c, i) => ev(PR + 6.6 + i * 0.3, "check", { k: i }));
  function prompt(t) {
    const u = t - PR;
    show($("pr-box"), segO(u, 0, 0.6), 24);
    const n = Math.round(PROMPT.length * clamp((u - TY[0]) / (TY[1] - TY[0])));
    $("pr-txt").textContent = PROMPT.slice(0, n);
    $("pr-caret").style.opacity = u < TY[1] + 0.6 ? (Math.floor(u * 2.4) % 2 ? 0.25 : 1) : 0;
    show($("pr-plan"), seg(u, 5.5, 6.1), 24);
    KW.forEach((c, i) => show(c, seg(u, 6.6 + i * 0.3, 7.0 + i * 0.3), 10));
    [...$("pr-conf").children].forEach((c, i) => show(c, seg(u, 7.8 + i * 0.3, 8.2 + i * 0.3), 10));
  }

  // 5 · step 3: seven tool calls at their recorded pace
  const SU = T.setup.start;
  const SC = call("sealkit_scaffold"), BU = call("sealkit_build"), AG = call("sealkit_setup_agent"), RG = call("sealkit_register"),
    SS = call("sealkit_seal_secret"), GR = call("sealkit_grant"), FU = call("sealkit_fund_agent");
  const steps = [
    [SC, `${esc(SC.body.upstream.repo.replace("https://github.com/", ""))} @ ${SC.body.upstream.commit.slice(0, 7)} · ${SC.body.upstream.licence}`],
    [BU, `${esc(BU.body.wasm.split("/").pop())} · ${fmt(BU.body.bytes)} bytes`],
    [AG, `agent ${short(AG.body.agent.did)} ${AG.body.agent.status} · key saved to .env, not shown`],
    [RG, `${shortC(RG.body.contract)} v${RG.body.version} · contract #${RG.body.contractId} · ${Object.keys(RG.body.maps).length} private maps`],
    [SS, `${SS.body.sealed.map((s) => s.env).join(", ")} sealed in the enclave · value: ${SS.body.value}`],
    [GR, `agent may call ${GR.body.granted.functions.join(", ")} · egress ${GR.body.granted.egressHosts.join(", ")} only`],
    [FU, `${FU.body.funded.credits} credits moved to the agent · fee ${FU.body.funded.transferFeeCredits}`],
  ];
  $("su-list").innerHTML = steps.map(([c, r]) => `<li><em>${CHECK}</em><span class="n">${c.tool.replace("sealkit_", "")}</span><span class="r">${r}</span><span class="ms">${fmt(c.ms)} ms</span></li>`).join("");
  const SUL = [...$("su-list").children];
  const runA = SC.t, runB = FU.t + FU.ms / 1000;            // recorded seconds: scaffold start to funded agent
  const SW = [1.0, 17.5];                                   // the same span, slowed to the beat
  const recAt = (r) => SU + lerp(SW[0], SW[1], (r - runA) / (runB - runA));
  const doneAt = steps.map(([c]) => recAt(c.t + c.ms / 1000));
  doneAt.forEach((x, i) => ev(x, "check", { k: i }));
  ev(SU + SW[1] + 0.2, "chime", { v: 0.8 });
  function setup(t) {
    SUL.forEach((li, i) => {
      const a = recAt(steps[i][0].t);
      show(li, seg(t, a - 0.2, a + 0.25), 16);
      const on = t >= doneAt[i];
      li.querySelector("em").style.opacity = on ? 1 : 0.25;
      li.querySelector(".ms").style.opacity = on ? 1 : 0;
    });
    const rec = clamp(lerp(0, runB - runA, (t - SU - SW[0]) / (SW[1] - SW[0])), 0, runB - runA);
    $("su-v").textContent = rec.toFixed(1);
    $("su-v").style.color = t >= SU + SW[1] ? "var(--seal)" : "";
    show($("su-sw"), seg(t - SU, 0.3, 0.9), 20);
  }

  // 6 · step 4: search, book, PNR; the enclave side; the receipt
  const BKs = T.book.start;
  const search = TC.body.calls.find((c) => c.function === "search-offers");
  const offers = search.result.offers.slice(0, 3);
  const book = BK.body.calls[0];
  const rc = LOG.entries.find((e) => e.function === "book-offer");
  $("bk-srch").textContent = `search-offers · ${search.result.offers.length} Duffel test offers · ${fmt(search.ms)} ms`;
  $("bk-offers").innerHTML = offers.map((o) => `<div class="offer"><span style="display:flex;gap:14px;align-items:center"><svg width="28" height="28" style="color:var(--sky)"><use href="#i-plane"/></svg><span class="id">${esc(o.id)}</span></span><span class="px">${esc(o.total_amount)} ${esc(o.total_currency)}</span></div>`).join("");
  const bi = BK.args.input;
  $("bk-in").innerHTML = `{ <span class="m">"offer_id"</span>: <span class="s">"${esc(bi.offer_id)}"</span>,\n  <span class="m">"passenger_id"</span>: <span class="s">"${esc(bi.passenger_id)}"</span>,\n  <span class="m">"total_amount"</span>: <span class="s">"${esc(bi.total_amount)}"</span>, <span class="m">"total_currency"</span>: <span class="s">"${esc(bi.total_currency)}"</span> }\n<span class="c">// no name, no email, no passport</span>`;
  $("bk-pnr").textContent = book.result.pnr;
  $("bk-st").innerHTML = `${CHECK}${esc(book.result.status)} · ${fmt(book.ms)} ms`;
  $("bk-rc").innerHTML = `<span class="c">seq</span> ${rc.seq}  <span class="c">fn</span> ${esc(rc.function)}  <span class="c">outcome</span> <span class="s">${esc(rc.outcome)}</span>\n<span class="c">caller</span> ${esc(rc.caller)} ${short(rc.actor)}  <span class="c">for</span> ${short(rc.onBehalfOf)}\n<span class="c">hash</span> ${rc.hash.slice(0, 40)}…`;
  const OF = [...$("bk-offers").children];
  OF.forEach((o, i) => ev(BKs + 1.2 + i * 0.3, "tick"));
  ev(BKs + 3.4, "pop", { v: 0.4 }); ev(BKs + 5.6, "pop", { v: 0.7 }); ev(BKs + 5.7, "chime");
  ev(BKs + 9.0, "pop", { v: 0.4 }); ev(BKs + 12.5, "check", { k: 2 }); ev(BKs + 15.5, "pop", { v: 0.4 });
  function bookS(t) {
    const u = t - BKs;
    show($("bk-agent"), segO(u, 0, 0.6), 24);
    OF.forEach((o, i) => show(o, seg(u, 1.2 + i * 0.3, 1.6 + i * 0.3), 10));
    show($("bk-in"), seg(u, 3.4, 3.9), 14);
    const r = segO(u, 5.6, 6.3); css($("bk-res"), { opacity: r, transform: `scale(${0.9 + 0.1 * r})`, transformOrigin: "left center" });
    show($("bk-enc"), seg(u, 9.0, 9.6), 24);
    show($("bk-egress"), seg(u, 12.4, 12.9), 10);
    show($("bk-log"), seg(u, 15.4, 16.0), 24);
  }

  // 7 · step 5: the live traction page, then Share on X
  const TRs = T.traction.start;
  const page = new URL(TR.pageUrl);
  $("tr-url").textContent = page.host + page.pathname;
  const share = new URL(TR.shareOnX);
  const txt = share.searchParams.get("text");
  $("tr-txt").innerHTML = esc(txt).replace("@terminal3io", `<span class="at">@terminal3io</span>`);
  $("tr-u").textContent = page.host + page.pathname;
  // the screenshot is 1440 css px wide (2x); shown 1160 wide, so 1 page px = 1160/1440 stage px
  const K = 1160 / 1440, SCR = 1280 - Math.round(780 / K);
  const RING = [ // page-px boxes from capture/web/traction-full.png (1440x1280 css)
    { a: 2.6, b: 6.4, x: 258, y: 198, w: 930, h: 100 },    // the five stat cards
    { a: 6.8, b: 9.6, x: 258, y: 322, w: 120, h: 47 },     // Share on X
    { a: 11.0, b: 15.8, x: 278, y: 728, w: 888, h: 318 },  // ledger receipts (after the scroll)
  ];
  RING.forEach((r) => ev(TRs + r.a, "pop", { v: 0.45 }));
  ev(TRs + 7.6, "send");
  function traction(t) {
    const u = t - TRs;
    show($("tr-br"), segO(u, 0, 0.7), 24);
    const scroll = SCR * seg(u, 9.6, 11.0);
    $("tr-img").style.transform = `translateY(${-scroll * K}px)`;
    let on = null; for (const r of RING) if (u >= r.a && u <= r.b) on = r;
    const ring = $("tr-ring");
    if (on) {
      const fade = Math.min(seg(u, on.a, on.a + 0.35), 1 - seg(u, on.b - 0.35, on.b));
      css(ring, { opacity: fade, left: `${on.x * K - 6}px`, top: `${50 + (on.y - (on.a > 10 ? SCR : 0)) * K - 6}px`, width: `${on.w * K + 12}px`, height: `${on.h * K + 12}px` });
    } else ring.style.opacity = 0;
    show($("tr-tw"), seg(u, 7.6, 8.3), 30);
  }

  // 8 · close
  ev(T.close.start + 0.15, "chime"); ev(T.close.start + 2.2, "final");
  function close(t) {
    const u = t - T.close.start;
    const m = segO(u, 0.1, 0.9); css($("cl-wm"), { opacity: m, transform: `translateY(${(1 - m) * 30}px)` });
    show($("cl-line"), seg(u, 0.9, 1.5), 16);
    $("cl-hl").style.setProperty("--hl-w", `${100 * seg(u, 1.8, 2.7)}%`);
    [...$("cl-links").children].forEach((c, i) => show(c, seg(u, 2.8 + i * 0.3, 3.3 + i * 0.3), 12));
    show($("cl-small"), seg(u, 3.6, 4.2), 10);
  }

  const RUN = { "s-hook": hook, "s-brand": brand, "s-install": install, "s-prompt": prompt, "s-setup": setup, "s-book": bookS, "s-traction": traction, "s-close": close };
  window.seek = function (t) {
    for (const id in WIN) {
      const [a, b] = WIN[id], el = $(id);
      const on = t > a - 0.01 && t < b + 0.01;
      el.style.visibility = on ? "visible" : "hidden";
      if (!on) { el.style.opacity = 0; continue; }
      el.style.opacity = id === "s-hook" ? 1 : seg(t, a, a + FADE);
      const u = t - a, s = 1.015 - 0.015 * segO(u, 0, 1.4) + 0.006 * clamp(u / 20);
      css(el, { transformOrigin: "960px 540px", transform: `scale(${s})` });
      RUN[id](t); caption(el, t);
    }
  };
  EVENTS.sort((a, b) => a.t - b.t);
  window.READY = Promise.all([document.fonts.ready, ...[...document.images].map((i) => (i.complete ? 1 : new Promise((r) => (i.onload = i.onerror = r))))]).then(() => window.seek(0));
})();
