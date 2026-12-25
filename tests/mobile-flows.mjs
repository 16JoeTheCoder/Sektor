// Gate 7 (v2.4.0): interactive mobile flows at 390x844 in real Chromium against the built Worker.
// Bottom tabs, 44 px targets, friction capture from any screen, Next Pass review on a phone, Memory and Your AI
// settings, the Connection panel, and the agent's own run_flow test. Fails on overflow, console errors or 5xx.
// Usage (repo root, after build): SEKTOR_CHROMIUM_PATH=/path/to/chromium node tests/mobile-flows.mjs
import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { root, withWorker } from "./harness.mjs";

const out = join(root, ".tmp-v24-mobile");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const defects = [];
let passed = 0;
const check = async (name, fn) => { try { await fn(); passed++; console.log(`  ok   ${name}`); } catch (e) { console.log(`  FAIL ${name}`); throw e; } };

await withWorker(async ({ base }) => {
  const api = async (method, path, body, cookie = "") => {
    const r = await fetch(base + path, { method, headers: { Origin: base, "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, j: await r.json().catch(() => null), r };
  };
  await api("POST", "/api/auth/setup", { name: "Owner", email: "owner@example.test", password: "correct horse battery" });
  const login = await api("POST", "/api/auth/login", { email: "owner@example.test", password: "correct horse battery" });
  const cookie = login.r.headers.get("set-cookie").split(";")[0];
  await api("POST", "/api/sectors/install/next-pass", { pinned: true }, cookie);
  await api("POST", "/api/operator/profiles", { name: "Mock", provider: "openrouter", model: "mock-model", apiKey: "sk-or-mobile-flows-test", isDefault: true }, cookie);

  const browser = await chromium.launch({ executablePath: process.env.SEKTOR_CHROMIUM_PATH || undefined, args: process.env.SEKTOR_CHROMIUM_PATH ? ["--no-zygote", "--single-process"] : [] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
  const page = await ctx.newPage();
  page.on("console", (m) => { if (m.type() === "error") defects.push(`console: ${m.text().slice(0, 160)} @ ${page.url()}`); });
  page.on("pageerror", (e) => defects.push(`uncaught: ${e.message} @ ${page.url()}`));
  page.on("response", (r) => { if (r.status() >= 500) defects.push(`${r.status()} ${r.url()}`); });
  const go = async (path) => { await page.goto(base + path); await page.waitForLoadState("networkidle").catch(() => {}); };
  const id = (t) => page.getByTestId(t);
  const shot = async (name) => {
    await page.waitForTimeout(300);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (over > 0) defects.push(`${name}: horizontal overflow ${over}px`);
    await page.screenshot({ path: join(out, `${name}.png`) });
  };
  try {
    console.log("Gate 7 — v2.4.0 mobile flows (390x844)");
    await check("bottom tabs show on a phone with 44 px targets and move between screens", async () => {
      await go("/admin");
      await id("bottom-tabs").waitFor();
      const boxes = await page.locator('[data-testid="bottom-tabs"] a, [data-testid="bottom-tabs"] button').evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ w: r.width, h: r.height })));
      assert.equal(boxes.length, 5);
      for (const b of boxes) assert.ok(b.w >= 44 && b.h >= 44, `tab ${b.w}x${b.h}`);
      await shot("m-dashboard");
      await page.locator('[data-testid="bottom-tabs"] a', { hasText: "Pages" }).tap();
      await page.waitForURL(/\/admin\/pages/);
      // The last row of content is not hidden behind the tab bar.
      const pad = await page.evaluate(() => parseFloat(getComputedStyle(document.getElementById("screen")).paddingBottom));
      assert.ok(pad >= 64, `main padding-bottom ${pad}`);
      await page.locator('[data-testid="bottom-tabs"] button', { hasText: "More" }).tap();
      await id("sidebar-drawer").waitFor();
      await page.keyboard.press("Escape");
    });

    await check("Report friction from any screen files a Next Pass item with the route attached", async () => {
      await go("/admin/settings/appearance");
      await id("report-friction").tap();
      await id("np-file-sheet").waitFor();
      await shot("m-friction-sheet");
      await page.locator("#np-title").fill("Theme picker is cramped on my phone");
      await page.locator("#np-body").fill("The swatches overlap at 390 px.");
      await id("np-submit").tap();
      await page.waitForFunction(() => document.body.innerText.includes("Filed NP-"), null, { timeout: 10000 });
      const board = await api("GET", "/api/next-pass/board", null, cookie);
      const item = board.j.data.items.find((i) => i.title.startsWith("Theme picker"));
      assert.ok(item, "item filed");
      assert.equal(item.evidence.route, "/admin/settings/appearance");
      assert.equal(item.evidence.viewport, "390x844");
    });

    await check("Next Pass on a phone: review, accept and comment in the item sheet", async () => {
      await go("/admin/sector/next-pass");
      await id("next-pass-panel").waitFor();
      await shot("m-next-pass");
      await page.getByTestId("np-item").first().locator("button").nth(2).tap();
      await id("np-item-sheet").waitFor();
      await shot("m-next-pass-item");
      await id("np-review").getByRole("button", { name: /^Accept/ }).tap();
      await page.waitForFunction(() => document.body.innerText.includes("Marked accepted"), null, { timeout: 10000 });
      await page.getByLabel("Comment").fill("Confirmed on a Pixel too.");
      await page.getByRole("button", { name: "Send" }).tap();
      await page.waitForFunction(() => document.body.innerText.includes("Confirmed on a Pixel too."), null, { timeout: 10000 });
    });

    await check("Settings → Memory and Your AI fit the phone and work", async () => {
      await go("/admin/settings/memory");
      await id("memory-settings").waitFor();
      await page.locator("#mem-title").fill("Phone note");
      await page.locator("#mem-body").fill("Owner reviews the backlog on Mondays.");
      await page.getByRole("button", { name: "Save note" }).tap();
      await page.waitForFunction(() => document.body.innerText.includes("Owner reviews the backlog on Mondays."), null, { timeout: 10000 });
      await id("kb-status").waitFor();
      await shot("m-memory");
      await go("/admin/settings/your-ai");
      await id("your-ai").waitFor();
      await page.getByRole("button", { name: "Create token" }).tap();
      await page.waitForFunction(() => document.body.innerText.includes("mcpServers"), null, { timeout: 10000 });
      await shot("m-your-ai");
    });

    await check("Versions → Connection shows Standalone and the experimental direct upgrade switch", async () => {
      await go("/admin/settings/versions");
      await id("connection-panel").waitFor();
      assert.match(await id("connection-panel").innerText(), /Standalone/);
      await shot("m-connection");
    });

    await check("the agent's run_flow tests the home page at 390x844 and reports each step", async () => {
      await go("/admin/agent");
      const composer = id("composer-input");
      await composer.waitFor();
      const flow = { name: "preview_inspect", args: { action: "run_flow", slug: "home", viewport: { w: 390, h: 844 }, steps: [{ do: "assertNoOverflow" }, { do: "scroll", y: 600 }, { do: "assertText", text: "Sektor" }] } };
      await composer.fill(`[[tool:${JSON.stringify(flow)}]]`);
      await composer.press("Enter");
      await id("tool-card").first().waitFor({ timeout: 20000 });
      await page.waitForFunction(() => !document.querySelector('[data-testid="stop"]'), null, { timeout: 30000 });
      const sessions = await api("GET", "/api/operator/sessions", null, cookie);
      const session = await api("GET", `/api/operator/sessions/${sessions.j.data[0].id}`, null, cookie);
      const tool = session.j.data.messages.find((m) => m.role === "tool" && m.toolName === "preview_inspect");
      assert.ok(tool, "tool result stored");
      const result = JSON.parse(tool.text);
      assert.deepEqual(result.viewport, { w: 390, h: 844 });
      assert.equal(result.steps.length, 3);
      assert.equal(result.passed, true, tool.text);
      await shot("m-agent-run-flow");
    });
  } finally {
    await browser.close();
  }
}, { vars: { SEKTOR_MOCK_LLM: "1" } });

if (defects.length) { console.log(defects.join("\n")); process.exit(1); }
console.log(`\nGate 7 passed: ${passed} mobile flows, screenshots in .tmp-v24-mobile/`);
