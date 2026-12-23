import { mkdirSync } from "node:fs";
import { chromium } from "playwright";
import { withWorker } from "./harness.mjs";
const out = "/tmp/landing"; mkdirSync(out, { recursive: true });
await withWorker(async ({ base }) => {
  await fetch(base + "/api/auth/setup", { method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ name: "Owner", email: "owner@example.test", password: "correct horse battery" }) });
  for (const [tag, vp] of [["d", { width: 1440, height: 900 }], ["m", { width: 390, height: 844 }]]) {
    const browser = await chromium.launch({ executablePath: process.env.SEKTOR_CHROMIUM_PATH, args: ["--no-zygote", "--single-process"] });
    const page = await browser.newPage({ viewport: vp });
    const errors = [];
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(base + "/"); await page.waitForLoadState("load"); await page.waitForTimeout(900);
    const h = await page.evaluate(() => document.documentElement.scrollHeight);
    console.log(tag, "hero", JSON.stringify(await page.evaluate(() => { const hero = document.querySelector(".sb-monolith").getBoundingClientRect(); const t = document.querySelector(".sb-monolith-trigger").getBoundingClientRect(); return { heroH: Math.round(hero.height), heroTop: Math.round(hero.top), triggerBottom: Math.round(t.bottom), vh: innerHeight, kids: [...document.querySelector(".sb-monolith").children].map((c) => c.className.slice(0, 22) + ":" + Math.round(c.getBoundingClientRect().top) + "-" + Math.round(c.getBoundingClientRect().bottom)) }; })));
    const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    const scripts = await page.evaluate(() => [...document.scripts].map((s) => s.src || "inline").join(","));
    for (const [i, frac] of [0, 0.15, 0.3, 0.45, 0.6, 0.78, 0.95].entries()) {
      await page.evaluate((y) => window.scrollTo(0, y), Math.round((h - vp.height) * frac));
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${out}/${tag}-${i}.png` });
    }
    console.log(tag, "height", h, "overflowX", over, "scripts", scripts, "errors", errors.join(" | ") || "none");
    await browser.close();
  }
});
