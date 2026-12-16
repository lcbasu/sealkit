# Sealkit

Ship a private-data agent on [Terminal 3](https://terminal3.io) from one prompt, and keep it running.

Sealkit is an MCP server your coding agent calls (Claude Code, Codex, Cursor). Every step is a tested tool rather than code the assistant writes on the fly:

- **It does the work.** Builds the contract, registers it under your DID, seals the vendor key in the enclave, grants one egress host, and calls the contract as you and as your agent.
- **Re-runs just work.** Steps are idempotent, unchanged grants and maps are skipped (they cost credits), and your agent is topped up automatically before it runs out.
- **Every credit is accounted for.** Each step records what it cost, measured from your balance.
- **Every app gets a public traction page.** Unique DIDs, calls, credits and ledger receipts, with a "Share on X" link that tags @terminal3io.

Type *"build me an agent that books flights without seeing the passport"* and that is what happens.

**Use it with Terminal 3's own guide.** Terminal 3's [Get Started prompt](https://docs.terminal3.io/developers/adk/get-started/ai-assistant-prompt) and official [`t3n-adk-quickstart` skill](https://docs.terminal3.io/developers/adk/support/ai-coding-assistants) teach the platform; Sealkit ships apps on it. Sealkit's skill tells your assistant to use theirs for platform pitfalls, and `sealkit_check_account` tells you if it is installed.

**Testnet only.** Sealkit runs against Terminal 3 testnet and refuses any other environment. Duffel runs in test mode. No real bookings, no real money.

## Install (one command)

| Client | Command |
| --- | --- |
| Claude Code (plugin: tools + skill) | `claude plugin install sealkit --marketplace lcbasu/sealkit` |
| Claude Code (tools only) | `claude mcp add sealkit -- npx -y github:lcbasu/sealkit` |
| Codex | `codex mcp add sealkit -- npx -y github:lcbasu/sealkit`, then add [`codex/AGENTS.md`](codex/AGENTS.md) to your project's `AGENTS.md` |
| Cursor | Add to `.cursor/mcp.json`: `{"mcpServers":{"sealkit":{"command":"npx","args":["-y","github:lcbasu/sealkit"]}}}` |

Needs Node.js 22+, git, and Rust with the WASM target: `rustup target add wasm32-wasip2`.

## The one-prompt demo

1. Claim a free Terminal 3 key and test credits at the [claim page](https://www.terminal3.io/claim-page). The key is shown once.
2. Ask your coding agent:

   > Build me an agent that books flights for my customer without seeing their passport. Put it in ~/agents/blind-booker.

3. When Sealkit asks, put the keys in the project's `.env` **in your own editor** (never in the chat):

   ```
   T3N_API_KEY=<from the claim page>
   DUFFEL_API_KEY=<a Duffel test token, duffel_test_...>
   ```

4. The agent runs the steps below. At the end you get the activity-log receipts and, with `SEALKIT_TRACTION_URL` set, a public page with a "Share on X" link that tags @terminal3io.

| Step | Tool | What happens on Terminal 3 |
| --- | --- | --- |
| 1 | `sealkit_plan` | Picks the template (flight or vault) and lists what you do by hand |
| 2 | `sealkit_check_account` | Signs in as your DID; shows credits, organisations, toolchain |
| 3 | `sealkit_scaffold` | Fetches Terminal 3's sample at a pinned commit and checks the hash |
| 4 | `sealkit_build` | `cargo build --release --locked --target wasm32-wasip2` |
| 5 | `sealkit_setup_agent` | Reuses or creates your organisation and agent; agent key goes to `.env` |
| 6 | `sealkit_register` | Registers `z:<your tid>:flight` and its private maps |
| 7 | `sealkit_seal_secret` | Seals the Duffel test key in the contract's `secrets` map |
| 8 | `sealkit_grant` | Agent may call `search-offers` and `book-offer`; egress `api.duffel.com` only |
| 9 | `sealkit_fund_agent` | Funds a new agent once (agents pay their own calls) |
| 10 | `sealkit_test_call` | Calls as you, then as the agent; tops the agent up first if its estimated balance is under the floor |
| 11 | `sealkit_activity_log` | Reads the tamper-evident log: who called, for whom, outcome, entry hash |
| 12 | `sealkit_traction` | Builds the app's snapshot: unique DIDs, calls, credits, receipts |

## Measured costs (Terminal 3 testnet)

Source: Sealkit's own e2e runs on 14 Dec 2026, vault template, measured as the developer's balance before minus after each step.

| Step | Credits |
| --- | --- |
| Register a contract version | 1,350.12 |
| Point a map at the contract (map update) | 70.10 |
| Grant the agent (delegation update) | 190.61 |
| Store a record as the customer (self call) | 90.10 |
| `check` as a self call | 40.11 |
| Fund the agent (transfer fee on top of the amount moved) | 0 |
| Read balance, activity log or usage | 0 |
| First full run (register, map, grant, store, agent check) | about 1,700, plus 125 moved to the agent |
| Re-run with nothing changed (store, agent check, top-up when due) | about 90, plus 125 moved to the agent when it nears empty |

Agent calls are billed to the agent's own DID, which no Terminal 3 call can read. An agent funded 5 credits ran exactly one `check`, then the next was refused with `insufficient_credit`. Sealkit therefore assumes 41 credits per vault call (the self-call cost, an upper bound), keeps the agent above 82, and tops up 125 at a time. Credits moved to the agent stay in the agent's balance until it spends them. `SEALKIT_AUTO_TOPUP=off` turns top-ups off.

Terminal 3 testnet's usage feed (`getUsage`) returned no entries for this account, so Sealkit's credit figures come from balance deltas, not from the feed.

## Templates

| Id | What the agent does | Upstream (fetched at a pinned commit) | Upstream licence |
| --- | --- | --- | --- |
| `flight` | Searches and books flights through Duffel; name and email go out as `{{profile.*}}` placeholders, the passport from the traveller's sealed record | [Terminal-3/z-tenant-flight](https://github.com/Terminal-3/z-tenant-flight) @ `57567d7` | MIT, declared in its `Cargo.toml` (the repo has no LICENSE file) |
| `vault` | Answers yes/no questions (over 18? KYC verified? income above X?) about a sealed customer record | [Terminal-3/agent-vault-starter](https://github.com/Terminal-3/agent-vault-starter) @ `1c133f9` | Apache-2.0 |

A payroll template will follow if Terminal 3 publishes a licensed payroll sample.

## How secrets are handled

- Keys are read only from the project's git-ignored `.env` or the environment. No tool takes a key as an argument.
- Every tool result is redacted: the exact values Sealkit loaded, plus Terminal 3, Duffel and bearer-token patterns.
- `.env` is written atomically with mode 600; scaffold adds `.env` to `.gitignore`.
- Vendor keys must be test keys (`duffel_test_…`); live keys are refused.
- Programs run through `execFile` with argument arrays, never a shell.

## Traction page

`traction/` is a Cloudflare Worker with KV. Each app gets `/a/<appId>` showing unique DIDs, customers, agents, calls by outcome and function, credits charged to the owner, and the latest ledger receipts, plus a Share on X button. Snapshots are submitted by the app owner (per-app token, stored only as a hash) from their own Terminal 3 activity log; the page says so.

Live instance: https://sealkit-traction.lokesh-4ec.workers.dev (example page: https://sealkit-traction.lokesh-4ec.workers.dev/a/app_tj7vr7mqa4sacvsu). Deploy your own: `cd traction && npm ci && npx wrangler kv namespace create APPS`, paste the id into `wrangler.toml`, `npm run deploy`, then set `SEALKIT_TRACTION_URL` in your project's `.env`.

## Develop

```
npm ci
npm run check        # eslint, tsc, vitest with a 90% coverage gate
npm run build
npm run e2e:real     # real Terminal 3 testnet run; needs T3N_API_KEY (+ DUFFEL_API_KEY) in .env
```

`npm run e2e:real -- --template vault` is the cheaper first run (no vendor key). The tests never call Terminal 3: they use an in-memory fake behind the `T3Gateway` interface and a mocked SDK that checks the exact call shapes.

Research notes: [docs/research.html](docs/research.html). Plan: [docs/plan.html](docs/plan.html).

## Attribution

Sealkit contains no Terminal 3 code. It points to Terminal 3's own `t3n-adk-quickstart` skill and Get Started prompt rather than copying them. Its scaffold step fetches Terminal 3's public samples into your own project, where they keep their licences. Built on [`@terminal3/t3n-sdk`](https://www.npmjs.com/package/@terminal3/t3n-sdk) (MIT) and the [Model Context Protocol SDK](https://github.com/modelcontextprotocol/typescript-sdk) (MIT). Terminal 3 is a trademark of its owner; Sealkit is an independent project. See [NOTICE](NOTICE).

## Licence

Apache-2.0. See [LICENSE](LICENSE).
