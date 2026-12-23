// Gate 5: local Playwright visual audit against the built Worker, at 1440x900 and 390x844.
// Landing at 5 scroll depths, admin screens, 4 themes + a custom theme, Operator follow-along (a/b/c),
// Shift+Tab modes, worktree, click-to-target, inspect, permission card and rewind.
// Fails on any console error, horizontal overflow, broken image or element stuck at opacity 0.
import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { root, withWorker } from "./harness.mjs";

const out = join(root, ".tmp-v22-audit");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const THEMES = ["obsidian-ember", "nordic-vellum", "forest-terminal", "warm-sand"];
const defects = [];
let shots = 0;

await withWorker(async ({ base }) => {
  const api = async (method, path, body, cookie = "") => {
    const r = await fetch(base + path, { method, headers: { Origin: base, "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, j: await r.json().catch(() => null), r };
  };
  await api("POST", "/api/auth/setup", { name: "Owner", email: "owner@example.test", password: "correct horse battery" });
  const login = await api("POST", "/api/auth/login", { email: "owner@example.test", password: "correct horse battery" });
  const cookie = login.r.headers.get("set-cookie").split(";")[0];
  for (const s of ["stock-manager", "redirects-manager", "webhooks-automation"]) await api("POST", `/api/sectors/install/${s}`, { pinned: true }, cookie);
  await api("POST", "/api/sectors/stock-manager/items", { sku: "KALA-01", name: "Kala Beans", qty: 2, lowStockThreshold: 5 }, cookie);
  await api("PUT", "/api/settings/i18n", { enabled: true, defaultLocale: "en", locales: [{ code: "en", label: "English", nativeLabel: "English" }, { code: "id", label: "Indonesian", nativeLabel: "Bahasa Indonesia" }] }, cookie);
  await api("POST", "/api/sectors/redirects-manager/rules", { from: "/old-pricing", to: "/pricing", status: 301 }, cookie);
  const qty = async () => { const res = await api("GET", "/api/sectors/stock-manager/items", null, cookie); return res.j.data.items.find((i) => i.sku === "KALA-01").qty; };

  const audit = async (page, name, { full = false } = {}) => {
    await page.waitForTimeout(350);
    const f = await page.evaluate(() => {
      const vw = document.documentElement.clientWidth, vh = innerHeight;
      const over = document.documentElement.scrollWidth - vw;
      const broken = [...document.images].filter((i) => i.complete && i.naturalWidth === 0 && i.getAttribute("src")).map((i) => i.getAttribute("src").slice(0, 60));
      const stuck = [...document.querySelectorAll("body *")].filter((el) => {
        const r = el.getBoundingClientRect();
        if (r.width < 40 || r.height < 24 || r.top < vh * 0.15 || r.bottom > vh * 0.85 || el.closest("[aria-hidden='true'],[hidden],dialog:not([open]),template")) return false;
        if (!(el.textContent || "").trim() && el.tagName !== "IMG") return false;
        let node = el, o = 1;
        while (node && node !== document.body) { o *= Number(getComputedStyle(node).opacity); node = node.parentElement; }
        return o < 0.05 && getComputedStyle(el).visibility !== "hidden";
      }).map((el) => `${el.tagName}.${String(el.className).slice(0, 40)}`);
      return { over, broken, stuck: stuck.slice(0, 3) };
    });
    if (f.over > 0) defects.push(`${name}: horizontal overflow ${f.over}px`);
    if (f.broken.length) defects.push(`${name}: broken images ${f.broken.join(", ")}`);
    if (f.stuck.length) defects.push(`${name}: stuck at opacity 0 ${f.stuck.join(", ")}`);
    await page.screenshot({ path: join(out, `${name}.png`), fullPage: full });
    shots += 1;
  };

  for (const [tag, viewport] of [["d", { width: 1440, height: 900 }], ["m", { width: 390, height: 844 }]]) {
    // One browser per viewport: single-process Chromium breaks when a second page opens after the first closes.
    const browser = await chromium.launch({ executablePath: process.env.SEKTOR_CHROMIUM_PATH || undefined, args: process.env.SEKTOR_CHROMIUM_PATH ? ["--no-zygote", "--single-process"] : [] });
    const ctx = await browser.newContext({ viewport, reducedMotion: "no-preference" });
    const page = await ctx.newPage();
    page.on("console", (m) => { if (m.type() === "error") defects.push(`[${tag}] console: ${m.text().slice(0, 160)} @ ${page.url()}`); });
    page.on("pageerror", (e) => defects.push(`[${tag}] uncaught: ${e.message} @ ${page.url()}`));
    page.on("response", (r) => { if (r.status() >= 500) defects.push(`[${tag}] ${r.status()} ${r.url()}`); });
    const go = async (path) => { await page.goto(base + path); await page.waitForLoadState("networkidle").catch(() => {}); };
    const id = (t) => page.getByTestId(t);
    try {
      // Landing: 5 scroll depths, then the Indonesian locale.
      await go("/");
      const height = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
      for (const [i, depth] of [0, 0.25, 0.5, 0.75, 1].entries()) {
        await page.evaluate((y) => scrollTo(0, y), Math.round(height * depth));
        await page.waitForTimeout(500);
        await audit(page, `${tag}-landing-${i}`);
      }
      assert.equal(await page.locator("script[src], script[type='module']").count(), 0, "landing ships no JS bundle");
      await go("/?lang=id");
      assert.equal(await page.getAttribute("html", "lang"), "id", "?lang=id sets <html lang>");
      assert.match(await page.locator("h1").first().innerText(), /SATU WORKER CMS/i, "Indonesian hero copy");
      await audit(page, `${tag}-landing-id`);

      // Admin
      const [name, value] = cookie.split("=");
      await ctx.addCookies([{ name, value, url: base }]);
      for (const [n, p, t] of [["dashboard", "/admin", "sidebar"], ["studio", "/admin/pages/home", "studio"], ["stock", "/admin/sector/stock-manager", "stock-manager-panel"], ["redirects", "/admin/sector/redirects-manager", "redirect-rules"], ["webhooks", "/admin/sector/webhooks-automation", "webhooks-panel"], ["blog", "/admin/blog", null], ["ai", "/admin/settings/ai", null], ["languages", "/admin/settings/languages", null], ["versions", "/admin/settings/versions", null], ["appearance", "/admin/settings/appearance", "appearance-theme-grid"]]) {
        await go(p);
        if (t && tag === "d") await id(t).first().waitFor({ timeout: 15000 });
        await audit(page, `${tag}-admin-${n}`);
      }
      if (tag === "d") {
        // Urgent badge (KALA-01 is below its threshold), Cmd/Ctrl+J drawer.
        await go("/admin");
        await page.locator('[data-testid^="urgent-"]').first().waitFor({ timeout: 10000 });
        await page.keyboard.press("Control+j");
        await id("operator-drawer").waitFor();
        await audit(page, "d-operator-drawer");
        await page.keyboard.press("Control+j");

        // 4 themes + custom theme.
        for (const theme of THEMES) {
          await id("theme-switcher").click();
          await id(`theme-option-${theme}`).click();
          await page.waitForFunction((t) => document.documentElement.dataset.adminTheme === t, theme);
          await audit(page, `d-theme-${theme}`);
        }
        await go("/admin/settings/appearance");
        await id("custom-theme-builder").waitFor();
        await id("custom-theme-save").click();
        await page.waitForFunction(() => document.documentElement.dataset.adminTheme === "custom", null, { timeout: 10000 });
        await audit(page, "d-theme-custom", { full: true });
        await id("theme-switcher").click();
        await id("theme-option-obsidian-ember").click();

        // Operator workspace.
        await go("/admin/operator");
        await id("operator-workspace").waitFor();
        const composer = id("composer-input");
        const send = async (text) => { await composer.fill(text); await composer.press("Enter"); };
        // Shift+Tab cycles plan → manual → auto → bypass; bypass gets the vermilion ring.
        await composer.focus();
        const modes = [];
        for (let i = 0; i < 4; i++) { await page.keyboard.press("Shift+Tab"); modes.push(await id("mode-pill").innerText()); }
        assert.deepEqual(modes, ["Auto", "Bypass", "Plan", "Manual"], "Shift+Tab mode cycle");
        await page.keyboard.press("Shift+Tab"); await page.keyboard.press("Shift+Tab");
        assert.match(await id("mode-pill").getAttribute("class"), /ring-2/, "bypass ring");
        await audit(page, "d-operator-bypass");
        await page.keyboard.press("Shift+Tab"); await page.keyboard.press("Shift+Tab"); // back to Manual

        // Follow case a: page read follows into Live Preview.
        await send("Tighten the hero section headline");
        await id("tool-card").first().waitFor({ timeout: 20000 });
        await page.waitForFunction(() => document.querySelector('[data-testid="stage-tab-preview"]')?.getAttribute("aria-selected") === "true");
        assert.match(await id("stage-breadcrumb").innerText(), /Home page/);
        await audit(page, "d-follow-a-preview");
        // Follow case b: stock read follows into the Active Tab.
        await send("Which SKUs need a restock?");
        await page.waitForFunction(() => document.querySelector('[data-testid="stage-tab-active"]')?.getAttribute("aria-selected") === "true", null, { timeout: 20000 });
        await id("active-tab-stock").waitFor();
        await audit(page, "d-follow-b-active-tab");
        // Follow case c: repo read follows into the Repo Explorer at the line.
        await send("Open the schema file in the repo");
        await id("repo-explorer").waitFor({ timeout: 20000 });
        await id("repo-open-file").waitFor();
        await audit(page, "d-follow-c-repo");
        // Return to Agent after straying.
        await id("stage-tab-preview").click();
        if (await id("return-to-agent").count()) { await id("return-to-agent").click(); await page.waitForFunction(() => document.querySelector('[data-testid="stage-tab-repo"]')?.getAttribute("aria-selected") === "true"); }

        // Permission card (Manual mode write), approve, diff, rewind restores stock.
        const before = await qty();
        await send('[[tool:{"name":"stock","args":{"action":"adjust","sku":"KALA-01","delta":7,"reason":"audit"}}]]');
        await id("permission-card").waitFor({ timeout: 20000 });
        await audit(page, "d-permission-card");
        await id("approve").click();
        await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="tool-card"]')].length >= 4, null, { timeout: 20000 });
        await page.waitForFunction(() => !document.querySelector('[data-testid="stop"]'), null, { timeout: 20000 });
        assert.equal(await qty(), before + 7, "approved write applied");
        await id("rewind-turn").last().click();
        await page.waitForFunction(() => document.body.innerText.includes("Turn rewound"), null, { timeout: 15000 });
        assert.equal(await qty(), before, "rewind restored stock");
        await audit(page, "d-rewind");

        // Click-to-target and Inspect.
        await id("stage-tab-preview").click();
        await id("target-crosshair").click();
        const frame = page.frameLocator('[data-testid="stage-preview"] iframe');
        await frame.locator("main section, main [data-section-id]").first().click({ timeout: 15000 });
        await id("composer-target").waitFor();
        assert.match(await id("composer-target").innerText(), /^@page:home/);
        await id("inspect-viewport").click();
        await page.waitForFunction(() => /Viewport \d+×\d+/.test(document.querySelector('[data-testid="composer-input"]').value), null, { timeout: 10000 });
        await audit(page, "d-target-inspect");

        // Worktree on, then discard.
        await id("worktree-toggle").click();
        await id("worktree-merge").waitFor({ timeout: 10000 });
        await audit(page, "d-worktree");
        await id("worktree-discard").click();
        await id("worktree-toggle").waitFor({ timeout: 10000 });
      } else {
        await go("/admin/operator");
        await audit(page, "m-admin-operator");
      }
    } catch (error) {
      await page.screenshot({ path: join(out, `FAIL-${tag}.png`) }).catch(() => {});
      throw error;
    } finally {
      await browser.close();
    }
  }
}, { vars: { SEKTOR_MOCK_LLM: "1", SEKTOR_MOCK_GITHUB: "1" } });

for (const line of defects) console.error("  -", line);
assert.equal(defects.length, 0, `${defects.length} visual defects`);
console.log(`Gate 5 passed: ${shots} screenshots in .tmp-v22-audit/`);
