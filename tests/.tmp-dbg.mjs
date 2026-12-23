import { chromium } from "playwright";
import { withWorker } from "./harness.mjs";
await withWorker(async ({ base }) => {
  const browser = await chromium.launch({ executablePath: process.env.SEKTOR_CHROMIUM_PATH, args: ["--no-zygote", "--single-process"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(base + "/"); await page.waitForLoadState("load");
  const top = await page.evaluate(() => document.querySelector(".sb-rail").getBoundingClientRect().top + scrollY);
  await page.evaluate((y) => scrollTo(0, y + 600), top); await page.waitForTimeout(300);
  await page.screenshot({ path: "/tmp/rail.png" });
  console.log(await page.evaluate(() => { const e = document.elementFromPoint(300, 280); const h = document.querySelector(".sb-rail-head .sb-h2"); const cs = getComputedStyle(h); return [e?.className, e?.tagName, cs.color, cs.visibility, cs.fontSize, h.textContent, getComputedStyle(h.parentElement).display]; }));
  console.log(JSON.stringify(await page.evaluate(() => [...document.querySelectorAll(".sb-rail-pin, .sb-rail-head, .sb-rail-head .sb-h2, .sb-rail-track")].map((e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return [e.className, Math.round(r.top), Math.round(r.height), s.opacity, s.transform.slice(0, 40), s.clipPath]; }))));
  await browser.close();
});
