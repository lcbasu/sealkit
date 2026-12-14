import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { projectDirSchema, readManifest, type ToolContext } from "../context.js";
import { SealkitError, isSealkitError } from "../errors.js";
import { tail } from "../exec.js";
import type { Template } from "../templates.js";
import { defineTool } from "./types.js";

export async function readWasm(projectDir: string, template: Template): Promise<{ bytes: Uint8Array; sha256: string; path: string }> {
  const path = join(projectDir, template.wasmPath);
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch {
    throw new SealkitError("WASM_MISSING", `No compiled contract at ${template.wasmPath}.`, "Run sealkit_build first.");
  }
  return { bytes: new Uint8Array(bytes), sha256: createHash("sha256").update(bytes).digest("hex"), path };
}

async function requireWasmTarget(ctx: ToolContext): Promise<void> {
  const { stdout } = await ctx.deps.runner.run("rustup", ["target", "list", "--installed"], { timeoutMs: 30_000 });
  if (!stdout.split(/\s+/).includes("wasm32-wasip2")) {
    throw new SealkitError("TOOLCHAIN_MISSING", "The wasm32-wasip2 Rust target is not installed.", "Run: rustup target add wasm32-wasip2");
  }
}

export const buildTool = defineTool({
  name: "sealkit_build",
  title: "Build the contract to WASM",
  description: "Compiles the scaffolded contract with cargo for wasm32-wasip2 (release profile) and returns the component's size and SHA-256. Incremental and safe to re-run.",
  input: { projectDir: projectDirSchema },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async handler({ projectDir }, ctx) {
    const { template } = await readManifest(projectDir);
    await requireWasmTarget(ctx);
    try {
      await ctx.deps.runner.run("cargo", ["build", "--release", "--locked", "--target", "wasm32-wasip2"], { cwd: projectDir, timeoutMs: 15 * 60_000 });
    } catch (err) {
      if (isSealkitError(err) && err.code === "EXEC_FAILED") {
        throw new SealkitError("BUILD_FAILED", `cargo build failed: ${tail(err.message, 3000)}`, "Fix the Rust error shown, then run sealkit_build again.", { cause: err });
      }
      throw err;
    }
    const wasm = await readWasm(projectDir, template);
    return { status: "built", wasm: template.wasmPath, bytes: wasm.bytes.byteLength, sha256: wasm.sha256, next: "sealkit_setup_agent (once), then sealkit_register" };
  },
});
