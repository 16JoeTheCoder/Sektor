import { mkdirSync, rmSync } from "node:fs";
import { chromium } from "playwright";
import { withWorker } from "./harness.mjs";
const out = "/tmp/pages"; rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
const only = process.argv[2] ? process.argv[2].split(",") : null;
const PAGES = [["home", "/", 9], ["how", "/how-it-works", 6], ["plugins", "/plugins", 4], ["plugin", "/plugins/stock-manager", 3], ["docs", "/docs", 4], ["pricing", "/pricing", 3]].filter(([n]) => !only || only.includes(n));
await withWorker(async ({ base }) => {
  for (const [tag, vp] of [["d", { width: 1440, height: 900 }], ["m", { width: 390, height: 844 }]]) {
    const browser = await chromium.launch({ executablePath: process.env.SEKTOR_CHROMIUM_PATH, args: ["--no-zygote", "--single-process"] });
    const page = await browser.newPage({ viewport: vp });
    const errors = [];
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 140)); });
    page.on("pageerror", (e) => errors.push(e.message));
    for (const [name, path, shots] of PAGES) {
      await page.goto(base + path); await page.waitForLoadState("load"); await page.waitForTimeout(400);
      const h = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      for (let i = 0; i < shots; i++) {
        await page.evaluate((y) => scrollTo(0, y), Math.round((h * i) / (shots - 1)));
        await page.waitForTimeout(250);
        await page.screenshot({ path: `${out}/${tag}-${name}-${i}.png` });
      }
      console.log(tag, name, "height", h, "overflow", over);
    }
    console.log(tag, "errors", errors.length ? errors.join(" | ") : "none");
    await browser.close();
  }
});
