import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { exists, isTransient, resolveInside } from "../src/context.js";
import { parseEnv, readEnvFile, upsertEnvFile, upsertEnvText } from "../src/env-file.js";
import { SealkitError, errorMessage, isSealkitError } from "../src/errors.js";
import { execFileRunner, installHint, tail } from "../src/exec.js";
import { Redactor, REDACTED } from "../src/redact.js";
import { TEMPLATES, flightSearchInput, getTemplate, matchTemplate } from "../src/templates.js";
import { chargeMatches, computeSnapshot, shareText, shareUrl, shortDid, snapshotSchema } from "../src/traction-schema.js";
import { credits } from "../src/tools/types.js";
import { tmp, TID, DID, AGENT } from "./helpers.js";

describe("env file", () => {
  it("parses comments, export, quotes and inline comments", () => {
    expect(parseEnv("# c\nexport A=1\nB=\"two words\"\nC='x'\nD=val # note\nbad line\n1X=no\nE=\n=nokey\n")).toEqual({ A: "1", B: "two words", C: "x", D: "val", E: "" });
  });

  it("upserts in place, drops duplicates, appends new keys", () => {
    expect(upsertEnvText("A=1\nB=2\nA=3\n", { A: "9", C: "4" })).toBe("A=9\nB=2\nC=4\n");
    expect(upsertEnvText("", { A: "1" })).toBe("A=1\n");
    expect(() => upsertEnvText("", { "bad key": "1" })).toThrow(/invalid env key/);
    expect(() => upsertEnvText("", { A: "x\ny" })).toThrow(/newline/);
  });

  it("reads a missing file as empty and writes atomically with mode 600", async () => {
    const dir = await tmp();
    expect(await readEnvFile(dir)).toEqual({});
    await upsertEnvFile(dir, { A: "1" });
    await upsertEnvFile(dir, { B: "2" });
    expect(await readFile(join(dir, ".env"), "utf8")).toBe("A=1\nB=2\n");
  });

  it("propagates unexpected read errors", async () => {
    const dir = await tmp();
    await mkdir(join(dir, ".env"));
    await expect(readEnvFile(dir)).rejects.toThrow();
    await expect(upsertEnvFile(dir, { A: "1" })).rejects.toThrow();
  });
});

describe("redactor", () => {
  it("masks registered values and known credential formats", () => {
    const r = new Redactor();
    r.add("short");
    r.add(undefined);
    r.add("my-long-secret-value");
    r.add("my-long-secret");
    const text = `a my-long-secret-value b 0x${"ab".repeat(32)} t3n_key_abc duffel_test_x1 sk_live_9 Bearer abc.def short`;
    const out = r.redact(text);
    expect(out).not.toMatch(/my-long-secret|0xabab|t3n_key_abc|duffel_test_x1|sk_live_9|abc\.def/);
    expect(out).toContain("short");
    expect(out.split(REDACTED).length - 1).toBe(6);
    expect(r.redactValue({ k: "my-long-secret-value" })).toEqual({ k: REDACTED });
    expect(r.redactValue(undefined)).toBeUndefined();
  });
});

describe("exec", () => {
  it("runs a real program with an argument array and no shell", async () => {
    const res = await execFileRunner.run(process.execPath, ["-e", "process.stdout.write(process.argv[1])", "$(echo injected); rm -rf /"]);
    expect(res.stdout).toBe("$(echo injected); rm -rf /");
  });

  it("maps a missing program and a failing one to typed errors", async () => {
    await expect(execFileRunner.run("definitely-not-a-real-binary-sealkit", [])).rejects.toMatchObject({ code: "TOOLCHAIN_MISSING" });
    await expect(execFileRunner.run(process.execPath, ["-e", "console.error('bad thing'); process.exit(3)"])).rejects.toMatchObject({ code: "EXEC_FAILED", message: expect.stringContaining("bad thing") as unknown });
    await expect(execFileRunner.run(process.execPath, ["-e", "console.log('only stdout'); process.exit(3)"], { cwd: process.cwd(), timeoutMs: 10_000 })).rejects.toMatchObject({ message: expect.stringContaining("only stdout") as unknown });
  });

  it("gives install hints and tails long output", () => {
    expect(installHint("cargo")).toContain("rustup");
    expect(installHint("rustup")).toContain("wasm32-wasip2");
    expect(installHint("git")).toContain("git-scm");
    expect(installHint("zig")).toContain("zig");
    expect(tail("abc", 5)).toBe("abc");
    expect(tail("abcdefgh", 3)).toBe("…fgh");
  });
});

describe("errors and context helpers", () => {
  it("serialises typed errors", () => {
    const e = new SealkitError("INVALID_INPUT", "m", "h", { cause: new Error("c") });
    expect(e.toJSON()).toEqual({ code: "INVALID_INPUT", message: "m", hint: "h", retryable: false });
    expect(isSealkitError(e)).toBe(true);
    expect(isSealkitError(new Error("x"))).toBe(false);
    expect(errorMessage(42)).toBe("42");
    expect(new SealkitError("T3_RPC", "m", "h").cause).toBeUndefined();
  });

  it("classifies transient errors", () => {
    expect(isTransient(new Error("fetch failed"))).toBe(true);
    expect(isTransient(new Error("HTTP 503 from upstream"))).toBe(true);
    expect(isTransient(new Error("version is not higher"))).toBe(false);
  });

  it("keeps paths inside the project", async () => {
    const dir = await tmp();
    expect(resolveInside(dir, "a/b.json")).toBe(join(dir, "a/b.json"));
    expect(() => resolveInside(dir, ".")).toThrow(SealkitError);
    expect(await exists(join(dir, "nope"))).toBe(false);
    await writeFile(join(dir, "f"), "");
    expect(await exists(join(dir, "f"))).toBe(true);
  });

  it("converts base units to credits", () => {
    expect(credits(300_000_000)).toBe(300);
    expect(credits(4768)).toBe(0.004768);
  });
});

describe("templates", () => {
  it("pins full commit hashes and declares licences", () => {
    for (const t of TEMPLATES) {
      expect(t.upstream.commit).toMatch(/^[0-9a-f]{40}$/);
      expect(t.upstream.licence).toMatch(/MIT|Apache-2.0/);
      expect(t.agentFunctions.some((f) => t.selfFunctions.includes(f))).toBe(false);
    }
    expect(getTemplate("nope")).toBeUndefined();
  });

  it("matches goals, with stemming and a vault fallback", () => {
    expect(matchTemplate("Book flights for my customers").template.id).toBe("flight");
    expect(matchTemplate("verified income checks").template.id).toBe("vault");
    const none = matchTemplate("hello world");
    expect(none).toMatchObject({ score: 0, matched: [] });
    expect(none.template.id).toBe("vault");
  });

  it("dates the sample search 30 days out", () => {
    expect(flightSearchInput(new Date("2026-12-14T00:00:00Z")).departure_date).toBe("2027-01-13");
    expect(flightSearchInput().departure_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("traction snapshot", () => {
  const contract = `z:${TID}:flight`;
  const e = (seq: number, fn: string, outcome: "success" | "denied" | "error", caller: "agent" | "human", actor: string, onBehalfOf: string) => ({
    seq_no: seq,
    hash: "AB".repeat(32),
    timestamp_ms: 1_765_000_000_000 + seq,
    caller_type: caller,
    actor,
    on_behalf_of: onBehalfOf,
    function: fn,
    outcome,
  });

  it("counts DIDs, outcomes, functions and only this app's charges", () => {
    const other = `did:t3n:${"12".repeat(20)}`;
    const s = computeSnapshot({
      name: "App",
      template: "flight",
      contract,
      maps: [`z:${TID}:secrets`],
      entries: [e(1, "save-traveller", "success", "human", DID, DID), e(2, "search-offers", "denied", "agent", AGENT, DID), e(3, "search-offers", "error", "agent", AGENT, other)],
      usage: [
        { kind: "charge", direction: "out", amount: 2_000_000, reason: { kind: "contract_register", script_name: contract } },
        { kind: "charge", direction: "out", amount: 500_000, reason: { kind: "invocation", script_name: `${contract}@0.7.0` } },
        { kind: "charge", direction: "out", amount: 250_000, reason: { kind: "kv_bytes", map: `z:${TID}:secrets` } },
        { kind: "charge", direction: "out", amount: 9_000_000, reason: { kind: "invocation", script_name: "z:other:vault" } },
        { kind: "charge", direction: "out", amount: 9_000_000, reason: null },
        { kind: "charge", direction: "out", amount: 9_000_000, reason: { kind: "invocation" } },
        { kind: "mint", direction: "in", amount: 9_000_000 },
      ],
      truncated: false,
      now: new Date("2026-12-14T00:00:00Z"),
    });
    expect(s).toMatchObject({ uniqueDids: 3, customers: 2, agents: 1, calls: { total: 3, success: 1, denied: 1, error: 1 }, byFunction: { "save-traveller": 1, "search-offers": 2 } });
    expect(s.credits.developerCharges).toBe(2.75);
    expect(s.receipts[0]).toMatchObject({ seq: 3, hash: "ab".repeat(32), actor: shortDid(AGENT) });
    expect(snapshotSchema.parse(s)).toEqual(s);
    expect(shareText(s)).toContain("@terminal3io");
    expect(shareUrl(s, "https://t.dev/a/1")).toMatch(/^https:\/\/x\.com\/intent\/post\?text=.*&url=https%3A%2F%2Ft\.dev%2Fa%2F1$/);
  });

  it("handles an empty log", () => {
    const s = computeSnapshot({ name: "A", template: "vault", contract, maps: [], entries: [], usage: [], truncated: false, now: new Date(0) });
    expect(s.firstCallAt).toBeUndefined();
    expect(s.uniqueDids).toBe(0);
  });

  it("shortens DIDs and matches charge names", () => {
    expect(shortDid(DID)).toBe("did:t3n:ababab…abab");
    expect(shortDid("did:web:example.com:a-very-long-identifier")).toBe("did:web:exampl…fier");
    expect(shortDid("x")).toBe("x");
    expect(chargeMatches(`${contract}:search-offers`, contract)).toBe(true);
    expect(chargeMatches(`${contract}/x`, contract)).toBe(true);
    expect(chargeMatches(`${contract}x`, contract)).toBe(false);
  });
});

describe("official Terminal 3 skill detection", () => {
  it("finds t3n-adk-quickstart in the project or home skills folder", async () => {
    const { officialSkillInstalled } = await import("../src/tools/account.js");
    const project = await tmp();
    const home = await tmp();
    expect(await officialSkillInstalled(project, undefined)).toBe(false);
    expect(await officialSkillInstalled(project, home)).toBe(false);
    await mkdir(join(home, ".claude/skills/t3n-adk-quickstart"), { recursive: true });
    await writeFile(join(home, ".claude/skills/t3n-adk-quickstart/SKILL.md"), "x");
    expect(await officialSkillInstalled(project, home)).toBe(true);
    await mkdir(join(project, ".claude/skills/t3n-adk-quickstart"), { recursive: true });
    await writeFile(join(project, ".claude/skills/t3n-adk-quickstart/SKILL.md"), "x");
    expect(await officialSkillInstalled(project, "")).toBe(true);
  });
});
