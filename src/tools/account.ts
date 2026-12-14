import { projectDirSchema, T3N_KEY_HINT, type ToolContext } from "../context.js";
import { join } from "node:path";
import { exists } from "../context.js";
import { credits, defineTool } from "./types.js";

/** Terminal 3's own skill file for coding assistants. Sealkit points to it rather than copying it. */
export const OFFICIAL_SKILL = {
  name: "t3n-adk-quickstart",
  by: "Terminal 3",
  url: "https://docs.terminal3.io/developers/adk/support/ai-coding-assistants",
  installClaudeCode: ".claude/skills/t3n-adk-quickstart/SKILL.md (project) or ~/.claude/skills/t3n-adk-quickstart/SKILL.md",
};

export async function officialSkillInstalled(projectDir: string, home: string | undefined): Promise<boolean> {
  const rel = join(".claude", "skills", "t3n-adk-quickstart", "SKILL.md");
  if (await exists(join(projectDir, rel))) return true;
  return home !== undefined && home !== "" && (await exists(join(home, rel)));
}

export async function toolchainStatus(ctx: ToolContext): Promise<{ git: boolean; cargo: boolean; wasm32Wasip2: boolean; fix: string[] }> {
  const ok = async (cmd: string, args: string[]): Promise<string | null> => {
    try {
      return (await ctx.deps.runner.run(cmd, args, { timeoutMs: 30_000 })).stdout;
    } catch {
      return null;
    }
  };
  const git = (await ok("git", ["--version"])) !== null;
  const cargo = (await ok("cargo", ["--version"])) !== null;
  const targets = await ok("rustup", ["target", "list", "--installed"]);
  const wasm32Wasip2 = targets?.split(/\s+/).includes("wasm32-wasip2") ?? false;
  const fix: string[] = [];
  if (!git) fix.push("Install git: https://git-scm.com/downloads");
  if (!cargo) fix.push("Install Rust: https://rustup.rs");
  if (!wasm32Wasip2) fix.push("rustup target add wasm32-wasip2");
  return { git, cargo, wasm32Wasip2, fix };
}

export const checkAccountTool = defineTool({
  name: "sealkit_check_account",
  title: "Check Terminal 3 account, credits and toolchain",
  description:
    "Reports whether the developer's Terminal 3 key is configured (never its value), signs in to testnet to read their DID, credit balance and organisations, and checks git, cargo and the wasm32-wasip2 target. Run this before any step that spends credits.",
  input: { projectDir: projectDirSchema },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  async handler({ projectDir }, ctx) {
    const env = await ctx.projectEnv(projectDir);
    const toolchain = await toolchainStatus(ctx);
    const officialSkill = { ...OFFICIAL_SKILL, installed: await officialSkillInstalled(projectDir, ctx.deps.env.HOME) };
    const configured = {
      T3N_API_KEY: Boolean(env.T3N_API_KEY),
      ORG_DID: Boolean(env.ORG_DID),
      AGENT_DID: Boolean(env.AGENT_DID),
      AGENT_API_KEY: Boolean(env.AGENT_API_KEY),
      DUFFEL_API_KEY: Boolean(env.DUFFEL_API_KEY),
    };
    if (!configured.T3N_API_KEY) {
      return { network: "testnet", configured, toolchain, officialSkill, account: null, next: T3N_KEY_HINT };
    }
    ctx.environment(env);
    const { session } = await ctx.session(projectDir);
    const balance = await ctx.retryRead(() => session.getBalance());
    const orgs = await ctx.retryRead(() => session.myOrgs());
    return {
      network: "testnet",
      configured,
      toolchain,
      officialSkill,
      account: {
        did: session.tenantDid,
        credits: credits(balance.available),
        reservedCredits: credits(balance.reserved),
        creditExhausted: balance.creditExhausted,
        organisations: orgs,
      },
      next: toolchain.fix.length > 0 ? `Fix the toolchain first: ${toolchain.fix.join("; ")}` : "Ready. Next: sealkit_scaffold.",
    };
  },
});
