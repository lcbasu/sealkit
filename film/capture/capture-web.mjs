// Screenshots of the REAL live traction page (the app published by capture/run-sealkit.mjs) at 2x for the 4K master.
//   node capture/capture-web.mjs <pageUrl>
import { chromium } from "playwright";
import path from "node:path";
const here = path.dirname(new URL(import.meta.url).pathname);
const url = process.argv[2];
const b = await chromium.launch({ channel: "chrome", headless: true });
const p = await b.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
await p.goto(url, { waitUntil: "networkidle" });
await p.screenshot({ path: path.join(here, "web", "traction-top.png") });
await p.screenshot({ path: path.join(here, "web", "traction-full.png"), fullPage: true });
const h = await p.evaluate(() => document.documentElement.scrollHeight);
console.log("page height", h);
await b.close();
