// Gate 1 purity checks and Gate 2 live smoke against the real built Worker.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { makePng, root, withWorker } from "./harness.mjs";

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; console.log(`  ok   ${name}`); }
  catch (error) { console.error(`  FAIL ${name}`); throw error; }
};
const email = "owner@example.test";
const password = "correct horse battery";

await withWorker(async ({ base, log }) => {
  let cookie = "";
  const call = async (method, path, body, { auth = true, headers = {}, raw = false } = {}) => {
    const h = { ...(auth && cookie ? { Cookie: cookie } : {}), ...(method === "GET" ? {} : { Origin: base }), ...headers };
    const init = { method, headers: h, redirect: "manual" };
    if (body !== undefined) {
      const binary = body instanceof Uint8Array || body instanceof FormData;
      init.body = binary ? body : JSON.stringify(body);
      if (!binary) h["Content-Type"] ??= "application/json";
    }
    const res = await fetch(base + path, init);
    if (raw) return res;
    const json = await res.json();
    return { status: res.status, res, json, data: json.data, error: json.error };
  };
  const good = async (...args) => {
    const r = await call(...args);
    assert.equal(r.json.ok, true, `${args[0]} ${args[1]} → ${r.status} ${JSON.stringify(r.json).slice(0, 600)}`);
    return r.data;
  };
  const html = async (path, headers) => { const r = await fetch(base + path, { headers }); return { status: r.status, text: await r.text(), res: r }; };

  console.log("Bundle and config");
  await check("wrangler.jsonc is the only Wrangler config and the adapter is 14.x", () => {
    const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: root, encoding: "utf8" }).split("\n").filter((f) => /wrangler\.(toml|json|jsonc)$/.test(f) && existsSync(join(root, f)));
    assert.deepEqual(files, ["apps/sektor/wrangler.jsonc"]);
    assert.match(JSON.parse(readFileSync(join(root, "apps/sektor/package.json"), "utf8")).dependencies["@astrojs/cloudflare"], /^14\.\d+\.\d+$/);
  });
  await check("public pages load no React, Recharts or admin code", async () => {
    const seen = new Set();
    const visit = (url) => {
      if (seen.has(url)) return;
      seen.add(url);
      const file = join(root, "apps/sektor/dist/client", url);
      const code = readFileSync(file, "utf8");
      assert.doesNotMatch(code, /recharts|react-dom|data-testid|createElement\(|\/api\/modules/i, `${url} contains admin code`);
      for (const m of code.matchAll(/["'](?:\.\/|\/_astro\/)([\w.-]+\.js)["']/g)) visit(`/_astro/${m[1]}`);
    };
    for (const path of ["/", "/pricing", "/about", "/blog"]) {
      const { text } = await html(path);
      assert.doesNotMatch(text, /astro-island/, `${path} hydrates an island`);
      for (const m of text.matchAll(/(?:src|href|component-url)="(\/_astro\/[^"]+\.js)"/g)) visit(m[1]);
    }
    assert.ok(readdirSync(join(root, "apps/sektor/dist/client/_astro")).length > 0);
  });

  console.log("Auth");
  await check("fresh install needs setup; API is closed", async () => {
    assert.equal((await good("GET", "/api/auth/status")).needsSetup, true);
    for (const path of ["/api/pages", "/api/media", "/api/dashboard/overview", "/api/settings/users", "/api/tokens"]) assert.equal((await call("GET", path)).status, 401, path);
  });
  await check("setup works once, then is closed", async () => {
    const r = await call("POST", "/api/auth/setup", { email, password, name: "Owner" });
    assert.equal(r.json.ok, true, JSON.stringify(r.json));
    assert.equal(r.data.role, "owner");
    assert.equal((await call("POST", "/api/auth/setup", { email: "x@example.test", password, name: "X" }, { auth: false })).json.ok, false);
    assert.equal((await good("GET", "/api/auth/status")).needsSetup, false);
  });
  await check("login sets an HttpOnly SameSite cookie quickly; wrong password fails", async () => {
    assert.equal((await call("POST", "/api/auth/login", { email, password: "wrong password" }, { auth: false })).status, 401);
    const t = performance.now();
    const r = await call("POST", "/api/auth/login", { email, password }, { auth: false });
    const ms = performance.now() - t;
    assert.equal(r.status, 200);
    const set = r.res.headers.get("set-cookie");
    assert.match(set, /HttpOnly/i); assert.match(set, /SameSite=Lax/i);
    assert.ok(ms < 1500, `login took ${ms} ms`);
    cookie = set.split(";")[0];
    assert.equal((await call("GET", "/api/pages")).status, 200);
    assert.ok(!JSON.stringify(r.json).match(/hash|salt/i));
  });
  await check("cross-origin and origin-less cookie mutations are refused", async () => {
    for (const Origin of ["https://evil.example", "null", ""]) {
      const r = await call("PUT", "/api/settings/facts", { facts: [] }, { headers: { Origin } });
      assert.equal(r.status, 403, `Origin ${Origin}`); assert.equal(r.error.code, "CSRF");
    }
  });
  await check("repeated failures lock the account", async () => {
    await good("POST", "/api/settings/users", { email: "viewer@example.test", password, name: "Viewer", role: "viewer" });
    const v = await call("POST", "/api/auth/login", { email: "viewer@example.test", password }, { auth: false });
    const vc = v.res.headers.get("set-cookie").split(";")[0];
    assert.equal((await call("GET", "/api/pages", undefined, { auth: false, headers: { Cookie: vc } })).status, 200);
    assert.equal((await call("POST", "/api/blog", {}, { auth: false, headers: { Cookie: vc } })).status, 403);
    assert.equal((await call("GET", "/api/settings/users", undefined, { auth: false, headers: { Cookie: vc } })).status, 403);
    let last = 0;
    for (let i = 0; i < 10; i++) last = (await call("POST", "/api/auth/login", { email: "viewer@example.test", password: "nope nope nope" }, { auth: false })).status;
    assert.equal(last, 429);
  });

  console.log("Pages");
  let originalRev;
  await check("publishing a headline changes the SSR page; restoring reverts it", async () => {
    const first = await html("/");
    assert.equal(first.status, 200); assert.match(first.text, /Your whole site in one Worker/);
    assert.equal(first.res.headers.get("x-frame-options"), "SAMEORIGIN");
    const page = await good("GET", "/api/pages/home");
    originalRev = (await good("GET", "/api/pages/home/revisions"))[0].rev;
    const headline = `Smoke headline ${Date.now()}`;
    const draftSections = structuredClone(page.draftSections);
    draftSections.find((s) => s.type === "hero").props.headline = headline;
    const saved = await good("PUT", "/api/pages/home", { _rev: page._rev, draftSections });
    assert.doesNotMatch((await html("/")).text, new RegExp(headline), "draft leaked to the live page");
    assert.doesNotMatch((await html("/?sektor_preview=1")).text, new RegExp(headline), "draft leaked to a signed-out visitor");
    assert.match((await html("/?sektor_preview=1", { Cookie: cookie })).text, new RegExp(headline));
    const stale = await call("PUT", "/api/pages/home", { _rev: page._rev, title: "Stale" });
    assert.equal(stale.status, 409); assert.equal(stale.error.code, "REV_CONFLICT");
    await good("POST", "/api/pages/home/publish", { _rev: saved._rev });
    assert.match((await html("/")).text, new RegExp(headline));
    await good("POST", `/api/pages/home/revisions/${originalRev}/restore`, { publish: true });
    const back = (await html("/")).text;
    assert.match(back, /Your whole site in one Worker/); assert.doesNotMatch(back, new RegExp(headline));
  });
  await check("publish is refused when the policy fails, and markup in content is escaped", async () => {
    const page = await good("GET", "/api/pages/about");
    const bad = structuredClone(page.draftSections);
    bad[1].id = bad[0].id;
    const r = await call("PUT", "/api/pages/about", { _rev: page._rev, draftSections: bad });
    if (r.json.ok) assert.equal((await call("POST", "/api/pages/about/publish", { _rev: r.data._rev })).error.code, "POLICY_BLOCKED");
    const now = await good("GET", "/api/pages/about");
    const xss = structuredClone(page.draftSections);
    xss[0].props.title = `<img src=x onerror=alert(1)>`;
    xss[0].props.body = `<script>alert(1)</script> [x](javascript:alert(1))`;
    await good("PUT", "/api/pages/about", { _rev: now._rev, draftSections: xss });
    const { text } = await html("/about?sektor_preview=1", { Cookie: cookie });
    assert.ok(!text.includes("<img src=x onerror")); assert.ok(!text.includes("<script>alert(1)")); assert.ok(!/href="javascript:/i.test(text));
    const after = await good("GET", "/api/pages/about");
    await good("PUT", "/api/pages/about", { _rev: after._rev, draftSections: page.draftSections });
  });
  await check("unknown pages 404; markdown and llms.txt are served", async () => {
    assert.equal((await html("/no-such-page")).status, 404);
    assert.equal((await call("GET", "/api/nope")).status, 404);
    const md = await html("/api/public/pages/home", { Accept: "text/markdown" });
    assert.match(md.res.headers.get("content-type"), /text\/markdown/); assert.match(md.text, /^# /m); assert.doesNotMatch(md.text, /<\w+|\{\{/);
    const llms = await html("/llms.txt"); assert.equal(llms.status, 200); assert.match(llms.text, /^# /);
    assert.equal((await html("/llms-full.txt")).status, 200);
  });

  console.log("Media");
  await check("upload, dimensions, byte-exact read, dedupe, usage and traversal", async () => {
    const png = makePng(320, 200);
    const form = new FormData();
    form.append("file", new Blob([png], { type: "image/png" }), "gradient.png"); form.append("alt", "Blue gradient");
    const { asset, deduped } = await good("POST", "/api/media", form);
    assert.equal(deduped, false); assert.equal(asset.width, 320); assert.equal(asset.height, 200);
    assert.equal(asset.contentHash, createHash("sha256").update(png).digest("hex"));
    const got = await fetch(base + asset.url);
    assert.equal(got.headers.get("content-type"), "image/png"); assert.equal(got.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(Buffer.from(await got.arrayBuffer()), png);
    const again = await good("POST", "/api/media", png, { headers: { "Content-Type": "image/png", "X-Filename": "copy.png" } });
    assert.equal(again.deduped, true); assert.equal(again.asset.id, asset.id);
    const page = await good("GET", "/api/pages/home");
    const draftSections = structuredClone(page.draftSections);
    draftSections[0].props.image = { assetId: asset.id, url: asset.url, alt: "Blue gradient", width: 320, height: 200, focalX: 0.5, focalY: 0.5 };
    await good("PUT", "/api/pages/home", { _rev: page._rev, draftSections });
    assert.ok((await good("GET", "/api/media")).assets.find((a) => a.id === asset.id).usedIn.includes("home"));
    const del = await call("DELETE", `/api/media/${asset.id}`); assert.equal(del.status, 409);
    for (const p of ["/media/..%2f..%2fsecret", "/media/%2e%2e%2fx", "/media/nope.png", "/media/a/b.png"]) assert.ok([400, 404].includes((await fetch(base + p)).status), p);
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>alert(1)</script></svg>`);
    assert.equal((await call("POST", "/api/media", svg, { headers: { "Content-Type": "image/svg+xml", "X-Filename": "x.svg" } })).json.ok, false);
    assert.equal((await call("POST", "/api/media", Buffer.from("<html>"), { headers: { "Content-Type": "image/png", "X-Filename": "x.png" } })).json.ok, false);
    await good("POST", `/api/pages/home/revisions/${originalRev}/restore`, { publish: true });
  });

  console.log("Modules");
  await check("a custom module gets working records at once", async () => {
    const mod = await good("POST", "/api/modules", { slug: "catalogue", label: "Catalogue", icon: "Package", fields: [
      { key: "sku", label: "SKU", type: "text", required: true }, { key: "price", label: "Price", type: "number", min: 0 }, { key: "inStock", label: "In stock", type: "boolean" }] });
    assert.equal(mod.builtIn, false); assert.equal(mod.group, "custom");
    const rec = await good("POST", "/api/modules/catalogue/records", { data: { sku: "KR-001", price: 120000, inStock: true } });
    const list = await good("GET", "/api/modules/catalogue/records");
    assert.equal(list.total, 1); assert.deepEqual(list.records[0].data, { sku: "KR-001", price: 120000, inStock: true });
    assert.equal((await call("POST", "/api/modules/catalogue/records", { data: { price: "free" } })).status, 422);
    const upd = await good("PUT", `/api/modules/catalogue/records/${rec.id}`, { _rev: rec._rev, data: { ...rec.data, price: 99000 } });
    assert.equal(upd.data.price, 99000);
    assert.equal((await good("GET", "/api/modules")).filter((m) => m.builtIn).length, 6);
    assert.equal((await call("DELETE", "/api/modules/pages")).json.ok, false);
  });
  await check("theme contrast gate and facts cascade", async () => {
    const theme = await good("GET", "/api/settings/theme");
    const r = await call("PUT", "/api/settings/theme", { _rev: theme._rev, tokens: { ...theme.tokens, ink: theme.tokens.canvas } });
    assert.equal(r.status, 422); assert.equal(r.error.code, "CONTRAST_BLOCKED");
    const set = (value) => good("PUT", "/api/settings/facts", { facts: [{ key: "version", label: "Version", type: "text", value }] });
    const out = await set("2.0.1-smoke"); assert.ok(out.affectedPages.includes("home"));
    assert.match((await html("/")).text, /2\.0\.1-smoke/); await set("2.0");
  });

  console.log("MCP");
  let token;
  const rpc = async (method, params, headers = {}) => {
    const r = await fetch(`${base}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}`, ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const tool = async (name, args) => {
    const r = await rpc("tools/call", { name, arguments: args });
    assert.ok(r.json?.result && !r.json.result.isError, `${name} → ${JSON.stringify(r.json).slice(0, 600)}`);
    return r.json.result.structuredContent;
  };
  await check("tokens are scoped", async () => {
    token = "sk_live_bogus"; assert.equal((await rpc("tools/list")).status, 401);
    token = (await good("POST", "/api/tokens", { name: "Admin only", scopes: ["admin:write"] })).token;
    assert.equal((await rpc("tools/list")).status, 403);
    assert.equal((await call("GET", "/api/settings/users", undefined, { auth: false, headers: { Authorization: `Bearer ${token}` } })).json.ok, false);
    token = (await good("POST", "/api/tokens", { name: "Agent", scopes: ["mcp:tools:sektor"] })).token;
    assert.match(token, /^sk_live_/);
    assert.equal((await call("PUT", "/api/settings/facts", { facts: [] }, { auth: false, headers: { Authorization: `Bearer ${token}` } })).json.ok, false);
    assert.ok(!JSON.stringify(await good("GET", "/api/tokens")).includes(token));
  });
  let briefTokens = 0;
  await check("exactly five tools; the brief fits its budget", async () => {
    assert.ok((await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "1" } })).json.result.serverInfo);
    const { tools } = (await rpc("tools/list")).json.result;
    assert.deepEqual(tools.map((t) => t.name), ["site_brief", "cms_read", "cms_patch", "cms_verify", "cms_memory"]);
    const r = await rpc("tools/call", { name: "site_brief", arguments: {} });
    const text = r.json.result.content[0].text;
    briefTokens = (await good("GET", "/api/agents/overview")).briefTokens;
    assert.ok(briefTokens > 0 && briefTokens <= 380, `brief ${briefTokens}`); assert.ok(text.length / 4 <= 480, `payload ${text.length} chars`);
  });
  await check("dry run, commit, live verify and rollback", async () => {
    const before = await good("GET", "/api/pages/home");
    const ops = [{ op: "replace", path: "/sections/0/props/headline", value: "Edited by an agent" }];
    const dry = await tool("cms_patch", { mode: "page", slug: "home", _rev: before._rev, ops, dryRun: true });
    assert.equal(dry.committed, false); assert.ok(dry.changes.length >= 1); assert.equal(typeof dry.scoreDelta, "number");
    assert.equal((await good("GET", "/api/pages/home"))._rev, before._rev);
    const real = await tool("cms_patch", { mode: "page", slug: "home", _rev: before._rev, ops, publish: true });
    assert.ok(real.snapshotId); assert.match((await html("/")).text, /Edited by an agent/);
    assert.equal(typeof (await tool("cms_verify", { scope: "site" })), "object");
    await tool("cms_memory", { action: "flight_rollback", id: real.snapshotId });
    assert.deepEqual((await good("GET", "/api/pages/home")).draftSections, before.draftSections);
    assert.match((await html("/")).text, /Your whole site in one Worker/);
    const evil = await rpc("tools/call", { name: "cms_patch", arguments: { mode: "page", slug: "home", _rev: 999, ops: [{ op: "add", path: "/__proto__/x", value: 1 }] } });
    assert.ok(evil.json.error || evil.json.result.isError);
  });
  await check("branches: edit, preview link, merge", async () => {
    await tool("cms_memory", { action: "branch_create", key: "spring", value: "Spring copy", pages: ["pricing"] });
    const p = await good("GET", "/api/pages/pricing");
    await tool("cms_patch", { mode: "page", slug: "pricing", _rev: p._rev, branch: "spring", ops: [{ op: "replace", path: "/sections/0/props/headline", value: "Branch headline" }] });
    const b = (await good("GET", "/api/agents/branches")).find((x) => x.slug === "spring");
    const url = new URL(b.previewUrls[0], base);
    const shown = await html(url.pathname + url.search);
    assert.match(shown.text, /Branch headline/); assert.match(shown.res.headers.get("x-robots-tag") ?? "", /noindex/);
    url.searchParams.set("sig", "0".repeat(64));
    assert.doesNotMatch((await html(url.pathname + url.search)).text, /Branch headline/);
    assert.doesNotMatch((await html("/pricing")).text, /Branch headline/);
    await good("POST", "/api/agents/branches/spring/merge", {});
    assert.equal((await good("GET", "/api/pages/pricing")).draftSections[0].props.headline, "Branch headline");
  });

  await check("a conflicting merge is refused, then resolved by strategy", async () => {
    const heading = async () => (await good("GET", "/api/pages/about")).draftSections[0].props.title;
    await good("POST", "/api/agents/branches", { slug: "clash", label: "Clash", pages: ["about"] });
    const p = await good("GET", "/api/pages/about");
    const ops = (value) => [{ op: "replace", path: "/sections/0/props/title", value }];
    await tool("cms_patch", { mode: "page", slug: "about", _rev: p._rev, branch: "clash", ops: ops("From the branch") });
    await tool("cms_patch", { mode: "page", slug: "about", _rev: p._rev, ops: ops("From main") });
    const refused = await call("POST", "/api/agents/branches/clash/merge", {});
    assert.equal(refused.status, 409); assert.equal(refused.error.code, "MERGE_CONFLICT"); assert.ok(refused.error.details.length >= 1);
    assert.equal(await heading(), "From main");
    await good("POST", "/api/agents/branches/clash/merge", { strategy: "theirs" });
    assert.equal(await heading(), "From the branch");
  });
  await check("every sample snapshot rolls back or refuses cleanly", async () => {
    for (const snap of (await good("GET", "/api/agents/snapshots")).filter((s) => !s.rolledBackAt)) {
      const r = await call("POST", `/api/agents/rollback/${snap.id}`);
      assert.ok(r.json.ok || [409, 422].includes(r.status), `${snap.label} → ${r.status}`);
    }
    for (const path of ["/", "/pricing", "/about", "/blog"]) assert.equal((await html(path)).status, 200, path);
  });

  console.log("Sentinel");
  const beacon = (body) => fetch(`${base}/_sektor/telemetry`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify(body) });
  await check("bot noise raises nothing; a real 500 raises one alert", async () => {
    for (const path of ["/@id/__vite-browser-external:import.meta.glob", "/:n", "/wp-login.php", "/.env", "/%3cscript%3e", "/a;b"])
      for (const kind of ["http_404", "http_500"]) assert.equal((await beacon({ kind, path })).status, 202);
    assert.deepEqual((await good("GET", "/api/dashboard/overview")).alerts, []);
    await beacon({ kind: "http_500", path: "/pricing" });
    const { alerts } = await good("GET", "/api/dashboard/overview");
    assert.equal(alerts.length, 1); assert.equal(alerts[0].kind, "http_500"); assert.equal(alerts[0].path, "/pricing"); assert.ok(alerts[0].brief.length / 4 <= 250);
    await good("POST", `/api/agents/sentinel/${alerts[0].id}/resolve`);
    assert.deepEqual((await good("GET", "/api/dashboard/overview")).alerts, []);
  });
  await check("dashboard series are complete", async () => {
    const d = await good("GET", "/api/dashboard/overview");
    assert.equal(d.series.length, 14); assert.ok(d.healthScore > 0 && d.healthScore <= 100); assert.ok(d.series.every((p) => p.views > 0)); assert.ok(d.tokenComparison.length >= 3);
  });

  console.log("CLI");
  const cli = (...args) => execFileSync("node", [join(root, "packages/cli/dist/sektor.mjs"), ...args], { cwd: root, encoding: "utf8" });
  await check("validate and doctor exit 0", () => { cli("validate"); cli("doctor", "--url", base); });
  await check("no unexpected server errors were logged", () => {
    const bad = log().split("\n").filter((l) => /\b5\d\d\b.*(Internal|Error)|Uncaught|SqliteError|D1_ERROR/i.test(l));
    assert.deepEqual(bad, []);
  });
  console.log(`\n${passed} checks passed. Brief: ${briefTokens} tokens.`);
});
