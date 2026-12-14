#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { execFileRunner } from "./exec.js";
import { createServer } from "./server.js";
import { sdkGateway } from "./t3/sdk-gateway.js";

const { server } = createServer({
  gateway: sdkGateway,
  runner: execFileRunner,
  fetch: (url, init) => fetch(url, init),
  now: () => new Date(),
  env: process.env,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
});

await server.connect(new StdioServerTransport());
console.error("sealkit MCP server ready (stdio, Terminal 3 testnet)");
