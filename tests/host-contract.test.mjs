// Node 22 native contract tests for Sektor v2.5.0 Universal Host Adapter & Sidecar Platform.
// Uses esbuild bundling + node:test + node:assert/strict (same pattern as tests/net-and-compact.test.mjs, zero Vitest).
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { build } from "esbuild";
import { root } from "./harness.mjs";

const outDir = mkdtempSync(join(tmpdir(), "sektor-host-contract-"));

// Stub Astro/Cloudflare runtime-only middleware imports and handle Vite `?raw` asset imports.
const stubAstroPlugin = {
  name: "stub-astro-hono",
  setup(b) {
    b.onResolve({ filter: /^(?:@astrojs\/cloudflare\/hono|astro\/hono)$/ }, (args) => ({
      path: args.path,
      namespace: "stub-astro",
    }));
    b.onLoad({ filter: /.*/, namespace: "stub-astro" }, () => ({
      contents: `
        export const cf = () => async (_c, next) => next();
        export const astro = () => async (c) => c.html("<html><body>sektor-astro</body></html>");
      `,
      loader: "js",
    }));
    b.onResolve({ filter: /\?raw$/ }, (args) => ({
      path: resolve(dirname(args.importer), args.path.replace(/\?raw$/, "")),
      namespace: "vite-raw",
    }));
    b.onLoad({ filter: /.*/, namespace: "vite-raw" }, (args) => ({
      contents: readFileSync(args.path, "utf8"),
      loader: "text",
    }));
  },
};

await build({
  entryPoints: {
    worker: join(root, "apps/sektor/src/worker.ts"),
    tables: join(root, "apps/sektor/src/server/tables.ts"),
    cfAccess: join(root, "apps/sektor/src/server/auth/cf-access.ts"),
    core: join(root, "packages/core/src/index.ts"),
  },
  bundle: true,
  format: "esm",
  platform: "neutral",
  outdir: outDir,
  outExtension: { ".js": ".mjs" },
  logLevel: "error",
  mainFields: ["module", "main"],
  define: { "import.meta.glob": "__mockGlob" },
  banner: { js: "const __mockGlob = () => ({});" },
  plugins: [stubAstroPlugin],
});

const workerMod = await import(pathToFileURL(join(outDir, "worker.mjs")).href);
const tablesMod = await import(pathToFileURL(join(outDir, "tables.mjs")).href);
const cfAccessMod = await import(pathToFileURL(join(outDir, "cfAccess.mjs")).href);
const coreMod = await import(pathToFileURL(join(outDir, "core.mjs")).href);

test.after(() => {
  rmSync(outDir, { recursive: true, force: true });
});

/** Minimal in-memory D1 + R2 + KV mock sufficient to exercise Sektor's real auth, MCP, media, SEO and host routes. */
function makeMockEnv() {
  const r2Store = new Map();
  const kvStore = new Map();

  const makeStmt = (sql, params = []) => ({
    bind(...args) {
      return makeStmt(sql, args);
    },
    async first() {
      if (sql.includes("FROM sektor_meta WHERE key = 'schema_version'")) return { value: "7" };
      if (sql.includes("FROM sektor_meta WHERE key = 'content_version'")) return { value: "42" };
      if (sql.includes("FROM sektor_users")) return null;
      return null;
    },
    async all() {
      if (sql.includes("FROM sqlite_master")) {
        return { results: [{ name: "sektor_pages" }, { name: "registrations" }] };
      }
      return { results: [] };
    },
    async run() {
      return { success: true, meta: { changes: 0 } };
    },
  });

  return {
    DB: {
      prepare(sql) {
        return makeStmt(sql);
      },
      async batch(stmts) {
        return Promise.all(stmts.map((s) => s.all()));
      },
      async exec() {
        return { count: 0, duration: 0 };
      },
    },
    KV: {
      async get(key) {
        return kvStore.get(key) ?? null;
      },
      async put(key, value) {
        kvStore.set(key, String(value));
      },
    },
    MEDIA: {
      async get(key) {
        return r2Store.get(key) ?? null;
      },
      async put(key, value) {
        r2Store.set(key, { body: value, size: value.length ?? 0 });
      },
    },
    SEKTOR_PBKDF2_ITERS: "25000",
  };
}

function makeMockHost(overrides = {}) {
  return {
    id: "abbayouth-mock",
    name: "AbbaYouth Ops",
    ownsSeo: true,
    csrfBypassPrefixes: ["/api/register"],
    edgeCachePolicy: {
      shouldCachePath: (pathname) => pathname === "/public-cached",
      cacheVersionKey: () => "ver-1",
    },
    async apiFallback(req) {
      const { pathname } = new URL(req.url);
      if (pathname === "/api/register" && req.method === "POST") {
        return new Response(JSON.stringify({ registered: true }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
            Vary: "Origin",
          },
        });
      }
      if (pathname === "/api/shop/stock" && req.method === "GET") {
        return new Response(JSON.stringify({ stock: [{ sku: "TEE-M", qty: 12 }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return null;
    },
    async mediaFallback(req) {
      const { pathname } = new URL(req.url);
      if (pathname === "/media/orig-123" || pathname.startsWith("/media/0123456789abcdef")) {
        return new Response("host-image-bytes", {
          status: 200,
          headers: { "Content-Type": "image/jpeg", "X-Host-Media": "1" },
        });
      }
      return null;
    },
    async fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname === "/robots.txt") {
        return new Response("User-agent: *\nAllow: /\n# host-robots\n", {
          status: 200,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }
      if (pathname === "/sitemap.xml") {
        return new Response('<?xml version="1.0"?><urlset><url><loc>https://host.test/</loc></url></urlset>', {
          status: 200,
          headers: { "Content-Type": "application/xml; charset=utf-8" },
        });
      }
      if (pathname === "/scan") {
        return new Response("<html><body>scanner</body></html>", {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Permissions-Policy": "camera=(self)",
            "Content-Security-Policy": "default-src 'self'; media-src 'self' blob:",
            "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
            "Service-Worker-Allowed": "/",
            "Access-Control-Allow-Origin": "https://host.test",
            Vary: "Accept-Encoding, Origin",
          },
        });
      }
      if (pathname === "/desk" || pathname === "/p/tok123") {
        return new Response("<html><body>dynamic-host-page</body></html>", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }
      if (pathname === "/public-cached") {
        const setCookie = new URL(req.url).searchParams.get("cookie") === "1";
        const headers = { "Content-Type": "text/html; charset=utf-8" };
        if (setCookie) headers["Set-Cookie"] = "sid=abc; Path=/";
        return new Response("<html><body>public-cached-page</body></html>", { status: 200, headers });
      }
      return null;
    },
    backupTables: ["registrations", "shop_products", "sektor_kb_fts", "sektor_kb_fts_data", "sqlite_sequence"],
    async healthChecks() {
      return [{ name: "host-db", ok: true, detail: "Host tables ready" }];
    },
    ...overrides,
  };
}

test("1. Non-Clobbering Security Headers preserve host Permissions-Policy, CSP, HSTS, SW and CORS headers", async () => {
  const host = makeMockHost();
  const app = workerMod.createWorkerApp(host);
  const env = makeMockEnv();

  const res = await app.fetch(new Request("https://host.test/scan"), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Permissions-Policy"), "camera=(self)");
  assert.equal(res.headers.get("Content-Security-Policy"), "default-src 'self'; media-src 'self' blob:");
  assert.equal(res.headers.get("Strict-Transport-Security"), "max-age=63072000; includeSubDomains");
  assert.equal(res.headers.get("Service-Worker-Allowed"), "/");
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "https://host.test");
  assert.equal(res.headers.get("Vary"), "Accept-Encoding, Origin");
  // Missing defaults are filled in cleanly without clobbering.
  assert.equal(res.headers.get("X-Frame-Options"), "SAMEORIGIN");
  assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(res.headers.get("Referrer-Policy"), "strict-origin-when-cross-origin");
});

test("2. Opt-In Edge Cache Bypass never caches /desk, /p/tok123, Set-Cookie, Authorization, or Cf-Access-Jwt-Assertion", async () => {
  const cacheMap = new Map();
  let putCount = 0;
  const prevCaches = globalThis.caches;
  globalThis.caches = {
    default: {
      async match(req) {
        const saved = cacheMap.get(req.url);
        return saved ? saved.clone() : undefined;
      },
      async put(req, res) {
        putCount += 1;
        cacheMap.set(req.url, res.clone());
      },
      async delete(req) {
        return cacheMap.delete(req.url);
      },
    },
  };

  try {
    const host = makeMockHost();
    const app = workerMod.createWorkerApp(host);
    const env = makeMockEnv();
    const pending = [];
    const ctx = { waitUntil: (p) => pending.push(p) };

    for (const req of [
      new Request("https://host.test/desk"),
      new Request("https://host.test/p/tok123"),
      new Request("https://host.test/public-cached?cookie=1"),
      new Request("https://host.test/public-cached", { headers: { Authorization: "Bearer secret" } }),
      new Request("https://host.test/public-cached", { headers: { "Cf-Access-Jwt-Assertion": "eyJ.eyJ.sig" } }),
      new Request("https://host.test/public-cached", { headers: { Cookie: "session=1" } }),
    ]) {
      const res = await app.fetch(req, env, ctx);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("X-Sektor-Cache"), null, `must bypass cache for ${req.url}`);
    }
    await Promise.all(pending);
    assert.equal(putCount, 0, "edgeHtmlCache must NEVER put bypassed or unapproved host routes");

    // Explicitly opted-in clean GET HTML path IS cached (MISS -> HIT).
    const miss = await app.fetch(new Request("https://host.test/public-cached"), env, ctx);
    assert.equal(miss.headers.get("X-Sektor-Cache"), "MISS");
    await miss.text();
    await Promise.all(pending);
    assert.equal(putCount, 1);

    const hit = await app.fetch(new Request("https://host.test/public-cached"), env, ctx);
    assert.equal(hit.headers.get("X-Sektor-Cache"), "HIT");
    assert.match(await hit.text(), /public-cached-page/);
  } finally {
    globalThis.caches = prevCaches;
  }
});

test("3. Public API Fallback runs BEFORE requireAuth and KNOWN_API 404, while unknown /api/nope returns 404", async () => {
  const host = makeMockHost();
  const app = workerMod.createWorkerApp(host);
  const env = makeMockEnv();

  const regRes = await app.fetch(
    new Request("https://host.test/api/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Youth Attendee" }),
    }),
    env,
  );
  assert.equal(regRes.status, 200);
  assert.deepEqual(await regRes.json(), { registered: true });
  assert.equal(regRes.headers.get("Access-Control-Allow-Origin"), "*");

  const stockRes = await app.fetch(new Request("https://host.test/api/shop/stock"), env);
  assert.equal(stockRes.status, 200);
  assert.deepEqual(await stockRes.json(), { stock: [{ sku: "TEE-M", qty: 12 }] });

  const nopeRes = await app.fetch(new Request("https://host.test/api/nope"), env);
  assert.equal(nopeRes.status, 404);
  const nopeJson = await nopeRes.json();
  assert.equal(nopeJson.ok, false);
  assert.equal(nopeJson.error.code, "NOT_FOUND");
});

test("4. Media fallback delegates invalid/missing keys and ownsSeo delegates /robots.txt & /sitemap.xml", async () => {
  const host = makeMockHost();
  const app = workerMod.createWorkerApp(host);
  const env = makeMockEnv();

  // Fails isMediaKey() -> delegates to hostAdapter.mediaFallback
  const legacyMedia = await app.fetch(new Request("https://host.test/media/orig-123"), env);
  assert.equal(legacyMedia.status, 200);
  assert.equal(legacyMedia.headers.get("X-Host-Media"), "1");
  assert.equal(await legacyMedia.text(), "host-image-bytes");

  // Valid media key format but missing from Sektor R2 -> also delegates to hostAdapter.mediaFallback
  const validMissingKey = "0123456789abcdef0123456789abcdef.jpg";
  const missingR2Media = await app.fetch(new Request(`https://host.test/media/${validMissingKey}`), env);
  assert.equal(missingR2Media.status, 200);
  assert.equal(missingR2Media.headers.get("X-Host-Media"), "1");

  // Unmatched media key -> 404
  const unknownMedia = await app.fetch(new Request("https://host.test/media/does-not-exist"), env);
  assert.equal(unknownMedia.status, 404);

  // ownsSeo: true delegates /robots.txt and /sitemap.xml to hostAdapter.fetch
  const robots = await app.fetch(new Request("https://host.test/robots.txt"), env);
  assert.equal(robots.status, 200);
  assert.match(await robots.text(), /# host-robots/);

  const sitemap = await app.fetch(new Request("https://host.test/sitemap.xml"), env);
  assert.equal(sitemap.status, 200);
  assert.match(await sitemap.text(), /https:\/\/host\.test\//);
});

test("5. Exact 5-Tool MCP ceiling & L0 <= 380 budget with 16 host actions routed via L1/L2", async () => {
  const writeCalls = [];
  const mcpActions = Array.from({ length: 16 }, (_, i) => ({
    namespace: "abbayouth",
    name: i < 12 ? `read_action_${i}` : `write_action_${i}`,
    description: `Mock host action #${i}`,
    kind: i < 12 ? "read" : "write",
    inputSchema: { type: "object", properties: { id: { type: "string" } } },
    requiredRole: "editor",
    async handler(args) {
      if (i >= 12) writeCalls.push({ action: `abbayouth.write_action_${i}`, args });
      return { ok: true, index: i, echo: args };
    },
  }));

  const host = makeMockHost({
    mcpActions,
    async authBridge() {
      return {
        email: "ops@abbayouth.org",
        name: "Ops Editor",
        sektorRole: "editor",
        hostRoles: ["ops"],
        provider: "cf-access",
      };
    },
  });

  assert.equal(coreMod.MCP_TOOLS.length, 5);
  assert.equal(coreMod.BRIEF_TOKEN_BUDGET, 380);

  const app = workerMod.createWorkerApp(host);
  const env = makeMockEnv();
  const mcpReq = (body) =>
    new Request("https://host.test/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://host.test" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }),
    });

  // tools/list MUST expose strictly the 5 core MCP tools
  const listRes = await app.fetch(mcpReq({ method: "tools/list" }), env);
  const listJson = await listRes.json();
  assert.equal(listJson.result.tools.length, 5);
  assert.deepEqual(
    listJson.result.tools.map((t) => t.name),
    ["site_brief", "cms_read", "cms_patch", "cms_verify", "cms_memory"],
  );

  // cms_read(target="host_actions") discovers all 16 host actions
  const actionsRes = await app.fetch(
    mcpReq({ method: "tools/call", params: { name: "cms_read", arguments: { target: "host_actions" } } }),
    env,
  );
  const actionsJson = await actionsRes.json();
  assert.equal(actionsJson.result.isError, undefined);
  assert.equal(actionsJson.result.structuredContent.total, 16);
  assert.equal(actionsJson.result.structuredContent.actions.length, 16);

  // cms_read(target="host_call") runs a read action
  const readCallRes = await app.fetch(
    mcpReq({
      method: "tools/call",
      params: { name: "cms_read", arguments: { target: "host_call", action: "abbayouth.read_action_0", args: { id: "r1" } } },
    }),
    env,
  );
  const readCallJson = await readCallRes.json();
  assert.equal(readCallJson.result.isError, undefined);
  assert.deepEqual(readCallJson.result.structuredContent.result, { ok: true, index: 0, echo: { id: "r1" } });

  // cms_patch(mode="host_call") executes a write action cleanly
  const writeCallRes = await app.fetch(
    mcpReq({
      method: "tools/call",
      params: { name: "cms_patch", arguments: { mode: "host_call", action: "abbayouth.write_action_12", args: { id: "w12" } } },
    }),
    env,
  );
  const writeCallJson = await writeCallRes.json();
  assert.equal(writeCallJson.result.isError, undefined);
  assert.equal(writeCalls.length, 1);
  assert.deepEqual(writeCalls[0], { action: "abbayouth.write_action_12", args: { id: "w12" } });
});

test("6. Auth Bridge, Role union filtering (/api/auth/me, /api/host/panels, /api/host/doctor) & CF Access RS256", async () => {
  const panels = [
    { id: "viewer-board", label: "Public Ops", requiredRole: "viewer", mode: "iframe", src: "/_ops/board", order: 1 },
    { id: "shop-console", label: "Shop Console", requiredRole: "editor", requiredHostRoles: ["shop_manager"], mode: "iframe", src: "/_ops/shop", order: 2 },
    { id: "checkin-desk", label: "Check-in Desk", requiredRole: "editor", requiredHostRoles: ["checkin_lead"], mode: "iframe", src: "/_ops/desk", order: 3 },
    { id: "owner-audit", label: "Owner Audit", requiredRole: "owner", mode: "iframe", src: "/_ops/audit", order: 4 },
  ];

  let activeIdentity = {
    email: "shop@abbayouth.org",
    name: "Shop Manager",
    sektorRole: "editor",
    hostRoles: ["shop_manager"],
    provider: "cf-access",
  };

  const host = makeMockHost({
    adminPanels: panels,
    async authBridge() {
      return activeIdentity;
    },
  });

  const app = workerMod.createWorkerApp(host);
  const env = makeMockEnv();

  // /api/auth/me returns bridged editor with hostRoles
  const meRes = await app.fetch(new Request("https://host.test/api/auth/me"), env);
  assert.equal(meRes.status, 200);
  const meJson = await meRes.json();
  assert.equal(meJson.ok, true);
  assert.equal(meJson.data.email, "shop@abbayouth.org");
  assert.equal(meJson.data.role, "editor");
  assert.deepEqual(meJson.data.hostRoles, ["shop_manager"]);
  assert.match(meJson.data.id, /^cf:[a-f0-9]{16}$/);

  // /api/host/panels filters accurately by Role ("owner" | "editor" | "viewer") + requiredHostRoles
  const panelsRes = await app.fetch(new Request("https://host.test/api/host/panels"), env);
  assert.equal(panelsRes.status, 200);
  const panelsJson = await panelsRes.json();
  assert.deepEqual(
    panelsJson.data.map((p) => p.id),
    ["viewer-board", "shop-console"],
  );
  assert.equal(panelsJson.data[0].group, "AbbaYouth Ops");

  // Editor is blocked from owner-only /api/host/doctor
  const deniedDoctor = await app.fetch(new Request("https://host.test/api/host/doctor"), env);
  assert.equal(deniedDoctor.status, 403);

  // Owner reaches /api/host/doctor and gets complete diagnostics
  activeIdentity = {
    email: "owner@abbayouth.org",
    name: "Site Owner",
    sektorRole: "owner",
    hostRoles: ["shop_manager", "checkin_lead"],
    provider: "cf-access",
  };
  const doctorRes = await app.fetch(new Request("https://host.test/api/host/doctor"), env);
  assert.equal(doctorRes.status, 200);
  const doctorJson = await doctorRes.json();
  assert.equal(doctorJson.data.version, "2.5.2");
  assert.equal(doctorJson.data.hostId, "abbayouth-mock");
  assert.equal(doctorJson.data.mcpToolCount, 5);
  assert.equal(doctorJson.data.briefTokenBudget, 380);
  assert.equal(doctorJson.data.adminPanelsCount, 4);
  assert.deepEqual(doctorJson.data.hostChecks, [{ name: "host-db", ok: true, detail: "Host tables ready" }]);

  // WebCrypto RS256 Cloudflare Access JWT verification
  const keyPair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const publicJwk = { ...(await crypto.subtle.exportKey("jwk", keyPair.publicKey)), kid: "test-kid-1", alg: "RS256", use: "sig" };
  const b64url = (input) => Buffer.from(input).toString("base64url");
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "test-kid-1", typ: "JWT" }));
  const payload = b64url(JSON.stringify({
    iss: "https://team.cloudflareaccess.com",
    aud: ["aud-tag-123"],
    sub: "user-sub-1",
    email: "Leader@AbbaYouth.org",
    name: "Youth Leader",
    exp: Math.floor(Date.now() / 1000) + 300,
    nbf: Math.floor(Date.now() / 1000) - 10,
  }));
  const sigBuf = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    keyPair.privateKey,
    new TextEncoder().encode(`${header}.${payload}`),
  );
  const jwt = `${header}.${payload}.${Buffer.from(sigBuf).toString("base64url")}`;

  const prevFetch = globalThis.fetch;
  cfAccessMod.clearCfAccessJwksCache();
  globalThis.fetch = async (url) => {
    assert.equal(url, "https://team.cloudflareaccess.com/cdn-cgi/access/certs");
    return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const verified = await cfAccessMod.verifyCfAccessRequest(
      new Request("https://host.test/admin", { headers: { "Cf-Access-Jwt-Assertion": jwt } }),
      { teamDomain: "team.cloudflareaccess.com", aud: "aud-tag-123" },
    );
    assert.deepEqual(verified, { email: "leader@abbayouth.org", sub: "user-sub-1", name: "Youth Leader" });

    const wrongAud = await cfAccessMod.verifyCfAccessRequest(
      new Request("https://host.test/admin", { headers: { "Cf-Access-Jwt-Assertion": jwt } }),
      { teamDomain: "team.cloudflareaccess.com", aud: "wrong-aud" },
    );
    assert.equal(wrongAud, null);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("7. FTS5-safe backupTableNames, validateBackupBundle & shouldRunHourlyMaintenance cron helper", () => {
  const merged = tablesMod.backupTableNames([
    "registrations",
    "shop_products",
    "sektor_kb_fts",
    "sektor_kb_fts_data",
    "sektor_kb_fts_idx",
    "sektor_kb_fts_content",
    "sektor_kb_fts_docsize",
    "sektor_kb_fts_config",
    "custom_search_fts",
    "custom_search_fts_content",
    "sqlite_sequence",
    "sektor_users",
    "sektor_sessions",
  ]);

  assert.ok(merged.includes("sektor_pages"), "core Sektor tables stay included");
  assert.ok(merged.includes("registrations"), "host table registrations included");
  assert.ok(merged.includes("shop_products"), "host table shop_products included");
  for (const forbidden of [
    "sektor_kb_fts",
    "sektor_kb_fts_data",
    "sektor_kb_fts_idx",
    "sektor_kb_fts_content",
    "sektor_kb_fts_docsize",
    "sektor_kb_fts_config",
    "custom_search_fts",
    "custom_search_fts_content",
    "sqlite_sequence",
    "sektor_users",
    "sektor_sessions",
  ]) {
    assert.ok(!merged.includes(forbidden), `must exclude ${forbidden}`);
  }

  // validateBackupBundle accepts extra host tables and rejects auth + FTS5 tables
  const validBundle = coreMod.validateBackupBundle({
    schemaVersion: 1,
    appVersion: "2.5.0",
    createdAt: new Date().toISOString(),
    trigger: "manual",
    tables: { sektor_pages: [], registrations: [{ id: 1 }], shop_products: [] },
  });
  assert.equal(validBundle.ok, true);

  const ftsBundle = coreMod.validateBackupBundle({
    schemaVersion: 1,
    appVersion: "2.5.0",
    createdAt: new Date().toISOString(),
    trigger: "manual",
    tables: { sektor_pages: [], custom_search_fts_data: [] },
  });
  assert.equal(ftsBundle.ok, false);

  const authBundle = coreMod.validateBackupBundle({
    schemaVersion: 1,
    appVersion: "2.5.0",
    createdAt: new Date().toISOString(),
    trigger: "manual",
    tables: { sektor_users: [] },
  });
  assert.equal(authBundle.ok, false);

  // shouldRunHourlyMaintenance returns true ONLY at UTC minute 0
  assert.equal(workerMod.shouldRunHourlyMaintenance(Date.UTC(2026, 11, 28, 14, 0, 0)), true);
  assert.equal(workerMod.shouldRunHourlyMaintenance(Date.UTC(2026, 11, 28, 14, 0, 45)), true);
  assert.equal(workerMod.shouldRunHourlyMaintenance(Date.UTC(2026, 11, 28, 14, 5, 0)), false);
  assert.equal(workerMod.shouldRunHourlyMaintenance(Date.UTC(2026, 11, 28, 14, 30, 0)), false);
  assert.equal(workerMod.shouldRunHourlyMaintenance(Date.UTC(2026, 11, 28, 14, 59, 59)), false);
});
