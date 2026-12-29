// Gate 3: Operator (profiles, OpenCode Go header, permission gates, focus targets), Tier A/B blocks,
// custom Sectors, multi-table rewind and the repo API, against the real built Worker.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { root, withWorker } from "./harness.mjs";

// The pure core is TypeScript; bundle it once so the policy and focus functions are tested as shipped.
const out = mkdtempSync(join(tmpdir(), "sektor-core-"));
await build({ entryPoints: [join(root, "packages/core/src/index.ts")], bundle: true, format: "esm", platform: "node", outfile: join(out, "core.mjs"), logLevel: "silent" });
const core = await import(pathToFileURL(join(out, "core.mjs")).href);
rmSync(out, { recursive: true, force: true });

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; console.log(`  ok   ${name}`); }
  catch (error) { console.error(`  FAIL ${name}`); throw error; }
};

console.log("Gate 3 — Operator policy (pure core)");
await check("permission gates: plan reads only, manual asks, auto asks on destructive, bypass allows, protected always denied", () => {
  const ctx = { allowDirectMainCommit: false, allowCorePathEdits: false, isCorePath: (p) => p.startsWith("packages/core/") };
  const read = { name: "pages", args: { action: "get", slug: "home" } };
  const write = { name: "sections", args: { action: "add", slug: "home", section: { type: "stat-bar" } } };
  const destructive = { name: "pages", args: { action: "publish", slug: "home" } };
  const mainCommit = { name: "repo_code", args: { action: "commit", target: "direct_main", files: [{ path: "apps/sektor/src/pages/x.astro", content: "" }] } };
  const coreCommit = { name: "repo_code", args: { action: "commit", files: [{ path: "packages/core/src/index.ts", content: "" }] } };
  const auth = { name: "ops", args: { action: "add_redirect", from: "/api/auth/login", to: "/" } };
  const d = (mode, call, c = ctx) => core.evaluateOperatorPermission(mode, call, c).decision;
  for (const mode of core.OPERATOR_MODES) assert.equal(d(mode, read), "allow");
  assert.deepEqual(core.OPERATOR_MODES.map((m) => d(m, write)), ["deny", "ask", "allow", "allow"]);
  assert.deepEqual(core.OPERATOR_MODES.map((m) => d(m, destructive)), ["deny", "ask", "ask", "allow"]);
  for (const call of [mainCommit, coreCommit, auth]) for (const mode of core.OPERATOR_MODES) assert.equal(d(mode, call), "deny", `${call.name} in ${mode}`);
  assert.equal(d("bypass", mainCommit, { ...ctx, allowDirectMainCommit: true }), "allow");
  const hostCall = { name: "host", args: { action: "call", name: "shop.delete_product", args: {} } };
  assert.deepEqual(core.OPERATOR_MODES.map((m) => d(m, hostCall)), ["deny", "ask", "ask", "allow"], "host writes ask in Auto");
  for (const mode of core.OPERATOR_MODES) assert.equal(d(mode, hostCall, { ...ctx, isHostReadAction: () => true }), "allow");
  // Shift+Tab cycles Plan → Auto → Bypass; Manual stays in the API for stricter callers.
  assert.deepEqual(["plan", "auto", "bypass"].map(core.nextOperatorMode), ["auto", "bypass", "plan"]);
  assert.equal(core.OPERATOR_TOOLS.length, 16);
  assert.ok(core.OPERATOR_TOOLS.includes("seo") && core.OPERATOR_TOOLS.includes("plan"));
  assert.equal(d("plan", { name: "plan", args: { action: "propose", steps: [] } }), "allow", "plan.propose is allowed in Plan mode");
  assert.equal(d("auto", { name: "seo", args: { action: "autoconfig" } }), "ask", "seo autoconfig is destructive in Auto");
  assert.match(core.buildOperatorSystemPrompt({ brief: "", mode: "plan", locale: "en", defaultLocale: "en", branch: null, target: null, allowDirectMainCommit: false }), /plan\.propose/);
  const plan = core.readOperatorPlan({ summary: "x", steps: [{ title: "Edit", tool: "pages", action: "update_section", changes: [{ field: "headline", before: "a", after: "b" }] }, "junk"], affected: ["page:home"] });
  assert.deepEqual([plan.steps.length, plan.steps[0].changes[0].after, plan.affected[0], plan.questions.length], [1, "b", "page:home", 0]);
});

await check("deriveAgentFocusTarget opens the exact tab for page, stock, repo, sector and settings calls", () => {
  const page = core.deriveAgentFocusTarget("sections", { action: "add", slug: "pricing", sectionId: "plans" }, "editing");
  assert.deepEqual([page.kind, page.slug, page.sectionId, page.status], ["page", "pricing", "plans", "editing"]);
  const stock = core.deriveAgentFocusTarget("stock", { action: "adjust", sku: "KALA-01", delta: 5 });
  assert.deepEqual([stock.kind, stock.recordId], ["stock", "KALA-01"]);
  const repo = core.deriveAgentFocusTarget("repo_code", { action: "read", path: "apps/sektor/sektor.schema.json", start: 12 });
  assert.deepEqual([repo.kind, repo.filePath, repo.line], ["repo", "apps/sektor/sektor.schema.json", 12]);
  assert.equal(core.deriveAgentFocusTarget("sectors", { action: "records", slug: "faq-builder" }).slug, "faq-builder");
  assert.equal(core.deriveAgentFocusTarget("site_config", { action: "set_i18n" }).slug, "languages");
  assert.deepEqual(core.parseTargetRef("@page:home#hero")?.sectionId, "hero");
});

await withWorker(async ({ base, log }) => {
  let cookie = "";
  const call = async (method, path, body, { headers = {} } = {}) => {
    const h = { ...(cookie ? { Cookie: cookie } : {}), ...(method === "GET" ? {} : { Origin: base }), ...headers };
    if (body !== undefined) h["Content-Type"] = "application/json";
    const res = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, res, text, json };
  };
  const good = async (...args) => {
    const r = await call(...args);
    assert.ok(r.status < 300 && r.json?.ok, `${args[0]} ${args[1]} -> ${r.status} ${r.text.slice(0, 300)}`);
    return r.json.data;
  };
  await call("POST", "/api/auth/setup", { name: "Owner", email: "owner@example.test", password: "correct horse battery" });
  const login = await call("POST", "/api/auth/login", { email: "owner@example.test", password: "correct horse battery" });
  cookie = login.res.headers.get("set-cookie").split(";")[0];

  console.log("Gate 3 — Operator, blocks, rewind, repo (live Worker)");
  await check("BYOK profiles encrypt keys; OpenCode Go requests carry x-opencode-session; mock SSE stream is normalised", async () => {
    const key = "ocg_live_secret_key_123456";
    const profile = await good("POST", "/api/operator/profiles", { name: "OpenCode Go", provider: "opencode-go", model: "kimi-k2", apiKey: key, isDefault: true });
    assert.equal(profile.hasKey, true);
    assert.equal(profile.baseUrl, "https://opencode.ai/inference/go/v1");
    assert.ok(!JSON.stringify(await good("GET", "/api/operator/profiles")).includes(key), "profile key echoed");
    const session = await good("POST", "/api/operator/sessions", { title: "Gate 3", profileId: profile.id, mode: "manual" });
    const body = { sessionId: session.id, profileId: profile.id, system: core.buildOperatorSystemPrompt({ brief: "Sektor site", mode: "manual", locale: "en", defaultLocale: "en", branch: null }), messages: [{ role: "user", text: "Tighten the hero headline" }], tools: true };
    const preview = await good("POST", "/api/operator/stream?preview=1", body);
    assert.equal(preview.url, "https://opencode.ai/inference/go/v1/chat/completions");
    assert.equal(preview.headers["x-opencode-session"], session.id);
    assert.ok(Object.values(preview.headers).every((v) => !String(v).includes(key)));
    assert.equal(preview.toolCount, 16);
    const sse = await call("POST", "/api/operator/stream", { ...body, messages: [{ role: "user", text: 'Go [[tool:{"name":"stock","args":{"action":"adjust","sku":"KALA-01","delta":3}}]]' }] });
    assert.match(sse.res.headers.get("content-type"), /text\/event-stream/);
    const events = sse.text.split("\n\n").filter(Boolean).map((f) => JSON.parse(f.split("\n").find((l) => l.startsWith("data: ")).slice(6)));
    assert.deepEqual([...new Set(events.map((e) => e.type))], ["thinking_delta", "text_delta", "tool_call", "usage", "done"]);
    assert.equal(events.find((e) => e.type === "tool_call").call.args.sku, "KALA-01");
    assert.equal((await good("GET", "/api/operator/playbooks")).filter((p) => p.builtIn).length, 9);
  });

  await check("Plan mode: the mock model reads, then proposes a structured plan with field-level before/after", async () => {
    const session = await good("POST", "/api/operator/sessions", { title: "Gate 3 plan", mode: "plan" });
    const system = core.buildOperatorSystemPrompt({ brief: "", mode: "plan", locale: "en", defaultLocale: "en", branch: null });
    const frames = async (messages) => (await call("POST", "/api/operator/stream", { sessionId: session.id, system, messages, tools: true })).text.split("\n\n").filter(Boolean).map((f) => JSON.parse(f.split("\n").find((l) => l.startsWith("data: ")).slice(6)));
    const ask = { role: "user", text: 'Change the home hero headline to "Plan gate headline."' };
    const first = (await frames([ask])).find((e) => e.type === "tool_call").call;
    assert.deepEqual([first.name, first.args.action], ["pages", "get"], "plan mode reads first");
    const page = await good("POST", "/api/operator/tool", { call: { name: "pages", args: first.args }, mode: "plan", approved: false });
    const second = (await frames([ask, { role: "assistant", text: "", toolCalls: [first] }, { role: "tool", text: JSON.stringify(page.result), toolCallId: first.id, toolName: "pages" }])).find((e) => e.type === "tool_call").call;
    assert.equal(second.name, "plan");
    const plan = core.readOperatorPlan(second.args);
    assert.ok(plan.steps.length >= 2 && plan.affected.length >= 1, "plan has steps and affected items");
    assert.equal(plan.steps[0].changes[0].after, "Plan gate headline.");
    const denied = await call("POST", "/api/operator/tool", { call: { name: "pages", args: plan.steps[0].args }, mode: "plan", approved: false });
    assert.equal(denied.status, 403, `plan-mode write -> ${denied.status}`);
  });

  await check("SEO: audit, auto-configure, page fix, robots.txt, sitemap.xml and JSON-LD; the Agent seo tool reaches the same API", async () => {
    const before = await good("GET", "/api/seo/audit");
    assert.ok(before.pages.length >= 4 && typeof before.score === "number");
    const auto = await good("POST", "/api/seo/autoconfig", { publish: false });
    assert.ok(auto.config.titleTemplate.includes("%s") && auto.config.organization.name, "autoconfig filled template and organization");
    const after = await good("GET", "/api/seo/audit");
    assert.ok(after.score >= before.score, `score ${before.score} -> ${after.score}`);
    const robots = await (await fetch(`${base}/robots.txt`)).text();
    assert.match(robots, /Disallow: \/admin/); assert.match(robots, /Sitemap: .*\/sitemap\.xml/);
    const sitemap = await (await fetch(`${base}/sitemap.xml`)).text();
    assert.match(sitemap, /<urlset/); assert.match(sitemap, /\/plugins\/stock-manager</);
    assert.ok(!sitemap.includes("/admin"), "sitemap leaks admin");
    await good("PUT", "/api/seo/config", { robots: { indexSite: true, aiCrawlers: "block", disallow: ["/admin", "/api/"] } });
    assert.match(await (await fetch(`${base}/robots.txt`)).text(), /User-agent: GPTBot\s+Disallow: \//);
    const html = await (await fetch(`${base}/pricing`)).text();
    assert.match(html, /application\/ld\+json/);
    const viaAgent = await good("POST", "/api/operator/tool", { call: { name: "seo", args: { action: "audit" } }, mode: "auto", approved: false });
    assert.equal(viaAgent.focus.label, "SEO audit");
  });

  await check("Tier A primitives and a Tier B block tree render in GET / SSR; Tier B rejects script and javascript: links", async () => {
    const tree = { type: "stack", gap: "md", children: [
      { type: "heading", level: 2, text: "Tier B proof heading" },
      { type: "grid", columns: 2, children: [{ type: "metric", value: "18", text: "Sectors" }, { type: "badge", text: "Edge rendered", tone: "accent" }] },
      { type: "button", text: "Read the docs", href: "/llms.txt" },
    ] };
    const home = await good("GET", "/api/pages/home");
    const sections = [...home.draftSections,
      { id: "proof-stats", type: "stat-bar", props: { title: "Tier A proof", stats: [{ value: "0 KB", label: "public JS" }, { value: "5", label: "MCP tools" }] } },
      { id: "proof-tree", type: "block-tree", props: { tree } }];
    const saved = await good("PUT", "/api/pages/home", { _rev: home._rev, draftSections: sections });
    await good("POST", "/api/pages/home/publish", { _rev: saved._rev });
    const html = await (await fetch(`${base}/`)).text();
    for (const text of ["Tier A proof", "MCP tools", "Tier B proof heading", "Edge rendered", "Read the docs"]) assert.ok(html.includes(text), `SSR missing ${text}`);
    const current = await good("GET", "/api/pages/home");
    await good("POST", "/api/sectors/install/redirects-manager", { pinned: true });
    const slash = await call("POST", "/api/sectors/redirects-manager/rules", { from: "/go-away", to: "/\\evil.example" });
    assert.equal(slash.status, 400, `backslash redirect -> ${slash.status}`);
    for (const bad of [{ type: "text", text: "<script>alert(1)</script>" }, { type: "button", text: "x", href: "javascript:alert(1)" }, { type: "iframe", text: "x" }]) {
      const r = await call("PUT", "/api/pages/home", { _rev: current._rev, draftSections: [...current.draftSections, { id: "bad", type: "block-tree", props: { tree: { type: "stack", children: [bad] } } }] });
      assert.ok([400, 422].includes(r.status), `${JSON.stringify(bad)} -> ${r.status}`);
    }
  });

  await check("custom Sector is created in under 100 ms and works with record CRUD", async () => {
    const t0 = performance.now();
    const made = await good("POST", "/api/sectors/custom", { slug: "fleet-routes", name: "Fleet Routes", description: "Delivery routes", fields: [{ key: "name", label: "Route", type: "text", required: true }, { key: "stops", label: "Stops", type: "number", min: 1 }], seed: [{ name: "North loop", stops: 6 }] });
    const wall = performance.now() - t0;
    const ms = made.ms;
    assert.ok(ms < 100, `custom Sector took ${ms} ms in the Worker`);
    assert.equal(made.slug, "fleet-routes");
    const recs = await good("GET", "/api/modules/fleet-routes/records");
    assert.equal(recs.total, 1);
    console.log(`       (custom Sector: ${ms} ms in the Worker, ${wall.toFixed(0)} ms round trip on local wrangler dev)`);
  });

  const tool = (call, extra = {}) => good("POST", "/api/operator/tool", { call, mode: "bypass", ...extra });

  await check("lazy checkpoints: a read turn captures nothing; a write turn captures only the touched rows and rewinds atomically", async () => {
    await good("POST", "/api/sectors/install/stock-manager", { pinned: true });
    await good("POST", "/api/sectors/stock-manager/items", { sku: "REW-1", name: "Rewind test", qty: 10, lowStockThreshold: 2 });
    const session = await good("POST", "/api/operator/sessions", { title: "Rewind" });
    // Plan / read-only turn: one insert, no table dump.
    const read = await good("POST", "/api/operator/checkpoints/begin", { sessionId: session.id });
    await tool({ name: "pages", args: { action: "get", slug: "home" } }, { mode: "plan", turnId: read.turnId });
    await tool({ name: "stock", args: { action: "list" } }, { mode: "plan", turnId: read.turnId });
    const readCp = await good("GET", `/api/operator/checkpoints/${read.turnId}`);
    assert.deepEqual(readCp.scopes, []);
    assert.equal(readCp.snapshotBytes, 2, "read turn snapshot must stay '{}'");
    // Write turn through the Operator tool runner.
    const { turnId } = await good("POST", "/api/operator/checkpoints/begin", { sessionId: session.id });
    const home = await good("GET", "/api/pages/home");
    const hero = home.draftSections[0];
    const before = hero.props.headline;
    const edit = await tool({ name: "pages", args: { action: "update_section", slug: "home", sectionId: hero.id, props: { headline: "Rewound away" } } }, { turnId });
    assert.deepEqual(edit.result.diff, { before: { headline: before }, after: { headline: "Rewound away" } }, "update_section returns its own before/after");
    const facts = await good("GET", "/api/settings/facts");
    const versionFact = facts.find((f) => f.key === "version");
    await tool({ name: "site_config", args: { action: "update_fact", key: "version", value: "9.9.9" } }, { turnId });
    await tool({ name: "stock", args: { action: "set", sku: "REW-1", qty: 1 } }, { turnId, approved: true });
    await tool({ name: "pages", args: { action: "update_section", slug: "home", sectionId: hero.id, props: { headline: "Second edit" } } }, { turnId });
    const cp = await good("GET", `/api/operator/checkpoints/${turnId}`);
    assert.deepEqual([...cp.scopes].sort(), ["sektor_facts:key:version", "sektor_pages:slug:home", "sektor_stock_items:sku:REW-1"]);
    assert.ok(cp.snapshotBytes < 60_000, `scoped snapshot ${cp.snapshotBytes} bytes`);
    await good("POST", `/api/operator/checkpoints/${turnId}/commit`, { touched: ["page:home", "fact:version", "stock:REW-1"] });
    const rew = await good("POST", `/api/operator/checkpoints/${turnId}/rewind`);
    assert.equal(rew.rewound, true);
    assert.deepEqual((await good("GET", "/api/pages/home")).draftSections[0].props.headline, before);
    assert.equal((await good("GET", "/api/settings/facts")).find((f) => f.key === "version").value, versionFact.value);
    assert.equal((await good("GET", "/api/sectors/stock-manager/items")).items.find((i) => i.sku === "REW-1").qty, 10);
    assert.equal((await good("GET", "/api/sectors/stock-manager/movements")).filter((m) => m.sku === "REW-1" && m.source !== "create" && m.delta === -9).length, 0, "movement from the rewound turn removed");
    assert.equal((await call("GET", "/api/auth/me")).status, 200);
    assert.equal((await call("POST", `/api/operator/checkpoints/${turnId}/rewind`)).status, 409);
    console.log(`       (read turn snapshot ${readCp.snapshotBytes} B, write turn ${cp.snapshotBytes} B across ${cp.scopes.length} scopes)`);
  });

  await check("v2.3 actions: update_theme with APCA gate, repo search, deletes obey modes, worktree branch never touches draft_sections", async () => {
    const theme = await good("GET", "/api/settings/theme");
    const changed = await tool({ name: "site_config", args: { action: "update_theme", tokens: { radius: theme.tokens.radius === 8 ? 6 : 8 } } });
    assert.equal(changed.result.committed, true);
    const blocked = await call("POST", "/api/operator/tool", { call: { name: "site_config", args: { action: "update_theme", tokens: { ink: theme.tokens.canvas } } }, mode: "bypass" });
    assert.equal(blocked.status, 422, JSON.stringify(blocked.json).slice(0, 200));
    const search = await tool({ name: "repo_code", args: { action: "search", query: "sektor.schema", maxMatches: 5 } }, { mode: "plan" });
    assert.ok(search.result.matches.length > 0 && search.result.matches.length <= 5);
    assert.ok(search.result.matches.every((m) => typeof m.path === "string" && m.line > 0));
    // Destructive: denied in plan, asks in auto, runs in bypass.
    await tool({ name: "pages", args: { action: "create", slug: "gate-delete", title: "Gate delete" } }, { mode: "auto" });
    const del = { name: "pages", args: { action: "delete", slug: "gate-delete" } };
    assert.equal((await call("POST", "/api/operator/tool", { call: del, mode: "plan" })).status, 403);
    assert.equal((await call("POST", "/api/operator/tool", { call: del, mode: "auto" })).status, 403);
    assert.equal((await tool(del, { mode: "auto", approved: true })).result.deleted, true);
    assert.equal((await call("GET", "/api/pages/gate-delete")).status, 404);
    for (const name of ["blog", "sectors"]) {
      const action = name === "blog" ? "delete" : "delete_record";
      assert.equal((await call("POST", "/api/operator/tool", { call: { name, args: { action, slug: "x", id: "y" } }, mode: "auto" })).status, 403, `${name}.${action} must ask in auto`);
    }
    // Worktree branch: section edits land in the branch only.
    const home = await good("GET", "/api/pages/home");
    await good("POST", "/api/agents/branches", { slug: "gate-wt", label: "Gate worktree", pages: ["home"] });
    const branch = { branch: "gate-wt" };
    await tool({ name: "sections", args: { action: "add", slug: "home", section: { type: home.draftSections[0].type, id: "wt-added" } } }, branch);
    await tool({ name: "sections", args: { action: "move", slug: "home", sectionId: "wt-added", index: 0 } }, branch);
    await tool({ name: "pages", args: { action: "set_seo", slug: "home", seo: { title: "Worktree SEO title for the home page" } } }, branch);
    await tool({ name: "sections", args: { action: "remove", slug: "home", sectionId: home.draftSections.at(-1).id } }, branch);
    const after = await good("GET", "/api/pages/home");
    assert.equal(after._rev, home._rev, "draft revision moved");
    assert.deepEqual(after.draftSections, home.draftSections, "draft_sections changed in worktree mode");
    const inBranch = await tool({ name: "pages", args: { action: "get", slug: "home" } }, branch);
    assert.equal(inBranch.result.sections[0].id, "wt-added");
    assert.equal(inBranch.result.seo.title, "Worktree SEO title for the home page");
    assert.ok(!inBranch.result.sections.some((s) => s.id === home.draftSections.at(-1).id));
  });

  await check("multi-model providers: fetch-models (mock) normalises, profiles keep enabled models + default, stream accepts only enabled overrides", async () => {
    const fetched = await good("POST", "/api/operator/profiles/fetch-models", { provider: "openrouter", apiKey: "sk-or-test" });
    assert.ok(fetched.models.length >= 2 && fetched.models.every((m) => typeof m.id === "string" && typeof m.name === "string"));
    const profile = await good("POST", "/api/operator/profiles", { name: "Router", provider: "openrouter", apiKey: "sk-or-test", enabledModels: fetched.models.map((m) => m.id), defaultModel: fetched.models[1].id });
    assert.deepEqual(profile.enabledModels.slice().sort(), fetched.models.map((m) => m.id).sort());
    assert.equal(profile.defaultModel, fetched.models[1].id);
    assert.equal(profile.model, fetched.models[1].id, "legacy model column mirrors the default");
    const legacy = await good("POST", "/api/operator/profiles", { name: "Legacy", provider: "openai", model: "gpt-legacy", apiKey: "sk-x" });
    assert.deepEqual(legacy.enabledModels, ["gpt-legacy"]);
    assert.equal(legacy.defaultModel, "gpt-legacy");
    const edited = await good("PUT", `/api/operator/profiles/${profile.id}`, { defaultModel: fetched.models[0].id, enabledModels: [fetched.models[0].id] });
    assert.deepEqual(edited.enabledModels, [fetched.models[0].id]);
    assert.equal((await good("POST", "/api/operator/profiles/fetch-models", { profileId: profile.id })).models.length, fetched.models.length);
    const session = await good("POST", "/api/operator/sessions", { title: "Models" });
    const body = { sessionId: session.id, profileId: profile.id, system: "x", messages: [{ role: "user", text: "hi" }], tools: false };
    assert.equal((await good("POST", "/api/operator/stream?preview=1", { ...body, model: fetched.models[0].id })).model, fetched.models[0].id);
    assert.equal((await call("POST", "/api/operator/stream?preview=1", { ...body, model: "not-enabled" })).status, 400);
    assert.equal((await call("POST", "/api/operator/profiles", { name: "Empty", provider: "openai" })).status, 422);
  });

  await check("repo API: tree map < 600 tokens, secrets 403, direct main 403 until enabled, core paths 403", async () => {
    const tree = await good("GET", "/api/repo/tree");
    assert.ok(tree.mapTokens > 0 && tree.mapTokens < 600, `map ${tree.mapTokens} tokens`);
    assert.ok(!tree.entries.some((e) => /\.env|pnpm-lock/.test(e.path)), "secret or lockfile listed");
    assert.equal((await good("GET", "/api/repo/tree")).cached, true);
    const file = await good("GET", "/api/repo/file?path=apps/sektor/sektor.schema.json&start=1&end=5");
    assert.equal(file.class, "site");
    assert.equal(file.endLine, 5);
    for (const path of [".env", "apps/sektor/.dev.vars", "../etc/passwd", ".git/config"]) assert.equal((await call("GET", `/api/repo/file?path=${encodeURIComponent(path)}`)).status, 403, path);
    const site = { message: "Tweak copy", files: [{ path: "apps/sektor/src/pages/about.astro", content: "---\n---\n<p>About</p>\n" }] };
    const branch = await good("POST", "/api/repo/commit", { ...site, dryRun: true });
    assert.equal(branch.target, "branch");
    assert.equal((await call("POST", "/api/repo/commit", { ...site, target: "direct_main" })).status, 403);
    await good("PUT", "/api/repo/config", { allowDirectMainCommit: true });
    assert.equal((await good("POST", "/api/repo/commit", { ...site, target: "direct_main", dryRun: true })).target, "direct_main");
    await good("PUT", "/api/repo/config", { allowDirectMainCommit: false });
    assert.equal((await call("POST", "/api/repo/commit", { message: "core", files: [{ path: "packages/core/src/index.ts", content: "x" }] })).status, 403);
    console.log(`       (repo map: ${tree.mapTokens} tokens)`);
  });

  await check("no unexpected server errors were logged", () => {
    assert.doesNotMatch(log(), /Unhandled|TypeError|ReferenceError/);
  });
}, { vars: { SEKTOR_MOCK_LLM: "1", SEKTOR_MOCK_GITHUB: "1" } });

console.log(`\nGate 3 passed: ${passed} checks.`);
