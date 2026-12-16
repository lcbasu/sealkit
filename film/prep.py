"""Turns the real Sealkit run into data the film reads: assets/data.js.
Input: capture/run.jsonl, written by `node capture/run-sealkit.mjs run ~/agents/blind-booker` on 16 Dec 2026:
the published sealkit-mcp@0.1.1 (npx) driven over MCP stdio against Terminal 3 testnet, Duffel test mode.
Every number on screen comes from this file or from capture/web/ (screenshots of the live traction page).
    python3 prep.py
"""
import json

rows = [json.loads(l) for l in open("capture/run.jsonl")]
calls = []
for r in rows:
    calls.append({"tool": r["tool"], "t": r["t"] / 1000, "ms": r.get("ms"), "args": r.get("args"), "body": r.get("body"), "tools": r.get("tools")})
open("assets/data.js", "w").write("window.DATA=" + json.dumps({"calls": calls}) + ";\n")
print("calls", len(calls))
