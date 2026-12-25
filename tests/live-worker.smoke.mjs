// Gate 1 (build purity, core boundary) and Gate 2 (backend UX, 19 Sectors, stock, webhooks, templates, themes, i18n)
// against the real built Worker (Sektor v2.4.0).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
    assert.equal(r.json.ok, true, `${args[0]} ${args[1]} -> ${r.status} ${JSON.stringify(r.json).slice(0, 600)}`);
    return r.data;
  };
  const html = async (path, headers) => {
    const r = await fetch(base + path, { headers });
    return { status: r.status, text: await r.text(), res: r };
  };

  console.log("Gate 1 — Bundle, config & cleanliness");
  await check("wrangler.jsonc is the only Wrangler config, adapter is 14.x, reference folders gitignored", () => {
    const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: root, encoding: "utf8" })
      .split(/\r?\n/)
      .filter((f) => /wrangler\.(toml|json|jsonc)$/.test(f) && existsSync(join(root, f)));
    assert.deepEqual(files, ["apps/sektor/wrangler.jsonc"]);
    assert.match(JSON.parse(readFileSync(join(root, "apps/sektor/package.json"), "utf8")).dependencies["@astrojs/cloudflare"], /^14\.\d+\.\d+$/);
    const tracked = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" });
    assert.doesNotMatch(tracked, /sektor-landing-design|sektor-v05-admin-handoff/);
    const gitignore = readFileSync(join(root, ".gitignore"), "utf8");
    assert.match(gitignore, /sektor-landing-design/);
    assert.match(gitignore, /sektor-v05-admin-handoff/);
  });

  await check("public pages load 0 KB of React, Recharts, AdminPanel, or admin code", async () => {
    const seen = new Set();
    const visit = (url) => {
      if (seen.has(url)) return;
      seen.add(url);
      const file = join(root, "apps/sektor/dist/client", url);
      const code = readFileSync(file, "utf8");
      assert.doesNotMatch(code, /recharts|react-dom|react\/jsx-runtime|LeadFormsAdminPanel|AdminApp|data-testid|\/api\/modules|gsap|ScrollTrigger|OperatorWorkspace|LiveFollowStage|OperatorDrawer/i, `${url} contains admin code`);
      for (const m of code.matchAll(/["'](?:\.\/|\/_astro\/)([\w.-]+\.js)["']/g)) visit(`/_astro/${m[1]}`);
    };
    for (const path of ["/", "/operator", "/sectors", "/architecture", "/docs", "/blog"]) {
      const { text } = await html(path);
      assert.doesNotMatch(text, /astro-island/, `${path} hydrates an island`);
      assert.doesNotMatch(text, /\{\{facts\./, `${path} leaked unresolved fact token`);
      for (const m of text.matchAll(/(?:src|href|component-url)="(\/_astro\/[^"]+\.js)"/g)) visit(m[1]);
    }
    assert.ok(readdirSync(join(root, "apps/sektor/dist/client/_astro")).length > 0);
  });

  await check("zero prohibited references in tracked files", () => {
    let found = "";
    const needle = ["modu", "skill"].join("");
    try {
      found = execFileSync("git", ["grep", "-i", needle], { cwd: root, encoding: "utf8" });
    } catch {
      found = "";
    }
    assert.equal(found.trim(), "", `Unexpected match:\n${found}`);
  });

  await check("core boundary: every sektor.core-files.json path exists, props.ts exports intact, PBKDF2 25000, MIT OR Apache-2.0", () => {
    const manifest = JSON.parse(readFileSync(join(root, "sektor.core-files.json"), "utf8"));
    assert.equal(manifest.version, "2.4.0");
    for (const entry of [...manifest.corePaths, ...manifest.siteOwnedPaths]) {
      assert.ok(existsSync(join(root, entry.replace(/\/\*\*$/, ""))), `missing ${entry}`);
    }
    const props = readFileSync(join(root, "apps/sektor/src/components/props.ts"), "utf8");
    for (const name of ["isRecord", "str", "list", "records", "hex", "resolveFactsText", "resolveLogoUrl", "link", "media", "focal", "rootAttrs", "textHook", "humanize", "formatDate"]) {
      assert.match(props, new RegExp(`export (?:const|function) ${name}\\b`), `props.ts lost ${name}`);
    }
    assert.match(readFileSync(join(root, "apps/sektor/wrangler.jsonc"), "utf8"), /"SEKTOR_PBKDF2_ITERS":\s*"25000"/);
    for (const pkg of ["package.json", "apps/sektor/package.json", "packages/core/package.json", "packages/cli/package.json"]) {
      const json = JSON.parse(readFileSync(join(root, pkg), "utf8"));
      assert.equal(json.license, "MIT OR Apache-2.0", pkg);
      assert.equal(json.version, "2.4.0", pkg);
    }
    execFileSync("node", [join(root, "scripts/hash-registry.mjs"), "--check"], { cwd: root });
  });

  console.log("Gate 2 — Health, Auth & RBAC");
  await check("GET /api/health returns 200 with v2.4.0 and PBKDF2 25000", async () => {
    const h = await good("GET", "/api/health", undefined, { auth: false });
    assert.equal(h.ok, true);
    assert.equal(h.version, "2.4.0");
    assert.equal(h.db, "ok");
    assert.equal(h.pbkdf2Iters, 25000);
    assert.ok(Array.isArray(h.installedSectors));
  });

  await check("fresh install needs setup; API is closed", async () => {
    assert.equal((await good("GET", "/api/auth/status")).needsSetup, true);
    for (const path of ["/api/pages", "/api/media", "/api/dashboard/overview", "/api/settings/users", "/api/tokens", "/api/versions/status"]) {
      assert.equal((await call("GET", path)).status, 401, path);
    }
  });

  await check("setup works once, then is closed", async () => {
    const r = await call("POST", "/api/auth/setup", { email, password, name: "Owner" });
    assert.equal(r.json.ok, true, JSON.stringify(r.json));
    assert.equal(r.data.role, "owner");
    assert.equal((await call("POST", "/api/auth/setup", { email: "x@example.test", password, name: "X" }, { auth: false })).json.ok, false);
    assert.equal((await good("GET", "/api/auth/status")).needsSetup, false);
  });

  await check("login sets HttpOnly SameSite cookie fast at 25000 PBKDF2 iters", async () => {
    assert.equal((await call("POST", "/api/auth/login", { email, password: "wrong password" }, { auth: false })).status, 401);
    const t = performance.now();
    const r = await call("POST", "/api/auth/login", { email, password }, { auth: false });
    const ms = performance.now() - t;
    assert.equal(r.status, 200);
    const set = r.res.headers.get("set-cookie");
    assert.match(set, /HttpOnly/i);
    assert.match(set, /SameSite=Lax/i);
    assert.ok(ms < 1500, `login took ${ms} ms`);
    cookie = set.split(";")[0];
    assert.equal((await call("GET", "/api/pages")).status, 200);
    assert.ok(!JSON.stringify(r.json).match(/hash|salt/i));
    console.log(`       (PBKDF2 login measured: ${Math.round(ms)} ms)`);
  });

  await check("cross-origin and origin-less cookie mutations are refused", async () => {
    for (const Origin of ["https://evil.example", "null", ""]) {
      const r = await call("PUT", "/api/settings/facts", { facts: [] }, { headers: { Origin } });
      assert.equal(r.status, 403, `Origin ${Origin}`);
      assert.equal(r.error.code, "CSRF");
    }
  });

  await check("RBAC: viewer is read-only, editor edits content/sectors but gets 403 on owner-only ops, brute-force locks", async () => {
    await good("POST", "/api/settings/users", { email: "viewer@example.test", password, name: "Viewer", role: "viewer" });
    await good("POST", "/api/settings/users", { email: "editor@example.test", password, name: "Editor", role: "editor" });

    const v = await call("POST", "/api/auth/login", { email: "viewer@example.test", password }, { auth: false });
    const vc = v.res.headers.get("set-cookie").split(";")[0];
    assert.equal((await call("GET", "/api/pages", undefined, { auth: false, headers: { Cookie: vc } })).status, 200);
    assert.equal((await call("POST", "/api/blog", {}, { auth: false, headers: { Cookie: vc } })).status, 403);
    assert.equal((await call("POST", "/api/sectors/install/testimonials", {}, { auth: false, headers: { Cookie: vc } })).status, 403);
    assert.equal((await call("GET", "/api/settings/users", undefined, { auth: false, headers: { Cookie: vc } })).status, 403);

    const e = await call("POST", "/api/auth/login", { email: "editor@example.test", password }, { auth: false });
    const ec = e.res.headers.get("set-cookie").split(";")[0];
    assert.equal((await call("GET", "/api/pages", undefined, { auth: false, headers: { Cookie: ec } })).status, 200);
    // Editor CAN install a sector and write records
    const edInstall = await call("POST", "/api/sectors/install/faq-builder", {}, { auth: false, headers: { Cookie: ec } });
    assert.ok([200, 201].includes(edInstall.status), `editor install status ${edInstall.status}`);
    // Editor CANNOT purge, create backups, upgrade, revert, update updater config, or manage users/tokens
    assert.equal((await call("DELETE", "/api/sectors/install/faq-builder?purge=1", undefined, { auth: false, headers: { Cookie: ec } })).status, 403);
    assert.equal((await call("POST", "/api/versions/backups", {}, { auth: false, headers: { Cookie: ec } })).status, 403);
    assert.equal((await call("POST", "/api/versions/upgrade", {}, { auth: false, headers: { Cookie: ec } })).status, 403);
    assert.equal((await call("POST", "/api/versions/revert", { backupId: "aaaaaaaa" }, { auth: false, headers: { Cookie: ec } })).status, 403);
    assert.equal((await call("PUT", "/api/versions/config", { channel: "beta" }, { auth: false, headers: { Cookie: ec } })).status, 403);
    assert.equal((await call("GET", "/api/settings/users", undefined, { auth: false, headers: { Cookie: ec } })).status, 403);
    assert.equal((await call("GET", "/api/tokens", undefined, { auth: false, headers: { Cookie: ec } })).status, 403);
    // Soft uninstall faq-builder via editor works
    assert.equal((await call("DELETE", "/api/sectors/install/faq-builder", undefined, { auth: false, headers: { Cookie: ec } })).status, 200);

    let last = 0;
    for (let i = 0; i < 10; i++) {
      last = (await call("POST", "/api/auth/login", { email: "viewer@example.test", password: "nope nope nope" }, { auth: false })).status;
    }
    assert.equal(last, 429);
  });

  console.log("Pages, Media & Custom Modules");
  let originalRev;
  await check("publishing a headline changes SSR page; restoring reverts it", async () => {
    const first = await html("/");
    assert.equal(first.status, 200);
    assert.match(first.text, /Your whole site, one Worker\./);
    assert.equal(first.res.headers.get("x-frame-options"), "SAMEORIGIN");
    const page = await good("GET", "/api/pages/home");
    originalRev = (await good("GET", "/api/pages/home/revisions"))[0].rev;
    const headline = `Smoke headline ${Date.now()}`;
    const draftSections = structuredClone(page.draftSections);
    draftSections.find((s) => s.type === "hero-core").props.headline = headline;
    const saved = await good("PUT", "/api/pages/home", { _rev: page._rev, draftSections });
    assert.doesNotMatch((await html("/")).text, new RegExp(headline), "draft leaked to live page");
    assert.doesNotMatch((await html("/?sektor_preview=1")).text, new RegExp(headline), "draft leaked to signed-out visitor");
    assert.match((await html("/?sektor_preview=1", { Cookie: cookie })).text, new RegExp(headline));
    const stale = await call("PUT", "/api/pages/home", { _rev: page._rev, title: "Stale" });
    assert.equal(stale.status, 409);
    assert.equal(stale.error.code, "REV_CONFLICT");
    await good("POST", "/api/pages/home/publish", { _rev: saved._rev });
    assert.match((await html("/")).text, new RegExp(headline));
    await good("POST", `/api/pages/home/revisions/${originalRev}/restore`, { publish: true });
    const back = (await html("/")).text;
    assert.match(back, /Your whole site, one Worker\./);
    assert.doesNotMatch(back, new RegExp(headline));
  });

  await check("publish refused when policy fails, and markup in content is escaped", async () => {
    const page = await good("GET", "/api/pages/architecture");
    const bad = structuredClone(page.draftSections);
    bad[1].id = bad[0].id;
    const r = await call("PUT", "/api/pages/architecture", { _rev: page._rev, draftSections: bad });
    if (r.json.ok) assert.equal((await call("POST", "/api/pages/architecture/publish", { _rev: r.data._rev })).error.code, "POLICY_BLOCKED");
    const current = await good("GET", "/api/pages/architecture");
    const xss = structuredClone(page.draftSections);
    const md = xss.findIndex((section) => section.type === "rich-markdown");
    xss[md].props.title = `<img src=x onerror=alert(1)>`;
    xss[md].props.body = `<script>alert(1)</script> [x](javascript:alert(1))`;
    await good("PUT", "/api/pages/architecture", { _rev: current._rev, draftSections: xss });
    const { text } = await html("/architecture?sektor_preview=1", { Cookie: cookie });
    assert.ok(!text.includes("<img src=x onerror"));
    assert.ok(!text.includes("<script>alert(1)"));
    assert.ok(!/href="javascript:/i.test(text));
    const after = await good("GET", "/api/pages/architecture");
    await good("PUT", "/api/pages/architecture", { _rev: after._rev, draftSections: page.draftSections });
  });

  await check("unknown pages 404; markdown and llms.txt are served", async () => {
    assert.equal((await html("/no-such-page")).status, 404);
    assert.equal((await call("GET", "/api/nope")).status, 404);
    const md = await html("/api/public/pages/home", { Accept: "text/markdown" });
    assert.match(md.res.headers.get("content-type"), /text\/markdown/);
    assert.match(md.text, /^# /m);
    assert.doesNotMatch(md.text, /<\w+|\{\{/);
    assert.equal((await html("/llms.txt")).status, 200);
    assert.equal((await html("/llms-full.txt")).status, 200);
  });

  await check("media upload, dimensions, byte-exact read, dedupe, usage and traversal", async () => {
    const png = makePng(320, 200);
    const form = new FormData();
    form.append("file", new Blob([png], { type: "image/png" }), "gradient.png");
    form.append("alt", "Blue gradient");
    const { asset, deduped } = await good("POST", "/api/media", form);
    assert.equal(deduped, false);
    assert.equal(asset.width, 320);
    assert.equal(asset.height, 200);
    assert.equal(asset.contentHash, createHash("sha256").update(png).digest("hex"));
    const got = await fetch(base + asset.url);
    assert.equal(got.headers.get("content-type"), "image/png");
    assert.equal(got.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(Buffer.from(await got.arrayBuffer()), png);
    const again = await good("POST", "/api/media", png, { headers: { "Content-Type": "image/png", "X-Filename": "copy.png" } });
    assert.equal(again.deduped, true);
    assert.equal(again.asset.id, asset.id);
    const page = await good("GET", "/api/pages/home");
    const draftSections = structuredClone(page.draftSections);
    draftSections[0].props.image = { assetId: asset.id, url: asset.url, alt: "Blue gradient", width: 320, height: 200, focalX: 0.5, focalY: 0.5 };
    await good("PUT", "/api/pages/home", { _rev: page._rev, draftSections });
    assert.ok((await good("GET", "/api/media")).assets.find((a) => a.id === asset.id).usedIn.includes("home"));
    assert.equal((await call("DELETE", `/api/media/${asset.id}`)).status, 409);
    for (const p of ["/media/..%2f..%2fsecret", "/media/%2e%2e%2fx", "/media/nope.png", "/media/a/b.png"]) {
      assert.ok([400, 404].includes((await fetch(base + p)).status), p);
    }
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>alert(1)</script></svg>`);
    assert.equal((await call("POST", "/api/media", svg, { headers: { "Content-Type": "image/svg+xml", "X-Filename": "x.svg" } })).json.ok, false);
    assert.equal((await call("POST", "/api/media", Buffer.from("<html>"), { headers: { "Content-Type": "image/png", "X-Filename": "x.png" } })).json.ok, false);
    await good("POST", `/api/pages/home/revisions/${originalRev}/restore`, { publish: true });
  });

  await check("custom module works and built-ins cannot be deleted", async () => {
    const mod = await good("POST", "/api/modules", {
      slug: "catalogue", label: "Catalogue", icon: "Package",
      fields: [
        { key: "sku", label: "SKU", type: "text", required: true },
        { key: "price", label: "Price", type: "number", min: 0 },
        { key: "inStock", label: "In stock", type: "boolean" },
      ],
    });
    assert.equal(mod.builtIn, false);
    const rec = await good("POST", "/api/modules/catalogue/records", { data: { sku: "KR-001", price: 120000, inStock: true } });
    assert.equal((await good("GET", "/api/modules/catalogue/records")).total, 1);
    assert.equal((await call("POST", "/api/modules/catalogue/records", { data: { price: "free" } })).status, 422);
    const upd = await good("PUT", `/api/modules/catalogue/records/${rec.id}`, { _rev: rec._rev, data: { ...rec.data, price: 99000 } });
    assert.equal(upd.data.price, 99000);
    assert.equal((await call("DELETE", "/api/modules/pages")).json.ok, false);
  });

  console.log("Sectors (Tier 1 Runtime & Tier 2 Code)");
  await check("Tier 1 product-catalogue: registry, detail, install, SKU CRUD, public API, soft uninstall & lossless reinstall", async () => {
    const reg = await good("GET", "/api/sectors/registry");
    assert.equal(reg.sectors.length, 19);
    const detail = await good("GET", "/api/sectors/registry/product-catalogue");
    assert.equal(detail.tier, "runtime");
    assert.equal(detail.installed, false);
    assert.equal((await call("GET", "/api/public/sectors/product-catalogue", undefined, { auth: false })).status, 404);

    const inst = await good("POST", "/api/sectors/install/product-catalogue", { pinned: true });
    assert.equal(inst.slug, "product-catalogue");
    assert.equal(inst.enabled, true);

    const sku = await good("POST", "/api/modules/product-catalogue/records", {
      data: { sku: "KAI-205-55R16", name: "Touring Pro", category: "Tyres", price: 1250000, featured: true },
      status: "published",
    });
    assert.equal(sku.data.sku, "KAI-205-55R16");

    const pub = await good("GET", "/api/public/sectors/product-catalogue", undefined, { auth: false });
    assert.equal(pub.installed, true);
    assert.equal(pub.records.length, 1);
    assert.equal(pub.records[0].data.sku, "KAI-205-55R16");

    // Soft uninstall preserves records, hides public API
    const uninst = await good("DELETE", "/api/sectors/install/product-catalogue");
    assert.equal(uninst.uninstalled, true);
    assert.equal(uninst.purged, false);
    assert.equal((await call("GET", "/api/public/sectors/product-catalogue", undefined, { auth: false })).status, 404);

    // Reinstall restores access with existing SKU intact!
    const reinst = await good("POST", "/api/sectors/install/product-catalogue", { pinned: true });
    assert.equal(reinst.recordCount, 1);
    const pub2 = await good("GET", "/api/public/sectors/product-catalogue", undefined, { auth: false });
    assert.equal(pub2.records.length, 1);
    assert.equal(pub2.records[0].data.sku, "KAI-205-55R16");
  });

  await check("Tier 2 lead-forms: 404 before install, submit 201, honeypot 400, SSRF webhook 400, status PATCH, 404 after uninstall", async () => {
    // 404 before install
    assert.equal(
      (await call("POST", "/api/sectors/lead-forms/submit", { name: "Ada", email: "ada@example.test", message: "Quote please" }, { auth: false })).status,
      404,
    );

    const inst = await good("POST", "/api/sectors/install/lead-forms", { pinned: true });
    assert.equal(inst.tier, "code");

    // Valid submit -> 201
    const sub = await call("POST", "/api/sectors/lead-forms/submit", {
      name: "Budi Santoso",
      email: "budi@kairos.test",
      company: "PT Kairos",
      subject: "Bulk quote",
      message: "Need 40 tires for fleet.",
      sourcePath: "/contact",
    }, { auth: false });
    assert.equal(sub.status, 201);
    assert.equal(sub.data.status, "new");

    // Honeypot filled -> 400
    const spam = await call("POST", "/api/sectors/lead-forms/submit", {
      name: "Bot", email: "bot@spam.test", message: "Buy cheap", website: "http://spam.test",
    }, { auth: false });
    assert.equal(spam.status, 400);

    // SSRF webhook URLs rejected -> 400
    for (const badUrl of ["http://127.0.0.1/hook", "https://169.254.169.254/latest/meta-data", "https://localhost:8080/x", "https://10.0.0.1/hook", "https://192.168.1.1/hook", "http://example.com/non-https"]) {
      const w = await call("PATCH", "/api/sectors/install/lead-forms", { config: { webhookUrl: badUrl } });
      assert.equal(w.status, 400, `SSRF URL should fail: ${badUrl}`);
    }

    // Status update -> replied
    const upd = await good("PATCH", `/api/sectors/lead-forms/submissions/${sub.data.id}`, { status: "replied" });
    assert.equal(upd.data.leadStatus, "replied");

    // Uninstall -> 404 again
    await good("DELETE", "/api/sectors/install/lead-forms");
    assert.equal(
      (await call("POST", "/api/sectors/lead-forms/submit", { name: "Ada", email: "ada@example.test", message: "Quote" }, { auth: false })).status,
      404,
    );
  });

  console.log("Themes, Auto-Updater, R2 Backups & Atomic Revert");
  await check("versions status reports mock update, encrypted config hides secrets, backup/download/SHA-256, upgrade & atomic revert preserve owner session", async () => {
    const status = await good("GET", "/api/versions/status");
    assert.equal(status.currentVersion, "2.4.0");
    assert.equal(status.latestVersion, "2.5.0");
    assert.equal(status.updateAvailable, true);
    assert.equal(status.pbkdf2Iters, 25000);

    // Save GitHub token -> never returned plaintext
    const secretTok = "ghp_super_secret_token_value_12345";
    const cfg = await good("PUT", "/api/versions/config", { githubRepo: "16JoeTheCoder/Sektor", githubToken: secretTok });
    assert.equal(cfg.githubConfigured, true);
    assert.ok(!JSON.stringify(cfg).includes(secretTok), "GitHub token leaked in config response!");
    const statusAfterCfg = await good("GET", "/api/versions/status");
    assert.ok(!JSON.stringify(statusAfterCfg).includes(secretTok), "GitHub token leaked in versions status!");
    // Clear token so upgrade returns clean manual_required without external network call
    await good("PUT", "/api/versions/config", { githubRepo: "", githubToken: "" });

    // Create R2 backup + download + verify SHA-256
    const bkp = await good("POST", "/api/versions/backups", { trigger: "manual" });
    assert.ok(bkp.id && bkp.sha256.length === 64 && bkp.bytes > 100);
    const dlRes = await call("GET", `/api/versions/backups/${bkp.id}/download`, undefined, { raw: true });
    assert.equal(dlRes.status, 200);
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    assert.equal(createHash("sha256").update(dlBuf).digest("hex"), bkp.sha256);
    const bundle = JSON.parse(dlBuf.toString("utf8"));
    assert.equal(bundle.schemaVersion, 1);
    assert.equal(bundle.tables.sektor_users, undefined);
    assert.equal(bundle.tables.sektor_sessions, undefined);

    // Strict backup ID validation rejects traversal
    assert.equal((await call("GET", "/api/versions/backups/bad..id/download")).status, 400);

    // Upgrade -> creates pre-upgrade backup + compat check + manual_required
    const job = await good("POST", "/api/versions/upgrade", { targetVersion: "2.5.0" });
    assert.equal(job.status, "manual_required");
    assert.ok(job.backupId);
    assert.match(job.manualCommand ?? "", /sektor upgrade/);
    const polled = await good("GET", `/api/versions/jobs/${job.id}`);
    assert.equal(polled.id, job.id);

    // Mutate home page and publish, then revert to bkp.id -> content restored AND owner stays logged in!
    const homeBefore = await good("GET", "/api/pages/home");
    const mutatedSections = structuredClone(homeBefore.draftSections);
    mutatedSections[0].props.headline = "Mutated before atomic revert";
    const mutSaved = await good("PUT", "/api/pages/home", { _rev: homeBefore._rev, draftSections: mutatedSections });
    await good("POST", "/api/pages/home/publish", { _rev: mutSaved._rev });
    assert.match((await html("/")).text, /Mutated before atomic revert/);

    const rev = await good("POST", "/api/versions/revert", { backupId: bkp.id });
    assert.equal(rev.reverted, true);
    assert.equal(rev.restoredBackupId, bkp.id);
    assert.ok(rev.preRevertBackupId && rev.preRevertBackupId !== bkp.id);
    assert.match(rev.rollbackCommand ?? "", /wrangler rollback/);

    // Verify content restored AND owner session still 200!
    assert.match((await html("/")).text, /Your whole site, one Worker\./);
    assert.doesNotMatch((await html("/")).text, /Mutated before atomic revert/);
    const me = await good("GET", "/api/auth/me");
    assert.equal(me.email, email);
    assert.equal(me.role, "owner");
  });

  await check("theme contrast gate and facts cascade", async () => {
    const theme = await good("GET", "/api/settings/theme");
    const r = await call("PUT", "/api/settings/theme", { _rev: theme._rev, tokens: { ...theme.tokens, ink: theme.tokens.canvas } });
    assert.equal(r.status, 422);
    assert.equal(r.error.code, "CONTRAST_BLOCKED");
    const set = (value) => good("PUT", "/api/settings/facts", { facts: [{ key: "version", label: "Version", type: "text", value }] });
    const out = await set("2.3.0-smoke");
    assert.ok(out.affectedPages.includes("home"));
    assert.match((await html("/")).text, /2\.3\.0-smoke/);
    await set("2.3.0");
  });

  console.log("v2.2 — 18 Sectors, Templates, Stock, Webhooks, Redirects, Themes, Sidebar & i18n");
  await check("registry returns 19 Sectors; all 5 Tier 2 code Sectors are 404 before install and work after install", async () => {
    const reg = await good("GET", "/api/sectors/registry");
    assert.equal(reg.sectors.length, 19);
    const code = reg.sectors.filter((s) => s.tier === "code").map((s) => s.slug).sort();
    assert.deepEqual(code, ["lead-forms", "next-pass", "redirects-manager", "stock-manager", "webhooks-automation"]);
    assert.ok(reg.sectors.every((s) => s.codeAvailable && s.compatible), "every Sector installable");
    const probes = {
      "stock-manager": () => call("GET", "/api/sectors/stock-manager/items"),
      "lead-forms": () => call("POST", "/api/sectors/lead-forms/submit", { name: "Ada", email: "ada@example.test", message: "Hi" }, { auth: false }),
      "redirects-manager": () => call("GET", "/api/sectors/redirects-manager/rules"),
      "webhooks-automation": () => call("GET", "/api/sectors/webhooks-automation/hooks"),
      "next-pass": () => call("GET", "/api/next-pass/board"),
    };
    for (const [slug, probe] of Object.entries(probes)) assert.equal((await probe()).status, 404, `${slug} before install`);
    for (const slug of Object.keys(probes)) assert.equal((await good("POST", `/api/sectors/install/${slug}`, { pinned: true })).tier, "code");
    for (const [slug, probe] of Object.entries(probes)) assert.ok([200, 201].includes((await probe()).status), `${slug} after install`);
    for (const slug of ["testimonials", "bookings", "legal-policies"]) assert.equal((await good("POST", `/api/sectors/install/${slug}`)).tier, "runtime");
  });

  await check("templates: apply coffee-beverages, edit custom fields, then record CRUD", async () => {
    const templates = await good("GET", "/api/sectors/templates");
    assert.equal(templates.length, 8);
    const applied = await good("POST", "/api/sectors/product-catalogue/apply-template", { templateId: "coffee-beverages", strategy: "replace" });
    assert.ok(applied.manifest.fields.some((f) => f.key === "roast"));
    assert.equal(applied.config.template, "coffee-beverages");
    const fields = [...applied.manifest.fields, { key: "caffeineMg", label: "Caffeine (mg)", type: "number", min: 0 }];
    const edited = await good("PUT", "/api/sectors/product-catalogue/schema", { fields });
    assert.ok(edited.manifest.fields.some((f) => f.key === "caffeineMg"));
    assert.equal((await call("PUT", "/api/sectors/product-catalogue/schema", { fields: [...fields, fields[0]] })).status, 422);
    const rec = await good("POST", "/api/modules/product-catalogue/records", { data: { sku: "KALA-01", name: "Kala Beans", roast: "medium", origin: "Gayo", price: 145000, caffeineMg: 95 }, status: "published" });
    const upd = await good("PUT", `/api/modules/product-catalogue/records/${rec.id}`, { _rev: rec._rev, data: { ...rec.data, roast: "dark" } });
    assert.equal(upd.data.roast, "dark");
    await good("DELETE", `/api/modules/product-catalogue/records/${rec.id}`);
    // Reinstall keeps the customised schema.
    const again = await good("POST", "/api/sectors/install/product-catalogue");
    assert.ok(again.manifest.fields.some((f) => f.key === "caffeineMg"));
  });

  await check("stock: low-stock SKU raises an urgent alert; connector blocks SSRF, encrypts key, mock sync logs movements", async () => {
    const before = await good("GET", "/api/alerts/urgent");
    assert.equal(before.alerts.filter((a) => a.kind.startsWith("stock")).length, 0, "no passive alerts");
    const item = await good("POST", "/api/sectors/stock-manager/items", { sku: "KALA-01", name: "Kala Beans 250 g", qty: 2, lowStockThreshold: 5, location: "Jakarta" });
    assert.equal(item.qty, 2);
    const urgent = await good("GET", "/api/alerts/urgent");
    assert.ok(urgent.byNav["sector/stock-manager"] >= 1);
    assert.equal(urgent.alerts.find((a) => a.id === "stock:KALA-01").kind, "stock_low");
    for (const endpointUrl of ["http://127.0.0.1", "https://127.0.0.1/api", "https://169.254.169.254/x", "https://localhost/x"]) {
      assert.equal((await call("POST", "/api/sectors/stock-manager/connectors", { name: "Bad", provider: "generic-rest", endpointUrl })).status, 400, endpointUrl);
    }
    const secret = "sk_test_super_secret_value_987";
    const con = await good("POST", "/api/sectors/stock-manager/connectors", { name: "ERP", provider: "accurate-online", endpointUrl: "https://erp.example.com", apiKey: secret });
    assert.equal(con.hasApiKey, true);
    const listed = await good("GET", "/api/sectors/stock-manager/connectors");
    assert.ok(!JSON.stringify([con, listed]).includes(secret), "connector key echoed");
    assert.equal((await call("POST", "/api/sectors/stock-manager/connectors", { name: "Bi", provider: "shopify", syncMode: "bidirectional", endpointUrl: "https://shop.example.com" })).status, 400);
    const sync = await good("POST", `/api/sectors/stock-manager/connectors/${con.id}/sync`);
    assert.equal(sync.status, "ok");
    assert.equal(sync.pulled, 3);
    assert.ok(sync.updated >= 1 && sync.created >= 2);
    const moves = await good("GET", "/api/sectors/stock-manager/movements");
    assert.ok(moves.some((m) => m.source === "sync" && m.sku === "KALA-01" && m.qtyAfter === 30));
    assert.equal((await good("GET", "/api/alerts/urgent")).alerts.filter((a) => a.id === "stock:KALA-01").length, 0, "alert clears after restock");
    const { items } = await good("GET", "/api/sectors/stock-manager/items");
    const bulk = await good("PATCH", "/api/sectors/stock-manager/items/bulk", { updates: [{ id: items.find((i) => i.sku === "KALA-02").id, delta: -60 }], reason: "Order" });
    assert.equal(bulk.movements, 1);
    const csv = await call("GET", "/api/sectors/stock-manager/export.csv", undefined, { raw: true });
    assert.match(await csv.text(), /^sku,name,qty/);
    const imported = await good("POST", "/api/sectors/stock-manager/import", { csv: "sku,name,qty,lowStockThreshold\nKALA-09,Gift box,7,2\n=cmd,bad,1,1\n" });
    assert.equal(imported.created, 1);
    assert.equal(imported.errors.length, 1);
  });

  await check("webhooks: SSRF 400, HMAC-SHA256 signed delivery recorded, replay", async () => {
    assert.equal((await call("POST", "/api/sectors/webhooks-automation/hooks", { name: "Bad", url: "http://127.0.0.1/hook", events: ["page.published"] })).status, 400);
    assert.equal((await call("POST", "/api/sectors/webhooks-automation/hooks", { name: "Bad", url: "https://10.0.0.8/hook", events: ["stock.low"] })).status, 400);
    const hook = await good("POST", "/api/sectors/webhooks-automation/hooks", { name: "Publish ping", url: "https://hooks.sektor.invalid/publish", events: ["page.published", "stock.low"] });
    assert.match(hook.secret, /^whsec_/);
    assert.ok(!JSON.stringify(await good("GET", "/api/sectors/webhooks-automation/hooks")).includes(hook.secret), "secret echoed after create");
    const delivery = await good("POST", `/api/sectors/webhooks-automation/hooks/${hook.id}/test`);
    const { createHmac } = await import("node:crypto");
    assert.equal(delivery.signature, `sha256=${createHmac("sha256", hook.secret).update(delivery.payload).digest("hex")}`);
    assert.ok(["delivered", "failed"].includes(delivery.status));
    const replay = await good("POST", `/api/sectors/webhooks-automation/deliveries/${delivery.id}/replay`);
    assert.equal(replay.attempt, 2);
    assert.equal(replay.payload, delivery.payload);
    const list = await good("GET", "/api/sectors/webhooks-automation/deliveries");
    assert.ok(list.length >= 2);
  });

  await check("official site: 5 routes return 200 with title + description, 0 broken internal links or anchors, legacy pages 301, edge cache hits", async () => {
    const routes = ["/", "/operator", "/sectors", "/architecture", "/docs"];
    const pages = new Map();
    for (const route of routes) {
      const r = await html(route);
      assert.equal(r.status, 200, route);
      assert.match(r.text, /<title>[^<]{10,}<\/title>/, `${route} title`);
      assert.match(r.text, /<meta name="description" content="[^"]{40,}"/, `${route} description`);
      pages.set(route, r.text);
    }
    assert.doesNotMatch(pages.get("/docs"), /http-equiv="refresh"|location\.href\s*=\s*["']\/llms/, "docs must not send people to llms.txt");
    assert.match(pages.get("/docs"), /id="quick-start"/);
    const links = new Set();
    for (const text of pages.values()) for (const m of text.matchAll(/href="(\/[^"]*)"/g)) links.add(m[1].replace(/&amp;/g, "&"));
    let checked = 0;
    for (const link of links) {
      if (/^\/(?:_astro|admin|favicon)/.test(link) || link.startsWith("//")) continue;
      const [path, hash] = link.split("#");
      const res = await fetch(base + (path || "/"), { redirect: "follow" });
      assert.equal(res.status, 200, `${link} -> ${res.status}`);
      if (hash) assert.match(await res.text(), new RegExp(`id="${hash}"`), `${link} anchor missing`);
      checked++;
    }
    for (const [from, to] of [["/how-it-works", "/architecture"], ["/plugins", "/sectors"], ["/pricing", "/"]]) {
      const r = await fetch(base + from, { redirect: "manual" });
      assert.equal(r.status, 301, from);
      assert.equal(new URL(r.headers.get("location"), base).pathname, to);
    }
    const first = await fetch(`${base}/architecture?cache=probe`);
    await first.text();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const second = await fetch(`${base}/architecture?cache=probe`);
    await second.text();
    assert.match(second.headers.get("cache-control") ?? "", /s-maxage=60/);
    assert.equal(second.headers.get("x-sektor-cache"), "HIT", `edge cache: first ${first.headers.get("x-sektor-cache")}, second ${second.headers.get("x-sektor-cache")}`);
    console.log(`       (${checked} internal links checked)`);
  });

  await check("redirects: edge 301 on a public route with hit counter; Sektor paths are protected", async () => {
    const rule = await good("POST", "/api/sectors/redirects-manager/rules", { from: "/old-catalogue", to: "/docs", status: 301 });
    const r = await fetch(`${base}/old-catalogue`, { redirect: "manual" });
    assert.equal(r.status, 301);
    assert.equal(new URL(r.headers.get("location"), base).pathname, "/docs");
    await new Promise((resolve) => setTimeout(resolve, 300));
    const rules = await good("GET", "/api/sectors/redirects-manager/rules");
    assert.ok(rules.find((x) => x.id === rule.id).hits >= 1);
    assert.equal((await call("POST", "/api/sectors/redirects-manager/rules", { from: "/admin/x", to: "/" })).status, 400);
    assert.equal((await call("POST", "/api/sectors/redirects-manager/rules", { from: "/loop", to: "/loop" })).status, 400);
    assert.equal((await fetch(`${base}/docs`, { redirect: "manual" })).status, 200);
  });

  await check("4 built-in themes + legacy aliases + custom theme APCA gate; sidebar order persists; i18n 1 -> 2 -> 3 locales", async () => {
    for (const themeId of ["obsidian-ember", "nordic-vellum", "forest-terminal", "warm-sand"]) {
      assert.equal((await good("PUT", "/api/settings/admin-theme", { themeId })).themeId, themeId);
      assert.equal((await good("GET", "/api/settings/admin-theme")).themeId, themeId);
    }
    for (const [legacy, canonical] of [["slate-blue", "obsidian-ember"], ["midnight-cobalt", "forest-terminal"], ["crisp-paper", "nordic-vellum"]]) {
      assert.equal((await good("PUT", "/api/settings/admin-theme", { themeId: legacy })).themeId, canonical);
    }
    assert.equal((await call("PUT", "/api/settings/admin-theme", { themeId: "neon-invalid" })).status, 400);
    assert.equal((await call("PUT", "/api/settings/admin-theme", { themeId: "custom:missing" })).status, 400);
    const low = { id: "fog", name: "Fog", mode: "light", tokens: { bg: "#EEEEEE", sidebar: "#EEEEEE", card: "#F2F2F2", border: "#DDDDDD", ink: "#CCCCCC", muted: "#DDDDDD", accent: "#E0E0E0", danger: "#EEDDDD", success: "#DDEEDD" } };
    assert.equal((await call("POST", "/api/settings/custom-themes", low)).status, 400);
    const ok = await call("POST", "/api/settings/custom-themes", { id: "harbor-night", name: "Harbor Night", mode: "dark", tokens: { bg: "#0A0F14", sidebar: "#0E151C", card: "#121B24", border: "#22303D", ink: "#EAF2F8", muted: "#9FB3C4", accent: "#4FC3F7", danger: "#FF7A7A", success: "#5EE0A0" } });
    assert.equal(ok.status, 201);
    const picked = await good("PUT", "/api/settings/admin-theme", { themeId: "custom:harbor-night" });
    assert.equal(picked.custom.name, "Harbor Night");
    await good("PUT", "/api/settings/admin-theme", { themeId: "obsidian-ember" });
    const prefs = { order: ["store", "sector/stock-manager", "pages", "dashboard"], hidden: ["agents"], collapsed: false };
    await good("PUT", "/api/settings/sidebar", prefs);
    assert.deepEqual(await good("GET", "/api/settings/sidebar"), prefs);
    assert.equal((await good("GET", "/api/settings/i18n")).locales.length, 1);
    const two = { enabled: true, defaultLocale: "en", locales: [{ code: "en", label: "English", nativeLabel: "English" }, { code: "id", label: "Indonesian", nativeLabel: "Bahasa Indonesia" }] };
    assert.equal((await good("PUT", "/api/settings/i18n", two)).locales.length, 2);
    const three = { ...two, locales: [...two.locales, { code: "ms", label: "Malay", nativeLabel: "Bahasa Melayu" }] };
    assert.equal((await good("PUT", "/api/settings/i18n", three)).locales.length, 3);
    assert.equal((await call("PUT", "/api/settings/i18n", { ...three, defaultLocale: "fr" })).status, 422);
    await good("PUT", "/api/settings/i18n", two);
  });

  console.log("MCP, Branches & Sentinel");
  let token;
  let adminToken;
  const rpc = async (method, params, headers = {}) => {
    const r = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}`, ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const tool = async (name, args) => {
    const r = await rpc("tools/call", { name, arguments: args });
    assert.ok(r.json?.result && !r.json.result.isError, `${name} -> ${JSON.stringify(r.json).slice(0, 600)}`);
    return r.json.result.structuredContent;
  };

  await check("tokens are scoped", async () => {
    token = "sk_live_bogus";
    assert.equal((await rpc("tools/list")).status, 401);
    adminToken = (await good("POST", "/api/tokens", { name: "Admin CLI", scopes: ["admin:write"] })).token;
    token = adminToken;
    assert.equal((await rpc("tools/list")).status, 403);
    assert.equal((await call("GET", "/api/settings/users", undefined, { auth: false, headers: { Authorization: `Bearer ${adminToken}` } })).json.ok, false);
    token = (await good("POST", "/api/tokens", { name: "Agent", scopes: ["mcp:tools:sektor"] })).token;
    assert.match(token, /^sk_live_/);
    assert.equal((await call("PUT", "/api/settings/facts", { facts: [] }, { auth: false, headers: { Authorization: `Bearer ${token}` } })).json.ok, false);
    assert.ok(!JSON.stringify(await good("GET", "/api/tokens")).includes(token));
  });

  let briefTokens = 0;
  await check("exactly five tools; brief fits 380-token budget", async () => {
    assert.ok((await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "1" } })).json.result.serverInfo);
    const { tools } = (await rpc("tools/list")).json.result;
    assert.deepEqual(tools.map((t) => t.name), ["site_brief", "cms_read", "cms_patch", "cms_verify", "cms_memory"]);
    const r = await rpc("tools/call", { name: "site_brief", arguments: { refresh: true } });
    const text = r.json.result.content[0].text;
    briefTokens = (await good("GET", "/api/agents/overview")).briefTokens;
    assert.ok(briefTokens > 0 && briefTokens <= 380, `brief ${briefTokens}`);
    assert.ok(text.length / 4 <= 480, `payload ${text.length} chars`);
  });

  await check("branches: edit, preview link, conflict & merge", async () => {
    await tool("cms_memory", { action: "branch_create", key: "spring", value: "Spring copy", pages: ["operator"] });
    const p = await good("GET", "/api/pages/operator");
    await tool("cms_patch", { mode: "page", slug: "operator", _rev: p._rev, branch: "spring", ops: [{ op: "replace", path: "/sections/0/props/title", value: "Branch headline" }] });
    const b = (await good("GET", "/api/agents/branches")).find((x) => x.slug === "spring");
    const url = new URL(b.previewUrls[0], base);
    const shown = await html(url.pathname + url.search);
    assert.match(shown.text, /Branch headline/);
    assert.match(shown.res.headers.get("x-robots-tag") ?? "", /noindex/);
    url.searchParams.set("sig", "0".repeat(64));
    assert.doesNotMatch((await html(url.pathname + url.search)).text, /Branch headline/);
    await good("POST", "/api/agents/branches/spring/merge", {});
    assert.equal((await good("GET", "/api/pages/operator")).draftSections[0].props.title, "Branch headline");
  });

  await check("bot noise raises nothing; a real 500 raises one alert", async () => {
    const beacon = (body) => fetch(`${base}/_sektor/telemetry`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify(body) });
    for (const path of ["/@id/__vite-browser-external:import.meta.glob", "/:n", "/wp-login.php", "/.env", "/%3cscript%3e", "/a;b"]) {
      for (const kind of ["http_404", "http_500"]) assert.equal((await beacon({ kind, path })).status, 202);
    }
    assert.deepEqual((await good("GET", "/api/dashboard/overview")).alerts, []);
    await beacon({ kind: "http_500", path: "/operator" });
    const { alerts } = await good("GET", "/api/dashboard/overview");
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].kind, "http_500");
    await good("POST", `/api/agents/sentinel/${alerts[0].id}/resolve`);
    assert.deepEqual((await good("GET", "/api/dashboard/overview")).alerts, []);
  });

  await check("dashboard series are complete", async () => {
    const d = await good("GET", "/api/dashboard/overview");
    assert.equal(d.series.length, 14);
    assert.ok(d.healthScore > 0 && d.healthScore <= 100);
    assert.ok(d.series.every((p) => p.views > 0));
  });

  console.log("CLI Site-Merge Checks");
  const cli = (...args) => execFileSync("node", [join(root, "packages/cli/dist/sektor.mjs"), ...args], { cwd: root, encoding: "utf8" });
  await check("sektor validate, doctor, and media ingest (with R2 dedupe) succeed", () => {
    cli("validate");
    cli("doctor", "--url", base);
    const tmpDir = mkdtempSync(join(tmpdir(), "sektor-cli-media-"));
    try {
      const assetsDir = join(tmpDir, "imgs");
      mkdirSync(assetsDir, { recursive: true });
      writeFileSync(join(assetsDir, "kairos-tire.png"), makePng(160, 120, [10, 20, 40], [90, 170, 250]));
      const manifestOut = join(tmpDir, "manifest.json");
      cli("media", "ingest", assetsDir, "--url", base, "--token", adminToken, "--manifest-out", manifestOut);
      assert.ok(existsSync(manifestOut));
      const m1 = JSON.parse(readFileSync(manifestOut, "utf8"));
      assert.ok(Object.keys(m1).length >= 1);
      // Second run deduplicates cleanly
      const out2 = cli("media", "ingest", assetsDir, "--url", base, "--token", adminToken, "--manifest-out", manifestOut);
      assert.match(out2, /already there|dedup|exist|skip/i);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await check("no unexpected server errors were logged", () => {
    const bad = log().split("\n").filter((l) => /\b5\d\d\b.*(Internal|Error)|Uncaught|SqliteError|D1_ERROR/i.test(l));
    assert.deepEqual(bad, []);
  });

  console.log(`\nGates 1+2 passed: ${passed} checks. Brief: ${briefTokens} tokens.`);
}, { vars: { SEKTOR_MOCK_LATEST_VERSION: "2.5.0", SEKTOR_MOCK_SYNC: "1" } });
