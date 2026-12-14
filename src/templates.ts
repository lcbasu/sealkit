/**
 * Contract templates. Sealkit never copies Terminal 3 code into this repo: the
 * scaffold step fetches the upstream sample at a pinned commit, verifies the
 * commit hash, and leaves the upstream licence files in place. Each entry
 * records what the sample needs on Terminal 3 (maps, sealed secrets, egress
 * hosts, which functions the agent may call) so the later steps are data-driven.
 */
export interface SecretSpec {
  /** Map tail the secret is sealed into. */
  map: string;
  /** Key inside the map that the contract reads. */
  key: string;
  /** Env var (in the project's .env) the value is read from. Never a tool argument. */
  env: string;
  /** Testnet guard: the value must match this, e.g. a vendor *test* key prefix. */
  mustMatch?: RegExp;
  /** What to tell the developer when the value is missing or rejected. */
  hint: string;
}

export interface SampleCall {
  function: string;
  as: "self" | "agent";
  /** Input JSON, or a path (inside the project) to a JSON file with it. */
  input?: unknown;
  inputFile?: string;
  note: string;
}

export interface Template {
  id: "flight" | "vault";
  title: string;
  summary: string;
  upstream: { repo: string; commit: string; licence: string; licenceNote: string };
  tail: string;
  version: string;
  wasmPath: string;
  maps: readonly string[];
  secrets: readonly SecretSpec[];
  egressHosts: readonly string[];
  agentFunctions: readonly string[];
  selfFunctions: readonly string[];
  /** Agent credit policy. Terminal 3 has no call that reads an agent's balance, so Sealkit keeps an estimate. */
  agentCredits: {
    /** Estimated credits one agent call costs (upper bound; see source). */
    perCall: number;
    /** Top up before an agent call when the estimated balance is below this. */
    floor: number;
    /** Credits moved per top-up (initial funding and automatic top-ups). */
    topUp: number;
    source: string;
  };
  keywords: readonly string[];
  sampleCalls: readonly SampleCall[];
}

function inDays(days: number, now: Date): string {
  const d = new Date(now.getTime() + days * 86_400_000);
  return d.toISOString().slice(0, 10);
}

export function flightSearchInput(now = new Date()): Record<string, unknown> {
  return { origin: "LHR", destination: "JFK", departure_date: inDays(30, now), cabin_class: "economy", adult_count: 1 };
}

export const TEMPLATES: readonly Template[] = [
  {
    id: "flight",
    title: "Flight booking without seeing the passport (Duffel test mode)",
    summary:
      "Agent searches and books flights through Duffel. Name and email go out as {{profile.*}} placeholders, the passport comes from the traveller's sealed record; the agent only sees offers and a booking reference.",
    upstream: {
      repo: "https://github.com/Terminal-3/z-tenant-flight",
      commit: "57567d7ac179f32d2de8d00247ae391506bd10f1",
      licence: "MIT",
      licenceNote: "Declared as MIT in the upstream Cargo.toml and starter/package.json; the repo ships no LICENSE file.",
    },
    tail: "flight",
    version: "0.7.0",
    wasmPath: "target/wasm32-wasip2/release/z_tenant_flight.wasm",
    maps: ["secrets", "travellers"],
    secrets: [
      {
        map: "secrets",
        key: "duffel_api_key",
        env: "DUFFEL_API_KEY",
        mustMatch: /^duffel_test_/,
        hint: "Create a free Duffel account, switch the dashboard to test mode, create an access token (it starts with duffel_test_) and put DUFFEL_API_KEY=<token> in the project's .env yourself. Never paste it into the chat.",
      },
    ],
    egressHosts: ["api.duffel.com"],
    agentFunctions: ["search-offers", "book-offer"],
    selfFunctions: ["save-traveller", "forget-traveller"],
    agentCredits: {
      perCall: 50,
      floor: 100,
      topUp: 300,
      source: "Terminal 3 flight-booking docs: one search used 5 credits, 100 covered one search and one booking, fund at least 300. Not yet measured by Sealkit.",
    },
    keywords: ["flight", "fly", "book", "booking", "travel", "trip", "airline", "passport", "duffel", "ticket", "itinerary"],
    sampleCalls: [
      {
        function: "save-traveller",
        as: "self",
        inputFile: "examples/traveller.json",
        note: "Seals the fictional sample traveller as you (the customer). Real details: the customer edits a copy in their own editor, never through an AI assistant.",
      },
      { function: "search-offers", as: "agent", note: "The agent searches Duffel; no personal data involved." },
    ],
  },
  {
    id: "vault",
    title: "Private customer vault with yes/no checks (KYC, age, income)",
    summary:
      "The customer stores a bank-style record in the enclave; the agent asks yes/no questions (over 18? KYC verified? income above X?) and never sees a value. No outbound HTTP.",
    upstream: {
      repo: "https://github.com/Terminal-3/agent-vault-starter",
      commit: "1c133f9035ed92db793daef0ce464beb87608014",
      licence: "Apache-2.0",
      licenceNote: "Apache-2.0 with LICENSE and NOTICE (Copyright 2026 Terminal 3) in the upstream repo.",
    },
    tail: "vault",
    version: "0.1.0",
    wasmPath: "target/wasm32-wasip2/release/agent_vault_starter.wasm",
    maps: ["vault"],
    secrets: [],
    egressHosts: [],
    agentFunctions: ["check"],
    selfFunctions: ["store", "forget"],
    agentCredits: {
      perCall: 41,
      floor: 82,
      topUp: 125,
      source:
        "Measured on testnet 14 Dec 2026 (Sealkit e2e): the same check as a self call cost 40.106772 credits; an agent funded 5 credits ran one check, then the next was refused with insufficient_credit.",
    },
    keywords: ["kyc", "age", "income", "vault", "verify", "verification", "bank", "check", "eligibility", "eligible", "loan", "credit", "onboarding", "compliance"],
    sampleCalls: [
      { function: "store", as: "self", inputFile: "examples/customer.json", note: "Seals the fictional sample customer as you." },
      { function: "check", as: "agent", inputFile: "examples/rules.json", note: "The agent asks yes/no questions and gets booleans back." },
    ],
  },
];

export function getTemplate(id: string): Template | undefined {
  return TEMPLATES.find((t) => t.id === id);
}

/** Pick the template whose keywords best match a free-text goal. Ties and no match fall back to the vault. */
export function matchTemplate(goal: string): { template: Template; score: number; matched: string[] } {
  const words = new Set<string>();
  for (const w of goal.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    words.add(w);
    // Cheap stemming so "books", "flights", "booking" and "verified" hit their keywords.
    for (const suffix of ["ing", "ed", "es", "s"]) if (w.length > suffix.length + 2 && w.endsWith(suffix)) words.add(w.slice(0, -suffix.length));
  }
  let best: { template: Template; score: number; matched: string[] } | undefined;
  for (const t of TEMPLATES) {
    const matched = t.keywords.filter((k) => words.has(k));
    if (best === undefined || matched.length > best.score) best = { template: t, score: matched.length, matched };
  }
  if (best === undefined || best.score === 0) {
    const vault = TEMPLATES.find((t) => t.id === "vault") as Template;
    return { template: vault, score: 0, matched: [] };
  }
  return best;
}
