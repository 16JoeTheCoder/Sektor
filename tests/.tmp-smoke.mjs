import { mkdirSync } from "node:fs";
import { chromium } from "playwright";
import { withWorker } from "./harness.mjs";
const out = "/tmp/smoke"; mkdirSync(out, { recursive: true });
await withWorker(async ({ base }) => {
  const api = async (method, path, body, cookie = "") => {
    const r = await fetch(base + path, { method, headers: { Origin: base, "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { r, j: await r.json().catch(() => null) };
  };
  await api("POST", "/api/auth/setup", { name: "Owner", email: "owner@example.test", password: "correct horse battery" });
  const login = await api("POST", "/api/auth/login", { email: "owner@example.test", password: "correct horse battery" });
  const cookie = login.r.headers.get("set-cookie").split(";")[0];
  for (const s of ["stock-manager", "redirects-manager", "webhooks-automation"]) await api("POST", `/api/sectors/install/${s}`, { pinned: true }, cookie);
  await api("POST", "/api/sectors/stock-manager/items", { sku: "KALA-01", name: "Kala Beans", qty: 2, lowStockThreshold: 5 }, cookie);
  await api("PUT", "/api/settings/i18n", { enabled: true, defaultLocale: "en", locales: [{ code: "en", label: "English", nativeLabel: "English" }, { code: "id", label: "Indonesian", nativeLabel: "Bahasa Indonesia" }] }, cookie);
  const browser = await chromium.launch({ executablePath: process.env.SEKTOR_CHROMIUM_PATH, args: ["--no-zygote", "--single-process"] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const [name, value] = cookie.split("=");
  await ctx.addCookies([{ name, value, url: base }]);
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(`${m.text()} @ ${page.url()}`); });
  page.on("pageerror", (e) => errors.push(`uncaught ${e.message} @ ${page.url()}`));
  for (const [tag, path] of [["dash", "/admin"], ["studio", "/admin/pages/home"], ["operator", "/admin/operator"], ["stock", "/admin/sector/stock-manager"], ["webhooks", "/admin/sector/webhooks-automation"], ["appearance", "/admin/settings/appearance"], ["ai", "/admin/settings/ai"], ["blog", "/admin/blog"]]) {
    await page.goto(base + path); await page.waitForLoadState("networkidle").catch(() => {}); await page.waitForTimeout(1200);
    await page.screenshot({ path: `${out}/${tag}.png` });
  }
  console.log(errors.length ? errors.join("\n") : "no console errors");
  await browser.close();
}, { vars: { SEKTOR_MOCK_LLM: "1", SEKTOR_MOCK_GITHUB: "1" } });
