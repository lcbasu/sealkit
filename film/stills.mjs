// Stills for checking: node stills.mjs 3.2 10 25 ...  -> stills/t<sec>.png (1920x1080)
import { chromium } from "playwright";
import path from "node:path";
const dir = path.dirname(new URL(import.meta.url).pathname);
const b = await chromium.launch({ channel: "chrome", headless: true });
const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
p.on("pageerror", (e) => console.log("PAGE ERROR", e.message));
await p.goto("file://" + path.join(dir, "film.html")); await p.evaluate(() => window.READY);
console.log("total", await p.evaluate(() => window.TIMELINE.total), JSON.stringify(await p.evaluate(() => Object.fromEntries(Object.entries(window.TIMELINE.T).map(([k, v]) => [k, +v.start.toFixed(1)])))));
for (const t of process.argv.slice(2)) { await p.evaluate((t) => window.seek(+t), t); await p.waitForTimeout(80); await p.screenshot({ path: path.join(dir, "stills", `t${t}.png`) }); }
await b.close();
