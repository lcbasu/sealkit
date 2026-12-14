import { mkdir, readdir, readFile, writeFile, appendFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { exists, MANIFEST, projectDirSchema, readManifest, writeManifest, type Manifest } from "../context.js";
import { SealkitError } from "../errors.js";
import { getTemplate, type Template } from "../templates.js";
import { defineTool } from "./types.js";

const ENV_EXAMPLE_HEADER = "# Sealkit: fill these in your own editor. Never paste a key into a chat.";

export function envExampleFor(template: Template): string {
  const lines = [
    ENV_EXAMPLE_HEADER,
    "# From https://www.terminal3.io/claim-page (shown once).",
    "T3N_API_KEY=",
    "# Written by sealkit_setup_agent.",
    "ORG_DID=",
    "AGENT_DID=",
    "AGENT_API_KEY=",
    ...template.secrets.flatMap((s) => [`# ${s.hint}`, `${s.env}=`]),
    "# Optional: where sealkit_traction publishes (your deployed traction Worker).",
    "SEALKIT_TRACTION_URL=",
  ];
  return lines.join("\n") + "\n";
}

export function noticeFor(template: Template): string {
  return [
    "This project was scaffolded by Sealkit (https://github.com/lcbasu/sealkit, Apache-2.0).",
    "",
    `Contract source: ${template.upstream.repo}`,
    `Commit: ${template.upstream.commit}`,
    `Upstream licence: ${template.upstream.licence}. ${template.upstream.licenceNote}`,
    "The upstream code is Terminal 3's sample, used under its own licence; Sealkit adds only this notice,",
    ".sealkit.json and .env.example. Keep the upstream licence files and this notice when you redistribute.",
    "",
  ].join("\n");
}

async function ensureGitignore(projectDir: string): Promise<void> {
  const path = join(projectDir, ".gitignore");
  const current = (await exists(path)) ? await readFile(path, "utf8") : "";
  const needed = [".env", ".env.*", "!.env.example"].filter((l) => !current.split(/\r?\n/).includes(l));
  if (needed.length === 0) return;
  const prefix = current === "" || current.endsWith("\n") ? "" : "\n";
  await appendFile(path, `${prefix}# Sealkit: keys stay out of git\n${needed.join("\n")}\n`);
}

export const scaffoldTool = defineTool({
  name: "sealkit_scaffold",
  title: "Scaffold a contract from a Terminal 3 sample",
  description:
    "Fetches the chosen Terminal 3 sample (flight or vault) at its pinned commit into projectDir with git, verifies the commit hash, keeps the upstream licence, and adds .sealkit.json, .env.example and an attribution notice. Safe to re-run: an existing scaffold of the same template is left as is.",
  input: {
    template: z.enum(["flight", "vault"]).describe("Template id from sealkit_plan."),
    projectDir: projectDirSchema,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler({ template: id, projectDir }, ctx) {
    const template = getTemplate(id) as Template;
    if (await exists(join(projectDir, MANIFEST))) {
      const { manifest } = await readManifest(projectDir);
      if (manifest.template !== id) {
        throw new SealkitError("SCAFFOLD_CONFLICT", `${projectDir} already holds the ${manifest.template} template.`, "Pick a new, empty projectDir for a different template.");
      }
      return { status: "already-scaffolded", projectDir, template: id, commit: manifest.upstream.commit, next: "sealkit_build" };
    }
    if ((await exists(projectDir)) && (await readdir(projectDir)).length > 0) {
      throw new SealkitError("SCAFFOLD_CONFLICT", `${projectDir} exists and is not empty.`, "Pass a new or empty folder as projectDir.");
    }
    await mkdir(projectDir, { recursive: true });
    const git = (args: string[]) => ctx.deps.runner.run("git", args, { cwd: projectDir, timeoutMs: 5 * 60_000 });
    await git(["init", "--quiet"]);
    await git(["remote", "add", "upstream", template.upstream.repo]);
    await git(["fetch", "--quiet", "--depth", "1", "upstream", template.upstream.commit]);
    await git(["checkout", "--quiet", "--detach", "FETCH_HEAD"]);
    const head = (await git(["rev-parse", "HEAD"])).stdout.trim();
    if (head !== template.upstream.commit) {
      throw new SealkitError("EXEC_FAILED", `Fetched commit ${head} does not match the pinned ${template.upstream.commit}.`, "Do not use this folder. Report it at https://github.com/lcbasu/sealkit/issues.");
    }
    await git(["switch", "--quiet", "-c", "main"]);

    const envExample = (await exists(join(projectDir, ".env.example"))) ? ".env.example.sealkit" : ".env.example";
    await writeFile(join(projectDir, envExample), envExampleFor(template));
    await writeFile(join(projectDir, "NOTICE.sealkit"), noticeFor(template));
    await ensureGitignore(projectDir);
    const manifest: Manifest = {
      sealkit: 1,
      template: template.id,
      upstream: { repo: template.upstream.repo, commit: template.upstream.commit, licence: template.upstream.licence },
      tail: template.tail,
      version: template.version,
      scaffoldedAt: ctx.deps.now().toISOString(),
    };
    await writeManifest(projectDir, manifest);
    return {
      status: "scaffolded",
      projectDir,
      template: template.id,
      upstream: template.upstream,
      envTemplate: envExample,
      developerMustDo: `Copy ${envExample} to .env and fill in ${["T3N_API_KEY", ...template.secrets.map((s) => s.env)].join(", ")} in your own editor.`,
      next: "sealkit_build",
    };
  },
});
