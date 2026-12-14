---
name: sealkit
description: Build a private-data agent on Terminal 3 (T3N) with the Sealkit MCP tools. Use when the developer asks for an agent that acts on personal data without seeing it, e.g. "an agent that books flights without seeing the passport", "check KYC or income without seeing the data", or says "Terminal 3", "T3N", "TEE contract" or "Sealkit".
---

# Sealkit: a private-data agent on Terminal 3

Sealkit's MCP tools do the work; you drive them in order and explain each result in one line.

Terminal 3 publishes its own skill, `t3n-adk-quickstart` (https://docs.terminal3.io/developers/adk/support/ai-coding-assistants), and a Get Started prompt. Use them together: Sealkit's tools run the deploy steps with fixed, tested code; Terminal 3's skill is the reference for platform pitfalls when the developer changes the contract or something fails. `sealkit_check_account` reports whether it is installed; if not, suggest the developer adds it.

## Order

1. `sealkit_plan` with the developer's goal. Tell them the template it picked and what they must do by hand.
2. `sealkit_check_account` with the project folder. If `T3N_API_KEY` is missing, stop and ask the developer to claim a key at https://www.terminal3.io/claim-page and add `T3N_API_KEY=...` to the project's `.env` in their own editor.
3. `sealkit_scaffold` into a new, empty folder.
4. `sealkit_build`.
5. `sealkit_setup_agent` (creates or reuses the organisation and agent; saves the agent key to `.env`).
6. `sealkit_register`.
7. `sealkit_seal_secret` (flight: the developer first adds a Duffel **test** token as `DUFFEL_API_KEY` in `.env`).
8. `sealkit_grant`.
9. `sealkit_fund_agent` once for a new agent (vault 125, flight 300 credits). After that `sealkit_test_call` keeps the agent above its floor by itself and says when it topped up.
10. `sealkit_test_call` with no function to run the sample calls.
11. `sealkit_activity_log`, then `sealkit_traction` (offer `publish: true` if `SEALKIT_TRACTION_URL` is set).

## Rules

- Never ask for, accept, print or write a key in the chat. Keys live only in the project's git-ignored `.env`; the tools read them there.
- Never put real personal data (passport, phone, bank details) in a tool input. Customers seal their own data from a file they edit in their own editor, then delete the file.
- Terminal 3 **testnet** only. Every contract call is billed on attempt: do not loop calls, and do not retry a failed `sealkit_test_call` without fixing the cause first.
- On an error, read its `code` and `hint` and do what the hint says. `AGENT_FORBIDDEN` means fund or grant; `INSUFFICIENT_CREDIT` means top up, not retry.
- Do not edit the scaffolded contract unless asked. If you do, raise the version and pass it to `sealkit_register`.
