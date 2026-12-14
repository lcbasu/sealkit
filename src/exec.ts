import { execFile } from "node:child_process";
import { SealkitError } from "./errors.js";

export interface RunResult {
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  cwd?: string;
  timeoutMs?: number;
}

/**
 * The only way Sealkit runs a program: execFile with an argument array, never
 * a shell, so no value (a path, a tail, a host) can be interpreted as shell
 * syntax. Injected as a seam so tests never spawn processes.
 */
export interface Runner {
  run(cmd: string, args: readonly string[], opts?: RunOptions): Promise<RunResult>;
}

const MAX_BUFFER = 16 * 1024 * 1024;

/** Keep the tail of long tool output: errors are at the end of cargo/git logs. */
export function tail(text: string, max = 4000): string {
  return text.length <= max ? text : `…${text.slice(-max)}`;
}

export const execFileRunner: Runner = {
  run(cmd, args, opts = {}) {
    return new Promise((resolve, reject) => {
      execFile(
        cmd,
        [...args],
        { cwd: opts.cwd, timeout: opts.timeoutMs ?? 10 * 60_000, maxBuffer: MAX_BUFFER, encoding: "utf8", shell: false },
        (err, stdout, stderr) => {
          if (err === null) {
            resolve({ stdout, stderr });
            return;
          }
          const code = (err as NodeJS.ErrnoException).code;
          if (code === "ENOENT") {
            reject(new SealkitError("TOOLCHAIN_MISSING", `${cmd} is not installed or not on PATH.`, installHint(cmd), { cause: err }));
            return;
          }
          reject(
            new SealkitError("EXEC_FAILED", `${cmd} ${args.join(" ")} failed: ${tail(stderr || stdout || err.message)}`, "Read the output above; fix the cause and run the step again.", {
              cause: err,
            }),
          );
        },
      );
    });
  },
};

export function installHint(cmd: string): string {
  switch (cmd) {
    case "cargo":
    case "rustup":
      return "Install Rust from https://rustup.rs, then run: rustup target add wasm32-wasip2";
    case "git":
      return "Install git from https://git-scm.com/downloads.";
    default:
      return `Install ${cmd} and make sure it is on PATH.`;
  }
}
