// Gate 3: drives the admin and public site in local Chromium at desktop and mobile sizes.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { makePng, withWorker } from "./harness.mjs";

const out = process.env.SEKTOR_AUDIT_DIR ?? "/tmp/sektor-v2-audit";
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };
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
  const settle = async (page) => { await page.waitForLoadState("networkidle").catch(() => {}); await page.waitForTimeout(900); };
  const audit = async (page, name, { full = false } = {}) => {
    await settle(page);
    const found = await page.evaluate(() => {
      const w = document.documentElement.clientWidth;
      const over = document.documentElement.scrollWidth - w;
      const admin = location.pathname.startsWith("/admin");
      const white = !admin ? [] : [...document.querySelectorAll("body *")].filter((el) => {
        const r = el.getBoundingClientRect();
        if (r.width * r.height < 2500 || el.closest("iframe")) return false;
        const m = getComputedStyle(el).backgroundColor.match(/[\d.]+/g)?.map(Number);
        return m && (m[3] ?? 1) > 0.6 && Math.min(m[0], m[1], m[2]) > 215;
      }).map((el) => `${el.tagName}.${String(el.className).slice(0, 60)}`);
      const clipped = [...document.querySelectorAll("button, h1, h2, h3, label, td, th")].filter((el) => {
        const s = getComputedStyle(el);
        return el.scrollWidth > el.clientWidth + 2 && s.overflow !== "visible" && s.textOverflow !== "ellipsis" && el.clientWidth > 0 && !["auto", "scroll"].includes(s.overflowX);
      }).map((el) => el.textContent?.trim().slice(0, 50));
      const tiny = [...document.querySelectorAll("body *")].filter((el) => el.childNodes.length && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(el).fontSize) < 10.5 && el.getBoundingClientRect().width > 0 && !el.closest("svg")).length;
      return { over, white, clipped, tiny };
    });
    if (found.over > 0) soft.push(`${name}: page overflows by ${found.over}px`);
    if (found.white.length) soft.push(`${name}: light box ${found.white.slice(0, 3).join(", ")}`);
    if (found.clipped.length) soft.push(`${name}: clipped text ${JSON.stringify(found.clipped.slice(0, 4))}`);
    if (found.tiny) soft.push(`${name}: ${found.tiny} elements under 10.5px`);
    await page.screenshot({ path: join(out, `${name}.png`), fullPage: full });
  };
  const drawn = async (page, testid) => {
    const svg = id(page, testid).locator("svg").first();
    await svg.waitFor({ state: "visible", timeout: 15000 });
    const box = await svg.boundingBox();
    assert.ok(box && box.width > 40 && box.height > 40, `${testid} has no size`);
  };
  const png = join(out, "upload-sample.png");
  writeFileSync(png, makePng(1200, 800));

  try {
    const context = await browser.newContext({ viewport: DESKTOP, permissions: ["clipboard-read", "clipboard-write"], reducedMotion: "no-preference" });
    const page = await context.newPage();
    watch(page, "desktop");

    await page.goto(`${base}/admin`);
    await id(page, "setup-form").waitFor();
    await audit(page, "d-00-setup");
    await page.fill('[name="name"]', "Josef"); await page.fill('[name="email"]', "owner@example.test"); await page.fill('[name="password"]', "correct horse battery");
    await id(page, "setup-form").locator('button[type="submit"]').click();
    await id(page, "health-gauge").waitFor({ timeout: 20000 });
    await context.clearCookies(); await page.goto(`${base}/admin`);
    await id(page, "signin-form").waitFor(); await audit(page, "d-01-signin");
    await page.fill('[name="email"]', "owner@example.test"); await page.fill('[name="password"]', "correct horse battery");
    await id(page, "signin-form").locator('button[type="submit"]').click();

    await id(page, "breakage-strip").waitFor({ timeout: 20000 });
    for (const c of ["chart-traffic", "chart-tokens", "chart-footprint"]) await drawn(page, c);
    assert.match(await id(page, "breakage-strip").innerText(), /nominal/i);
    await audit(page, "d-02-dashboard"); await audit(page, "d-02-dashboard-full", { full: true });
    await page.keyboard.press("Control+k"); await id(page, "command-palette").waitFor(); await audit(page, "d-03-palette"); await page.keyboard.press("Escape");

    await id(page, "nav-pages").click(); await id(page, "page-card-home").waitFor(); await audit(page, "d-04-pages");
    await id(page, "page-card-home").click(); await id(page, "studio").waitFor();
    const frame = page.frameLocator('[data-testid="preview-frame"]');
    await frame.locator("h1").first().waitFor({ timeout: 20000 });
    await audit(page, "d-05-studio");
    const headline = page.getByTestId("field-/headline").first();
    const input = (await headline.evaluate((el) => /^(INPUT|TEXTAREA)$/.test(el.tagName))) ? headline : headline.locator("input, textarea").first();
    await input.fill("Live preview works");
    await frame.locator("h1", { hasText: "Live preview works" }).waitFor({ timeout: 8000 });
    await frame.locator("section").nth(1).click({ position: { x: 20, y: 20 } });
    await page.waitForTimeout(500); await audit(page, "d-06-studio-selected");
    for (const v of ["tablet", "mobile", "desktop"]) {
      await id(page, `viewport-${v}`).click(); await page.waitForTimeout(500);
      const f = await id(page, "preview-frame").boundingBox();
      assert.ok(f && f.x >= 0 && f.x + f.width <= DESKTOP.width + 1, `${v} preview is clipped`);
      await audit(page, `d-07-studio-${v}`);
    }
    await id(page, "save-draft").click(); await page.waitForTimeout(1200);
    await id(page, "publish").click(); await page.waitForTimeout(1500);
    const confirm = page.getByRole("dialog").getByRole("button", { name: /publish/i });
    if (await confirm.count()) { await confirm.first().click(); await page.waitForTimeout(1200); }
    assert.match(await (await fetch(`${base}/`)).text(), /Live preview works/);
    await id(page, "open-revisions").click(); await id(page, "revision-scrubber").waitFor(); await audit(page, "d-08-revisions"); await page.keyboard.press("Escape");

    await page.goto(`${base}/admin/media`); await id(page, "media-upload-input").waitFor({ state: "attached" }); await audit(page, "d-09-media-empty");
    await id(page, "media-upload-input").setInputFiles([png]); await id(page, "media-card").first().waitFor({ timeout: 15000 });
    await audit(page, "d-10-media"); await id(page, "media-card").first().click(); await id(page, "media-inspector").waitFor();
    await page.waitForTimeout(700); const focal = await id(page, "focal-picker").boundingBox(); assert.ok(focal && focal.width > 100);
    await page.mouse.click(focal.x + focal.width * 0.25, focal.y + focal.height * 0.3); assert.match(await id(page, "focal-picker").getAttribute("aria-valuetext"), /^2[45]%.* (29|30|31)%/); await audit(page, "d-11-media-inspector");

    await page.goto(`${base}/admin/blog`); const post = page.locator('[data-testid^="post-card-"]').first(); await post.waitFor(); await audit(page, "d-12-blog");
    await post.click(); await id(page, "blog-editor").waitFor(); await audit(page, "d-13-blog-editor");

    await page.goto(`${base}/admin/settings`); await id(page, "register-module").waitFor(); await audit(page, "d-14-settings");
    await id(page, "register-module").click(); const builder = id(page, "module-builder"); await builder.waitFor();
    await builder.locator('[name="label"]').fill("Catalogue"); await builder.locator('[name="slug"]').fill("catalogue"); await audit(page, "d-15-module-builder");
    await id(page, "module-save").click(); await id(page, "nav-catalogue").waitFor({ timeout: 10000 }); await id(page, "nav-catalogue").click();
    await id(page, "custom-module-view").waitFor(); await audit(page, "d-16-custom-empty");
    await id(page, "record-new").click(); await id(page, "record-save").waitFor(); await audit(page, "d-17-record-editor");
    const field = page.locator('[data-testid^="field-/"]').first();
    const recInput = (await field.evaluate((el) => /^(INPUT|TEXTAREA)$/.test(el.tagName))) ? field : field.locator("input, textarea").first();
    await recInput.fill("Batik shirt"); await id(page, "record-save").click(); await page.getByText("Batik shirt").first().waitFor(); await audit(page, "d-18-custom");
    for (const tab of ["facts", "theme", "users"]) { await page.goto(`${base}/admin/settings/${tab}`); if (tab === "theme") await id(page, "contrast-matrix").waitFor(); await audit(page, `d-19-settings-${tab}`, { full: true }); }

    await page.goto(`${base}/admin/agents`); await id(page, "mcp-tool-site_brief").waitFor(); await audit(page, "d-20-agents", { full: true });
    await id(page, "mcp-tool-site_brief").click(); await id(page, "mcp-run").click();
    await page.waitForFunction(() => /Sektor/.test(document.querySelector('[data-testid="mcp-output"]')?.textContent ?? ""), null, { timeout: 10000 }); await audit(page, "d-21-mcp-run");
    for (const tab of ["recorder", "connect", "branches", "sentinel"]) { await page.goto(`${base}/admin/agents/${tab}`); await audit(page, `d-22-agents-${tab}`, { full: true }); if (await id(page, "chart-commits").count()) await drawn(page, "chart-commits"); }

    const anon = await browser.newContext({ viewport: DESKTOP }); const pub = await anon.newPage(); watch(pub, "public");
    for (const [n, p] of [["home", "/"], ["pricing", "/pricing"], ["about", "/about"], ["blog", "/blog"]]) { await pub.goto(base + p); await audit(pub, `p-desktop-${n}`, { full: true }); }
    await pub.locator('a[href^="/blog/"]').first().click(); await audit(pub, "p-desktop-post", { full: true });
    await pub.setViewportSize(MOBILE);
    for (const [n, p] of [["home", "/"], ["pricing", "/pricing"], ["about", "/about"], ["blog", "/blog"]]) { await pub.goto(base + p); await audit(pub, `p-mobile-${n}`, { full: true }); }

    // Viewer role: read-only, and no errors from controls it may not use.
    const made = await context.request.post(`${base}/api/settings/users`, { headers: { Origin: base }, data: { name: "Vera", email: "viewer@example.test", password: "correct horse battery", role: "viewer" } });
    assert.equal(made.status(), 201);
    const vc = await browser.newContext({ viewport: DESKTOP }); const viewer = await vc.newPage(); watch(viewer, "viewer");
    await viewer.goto(`${base}/admin`); await viewer.fill('[name="email"]', "viewer@example.test"); await viewer.fill('[name="password"]', "correct horse battery");
    await id(viewer, "signin-form").locator('button[type="submit"]').click(); await id(viewer, "health-gauge").waitFor();
    for (const [n, p] of Object.entries({ dashboard: "/admin", studio: "/admin/pages/home", media: "/admin/media", users: "/admin/settings/users", agents: "/admin/agents", connect: "/admin/agents/connect" })) { await viewer.goto(base + p); await audit(viewer, `v-${n}`); }

    const m = await browser.newContext({ viewport: MOBILE, storageState: await context.storageState(), hasTouch: true, isMobile: true }); const mob = await m.newPage(); watch(mob, "mobile");
    const routes = { dashboard: "/admin", pages: "/admin/pages", studio: "/admin/pages/home", media: "/admin/media", blog: "/admin/blog", settings: "/admin/settings", facts: "/admin/settings/facts", theme: "/admin/settings/theme", users: "/admin/settings/users", agents: "/admin/agents", custom: "/admin/m/catalogue", recorder: "/admin/agents/recorder", connect: "/admin/agents/connect", branches: "/admin/agents/branches", sentinel: "/admin/agents/sentinel", editor: "/admin/blog/why-one-worker" };
    for (const [n, p] of Object.entries(routes)) { await mob.goto(base + p); await audit(mob, `m-${n}`, { full: true }); }
    for (const w of [360, 768, 1024]) { await page.setViewportSize({ width: w, height: 800 }); for (const p of Object.values(routes)) { await page.goto(base + p); await settle(page); const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); if (over > 0) soft.push(`${p} at ${w}px overflows by ${over}px`); } }
  } finally {
    await browser.close();
  }
  for (const line of [...errors, ...soft]) console.error("  -", line);
  assert.equal(errors.length, 0, `${errors.length} console or page errors`);
  assert.equal(soft.length, 0, `${soft.length} layout defects`);
  console.log(`Visual audit passed. Screenshots: ${out}`);
});
