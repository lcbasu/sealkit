import { readFile, rename, writeFile, chmod } from "node:fs/promises";
import { join } from "node:path";

/**
 * Minimal .env reader/writer. Sealkit keeps every credential in the project's
 * git-ignored .env (or the process environment), never in tool arguments, so
 * the model never sees a key. Writes are atomic (temp file + rename) and the
 * file is chmod 600.
 */
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const body = line.startsWith("export ") ? line.slice(7).trim() : line;
    const eq = body.indexOf("=");
    if (eq <= 0) continue;
    const key = body.slice(0, eq).trim();
    if (!KEY_RE.test(key)) continue;
    let value = body.slice(eq + 1).trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.length >= 2 && value.endsWith(quote)) {
      value = value.slice(1, -1);
    } else {
      const hash = value.indexOf(" #");
      if (hash >= 0) value = value.slice(0, hash).trim();
    }
    out[key] = value;
  }
  return out;
}

export function envPath(projectDir: string): string {
  return join(projectDir, ".env");
}

export async function readEnvFile(projectDir: string): Promise<Record<string, string>> {
  try {
    return parseEnv(await readFile(envPath(projectDir), "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }
}

/**
 * Set keys in .env: replace the first line for each key, drop duplicates (the
 * last line would otherwise win on the next load), append keys not present.
 */
export function upsertEnvText(text: string, updates: Record<string, string>): string {
  for (const [k, v] of Object.entries(updates)) {
    if (!KEY_RE.test(k)) throw new Error(`invalid env key: ${k}`);
    if (/[\r\n]/.test(v)) throw new Error(`env value for ${k} contains a newline`);
  }
  const written = new Set<string>();
  const lines = text === "" ? [] : text.replace(/\n$/, "").split("\n");
  const out: string[] = [];
  for (const line of lines) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    const key = m?.[1];
    if (key !== undefined && key in updates) {
      if (written.has(key)) continue;
      written.add(key);
      out.push(`${key}=${updates[key] ?? ""}`);
    } else {
      out.push(line);
    }
  }
  for (const [k, v] of Object.entries(updates)) if (!written.has(k)) out.push(`${k}=${v}`);
  return out.join("\n") + "\n";
}

export async function upsertEnvFile(projectDir: string, updates: Record<string, string>): Promise<void> {
  const path = envPath(projectDir);
  let text = "";
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const tmp = `${path}.${String(process.pid)}.tmp`;
  await writeFile(tmp, upsertEnvText(text, updates), { mode: 0o600 });
  await rename(tmp, path);
  await chmod(path, 0o600);
}
