# Sealkit (Terminal 3 private-data agents)

Add this file's contents to your project's `AGENTS.md`. Install the MCP server once:

    codex mcp add sealkit -- npx -y github:lcbasu/sealkit

When the developer asks for an agent that acts on personal data without seeing it (or mentions Terminal 3, T3N, a TEE contract or Sealkit), use the `sealkit_*` MCP tools in this order: `sealkit_plan` → `sealkit_check_account` → `sealkit_scaffold` → `sealkit_build` → `sealkit_setup_agent` → `sealkit_register` → `sealkit_seal_secret` → `sealkit_grant` → `sealkit_fund_agent` → `sealkit_test_call` → `sealkit_activity_log` → `sealkit_traction`.

Terminal 3's own `t3n-adk-quickstart` skill (https://docs.terminal3.io/developers/adk/support/ai-coding-assistants) complements this: Sealkit's tools run the steps, the skill explains platform pitfalls. Add both.

Rules:
- Never ask for, accept, print or write a key in the chat. Keys live only in the project's git-ignored `.env` (`T3N_API_KEY` from https://www.terminal3.io/claim-page, `DUFFEL_API_KEY` as a Duffel test token).
- Never put real personal data in a tool input; customers seal their own data from files they edit themselves.
- Terminal 3 testnet only. Contract calls are billed on attempt: never loop or blindly retry them.
- On an error, follow its `hint`. `AGENT_FORBIDDEN`: fund or grant the agent. `INSUFFICIENT_CREDIT`: top up, do not retry.
