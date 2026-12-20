// Gate 4: Local Playwright visual audit (Desktop 1440x900 + Mobile 390x844) across all 5 Admin Themes,
// Public pages, Dashboard Update Banner + Drawer, Pages Studio, Sectors Store + Steam Detail, Lead Forms, and Versions.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { makePng, withWorker } from "./harness.mjs";

const out = process.env.SEKTOR_AUDIT_DIR ?? "/tmp/sektor-v05-audit";
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };
const ALL_THEMES = ["slate-blue", "obsidian-carbon", "midnight-cobalt", "architectural-vellum", "crisp-paper"];
const DARK_THEMES = new Set(["slate-blue", "obsidian-carbon", "midnight-cobalt"]);
const soft = [];

await withWorker(async ({ base }) => {
  const browser = await chromium.launch();
  const errors = [];
  const watch = (page, tag) => {
    page.on("console", (m) => { if (["error", "warning"].includes(m.type())) errors.push(`[${tag}] ${m.type()}: ${m.text()} @ ${page.url()}`); });
    page.on("pageerror", (e) => errors.push(`[${tag}] uncaught: ${e.message}`));
    page.on("response", (r) => { if (r.status() >= 500) errors.push(`[${tag}] ${r.status()} ${r.url()}`); });
  };
  const id = (page, t) => page.getByTestId(t);
  const settle = async (page) => { await page.waitForLoadState("networkidle").catch(() => {}); await page.waitForTimeout(700); };

  const audit = async (page, name, { full = false } = {}) => {
    await settle(page);
    const found = await page.evaluate((darkThemeList) => {
      const w = document.documentElement.clientWidth;
      const over = document.documentElement.scrollWidth - w;
      const admin = location.pathname.startsWith("/admin");
      const theme = document.documentElement.dataset.adminTheme || "slate-blue";
      const isDark = !admin || darkThemeList.includes(theme);
      const rawFacts = /\{\{facts\./.test(document.body.innerText);

      // On dark admin themes, verify zero unstyled white boxes leaked
      const white = (!admin || !isDark) ? [] : [...document.querySelectorAll("body *")].filter((el) => {
        const r = el.getBoundingClientRect();
        if (r.width * r.height < 2500 || el.closest("iframe") || el.closest("[data-theme-card]")) return false;
        const m = getComputedStyle(el).backgroundColor.match(/[\d.]+/g)?.map(Number);
        return m && (m[3] ?? 1) > 0.6 && Math.min(m[0], m[1], m[2]) > 215;
      }).map((el) => `${el.tagName}.${String(el.className).slice(0, 60)}`);

      // Check native scrollbar hiding (scrollbarWidth === 'none') on html and body
      const htmlSb = getComputedStyle(document.documentElement).scrollbarWidth;
      const bodySb = getComputedStyle(document.body).scrollbarWidth;
      const scrollbarLeak = (htmlSb && htmlSb !== "none") || (bodySb && bodySb !== "none");

      const clipped = [...document.querySelectorAll("button, h1, h2, h3, label, td, th")].filter((el) => {
        const s = getComputedStyle(el);
        return el.scrollWidth > el.clientWidth + 2 && s.overflow !== "visible" && s.textOverflow !== "ellipsis" && el.clientWidth > 0 && !["auto", "scroll"].includes(s.overflowX);
      }).map((el) => el.textContent?.trim().slice(0, 50));

      return { over, white, clipped, rawFacts, scrollbarLeak, theme };
    }, [...DARK_THEMES]);

    if (found.over > 0) soft.push(`${name}: horizontal overflow by ${found.over}px`);
    if (found.rawFacts) soft.push(`${name}: raw {{facts.*}} token visible`);
    if (found.white.length) soft.push(`${name} (${found.theme}): dark-mode white-box leak ${found.white.slice(0, 3).join(", ")}`);
    if (found.scrollbarLeak) soft.push(`${name}: native scrollbar not hidden on html/body`);
    if (found.clipped.length) soft.push(`${name}: clipped text ${JSON.stringify(found.clipped.slice(0, 4))}`);
    await page.screenshot({ path: join(out, `${name}.png`), fullPage: full });
  };

  const switchTheme = async (page, themeId) => {
    await id(page, "theme-switcher").click();
    await id(page, "theme-switcher-menu").waitFor();
    await id(page, `theme-option-${themeId}`).click();
    await page.waitForFunction((t) => document.documentElement.dataset.adminTheme === t, themeId, { timeout: 5000 });
    await page.waitForTimeout(300);
  };

  const png = join(out, "upload-sample.png");
  writeFileSync(png, makePng(1200, 800));

  try {
    // 1. Public pages (Desktop & Mobile)
    const anon = await browser.newContext({ viewport: DESKTOP });
    const pub = await anon.newPage();
    watch(pub, "public");
    for (const [n, p] of [["home", "/"], ["pricing", "/pricing"], ["about", "/about"], ["blog", "/blog"]]) {
      await pub.goto(base + p);
      await audit(pub, `p-desktop-${n}`, { full: true });
    }
    await pub.setViewportSize(MOBILE);
    for (const [n, p] of [["home", "/"], ["pricing", "/pricing"], ["about", "/about"], ["blog", "/blog"]]) {
      await pub.goto(base + p);
      await audit(pub, `p-mobile-${n}`, { full: true });
    }
    await anon.close();

    // 2. Admin Desktop
    const context = await browser.newContext({ viewport: DESKTOP, permissions: ["clipboard-read", "clipboard-write"], reducedMotion: "no-preference" });
    const page = await context.newPage();
    watch(page, "desktop");

    await page.goto(`${base}/admin`);
    await id(page, "setup-form").waitFor();
    await page.fill('[name="name"]', "Josef");
    await page.fill('[name="email"]', "owner@example.test");
    await page.fill('[name="password"]', "correct horse battery");
    await id(page, "setup-form").locator('button[type="submit"]').click();
    await id(page, "health-gauge").waitFor({ timeout: 20000 });

    // Dashboard + Update Banner + Upgrade Drawer
    await id(page, "dashboard-update-banner").waitFor({ timeout: 10000 });
    await audit(page, "d-01-dashboard-banner", { full: true });
    await id(page, "dashboard-update-banner").getByRole("button", { name: /upgrade now/i }).click();
    await page.waitForTimeout(1000);
    await audit(page, "d-02-upgrade-drawer");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);

    // Switch live across ALL 5 themes on Dashboard
    for (const themeId of ALL_THEMES) {
      await switchTheme(page, themeId);
      await audit(page, `d-theme-${themeId}`);
    }
    await switchTheme(page, "slate-blue");

    // Pages Studio with live iframe
    await id(page, "nav-pages").click();
    await id(page, "page-card-home").waitFor();
    await id(page, "page-card-home").click();
    await id(page, "studio").waitFor();
    const frame = page.frameLocator('[data-testid="preview-frame"]');
    await frame.locator("h1").first().waitFor({ timeout: 20000 });
    await audit(page, "d-03-pages-studio");

    // Sectors Store + Steam Detail Page (click all 4 preview tabs, live install -> sidebar updates -> add record)
    await page.goto(`${base}/admin/store`);
    await id(page, "sectors-store-page").waitFor();
    await id(page, "store-featured-hero").waitFor();
    await audit(page, "d-04-sectors-store", { full: true });

    await id(page, "hero-detail-product-catalogue").click();
    await id(page, "sector-detail-product-catalogue").waitFor();
    for (const tab of ["admin-table", "record-form", "public-output", "mcp-json"]) {
      await id(page, `preview-tab-${tab}`).click();
      await id(page, `preview-stage-${tab}`).waitFor();
      if (tab === "admin-table" || tab === "mcp-json") await audit(page, `d-05-steam-detail-${tab}`, { full: tab === "admin-table" });
    }
    // Live install from Steam Detail -> sidebar updates -> open installed sector -> add record
    await id(page, "sector-detail-product-catalogue").getByRole("button", { name: /install sector/i }).click();
    await id(page, "nav-sector-product-catalogue").waitFor({ timeout: 10000 });
    await id(page, "nav-sector-product-catalogue").click();
    await id(page, "installed-sector-view-product-catalogue").waitFor();
    await page.getByRole("button", { name: /new record|add/i }).first().click();
    await page.waitForTimeout(400);
    await page.getByTestId("field-/sku").fill("KAI-AUDIT-01");
    await page.getByTestId("field-/name").fill("Touring Pro 205/55 R16");
    await page.getByTestId("field-/brand").fill("Kairos");
    await page.getByTestId("field-/price").fill("1250000");
    await page.getByRole("button", { name: /save|create/i }).last().click();
    await page.getByText("KAI-AUDIT-01").first().waitFor({ timeout: 10000 });
    await audit(page, "d-06-product-catalogue-installed");

    // Install Tier 2 Lead Forms -> open Inbox -> click Send Test Lead
    await page.goto(`${base}/admin/store/lead-forms`);
    await id(page, "sector-detail-lead-forms").waitFor();
    await id(page, "sector-detail-lead-forms").getByRole("button", { name: /install sector/i }).click();
    await id(page, "nav-sector-lead-forms").waitFor({ timeout: 10000 });
    await id(page, "nav-sector-lead-forms").click();
    await id(page, "lead-forms-admin-panel").waitFor();
    await id(page, "send-test-lead-btn").click();
    await page.waitForTimeout(1000);
    await audit(page, "d-07-lead-forms-inbox", { full: true });

    // Settings -> Appearance & Settings -> Versions (click Backup now)
    await page.goto(`${base}/admin/settings/appearance`);
    await id(page, "appearance-theme-grid").waitFor();
    await audit(page, "d-08-settings-appearance", { full: true });

    await page.goto(`${base}/admin/settings/versions`);
    await id(page, "versions-panel").waitFor();
    await id(page, "pbkdf2-badge").waitFor();
    await page.getByRole("button", { name: /backup now/i }).click();
    await page.locator('[data-testid^="backup-row-"]').first().waitFor({ timeout: 10000 });
    await audit(page, "d-09-settings-versions", { full: true });

    // Light theme check on Store + Versions to verify zero pale unreadable ink
    await switchTheme(page, "architectural-vellum");
    await page.goto(`${base}/admin/store`);
    await id(page, "sectors-store-page").waitFor();
    await audit(page, "d-10-light-vellum-store", { full: true });
    await switchTheme(page, "crisp-paper");
    await page.goto(`${base}/admin/settings/versions`);
    await id(page, "versions-panel").waitFor();
    await audit(page, "d-11-light-paper-versions", { full: true });
    await switchTheme(page, "slate-blue");

    // 3. Mobile Admin (390x844)
    const mCtx = await browser.newContext({ viewport: MOBILE, storageState: await context.storageState(), hasTouch: true, isMobile: true });
    const mob = await mCtx.newPage();
    watch(mob, "mobile");
    for (const [n, p] of [
      ["dashboard", "/admin"],
      ["store", "/admin/store"],
      ["steam-detail", "/admin/store/product-catalogue"],
      ["catalogue", "/admin/sector/product-catalogue"],
      ["lead-forms", "/admin/sector/lead-forms"],
      ["versions", "/admin/settings/versions"],
    ]) {
      await mob.goto(base + p);
      await audit(mob, `m-${n}`, { full: true });
    }
    await mCtx.close();
    await context.close();
  } finally {
    await browser.close();
  }

  for (const line of [...errors, ...soft]) console.error("  -", line);
  assert.equal(errors.length, 0, `${errors.length} console/page/500 errors`);
  assert.equal(soft.length, 0, `${soft.length} layout/contrast/scrollbar defects`);
  console.log(`Gate 4 passed! Screenshots saved to ${out}`);
}, { vars: { SEKTOR_MOCK_LATEST_VERSION: "2.2.0" } });
