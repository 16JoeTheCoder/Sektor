// Gate 3: Full 5-Turn Live AI Agent Stress Test against POST /mcp.
import assert from "node:assert/strict";
import { withWorker } from "./harness.mjs";

let turns = 0;
const step = async (name, fn) => {
  try { await fn(); turns++; console.log(`  ok   ${name}`); }
  catch (err) { console.error(`  FAIL ${name}`); throw err; }
};

await withWorker(async ({ base }) => {
  const api = async (method, path, body, cookie = "") => {
    const headers = { Origin: base, ...(cookie ? { Cookie: cookie } : {}) };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, res, json: await res.json() };
  };

  // Setup owner, login, install product-catalogue + lead-forms, mint scoped mcp:tools:sektor token
  await api("POST", "/api/auth/setup", { name: "Owner", email: "owner@example.test", password: "correct horse battery" });
  const login = await api("POST", "/api/auth/login", { email: "owner@example.test", password: "correct horse battery" });
  assert.equal(login.status, 200);
  const cookie = login.res.headers.get("set-cookie").split(";")[0];

  assert.equal((await api("POST", "/api/sectors/install/product-catalogue", { pinned: true }, cookie)).json.ok, true);
  assert.equal((await api("POST", "/api/sectors/install/lead-forms", { pinned: true }, cookie)).json.ok, true);

  const tokRes = await api("POST", "/api/tokens", { name: "Gate 3 Agent", scopes: ["mcp:tools:sektor"] }, cookie);
  assert.equal(tokRes.json.ok, true);
  const bearer = tokRes.json.data.token;

  const rpc = async (method, params) => {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${bearer}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: turns + 1, method, params }),
    });
    return { status: res.status, json: await res.json() };
  };
  const callTool = async (name, args) => {
    const r = await rpc("tools/call", { name, arguments: args });
    return { httpStatus: r.status, result: r.json.result, error: r.json.error, data: r.json.result?.structuredContent };
  };

  console.log("Gate 3 — 5-Turn Live AI Agent MCP Stress Test");

  let l0Tokens = 0;
  await step("Turn 1: initialize, tools/list === exact 5 tools, site_brief L0 <= 380 tok with 2 Sectors installed", async () => {
    const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "gate3-agent", version: "2.1.0" } });
    assert.ok(init.json.result?.serverInfo);
    const list = await rpc("tools/list", {});
    assert.deepEqual(list.json.result.tools.map((t) => t.name), ["site_brief", "cms_read", "cms_patch", "cms_verify", "cms_memory"]);

    const brief = await callTool("site_brief", { refresh: true });
    assert.ok(!brief.result.isError, JSON.stringify(brief.result));
    const overview = (await api("GET", "/api/agents/overview", undefined, cookie)).json.data;
    l0Tokens = overview.briefTokens;
    const briefText = brief.result.content[0].text;
    assert.ok(l0Tokens > 0 && l0Tokens <= 380, `L0 brief exceeded budget: ${l0Tokens} tokens`);
    assert.match(briefText, /product-catalogue|sectors/i, "site_brief should reflect installed sectors");
    console.log(`       (L0 brief with 2 Sectors installed: ${l0Tokens} / 380 tokens)`);
  });

  let homeRev = 0;
  let themeRev = 0;
  await step("Turn 2: cms_read inspects home schema, home page, theme, and product-catalogue records", async () => {
    const schema = await callTool("cms_read", { target: "schema", id: "hero" });
    assert.ok(!schema.result.isError);
    assert.ok(JSON.stringify(schema.data).includes("headline"));

    const home = await callTool("cms_read", { target: "page", slug: "home", draft: true });
    assert.ok(!home.result.isError);
    homeRev = home.data._rev;
    assert.ok(typeof homeRev === "number" && homeRev >= 1);

    const theme = await callTool("cms_read", { target: "theme" });
    assert.ok(!theme.result.isError);
    themeRev = theme.data._rev;

    const recs = await callTool("cms_read", { target: "records", slug: "product-catalogue", limit: 10 });
    assert.ok(!recs.result.isError);
    assert.ok(Array.isArray(recs.data.records));
  });

  let headlineSnapshotId = "";
  const agentHeadline = "Agent-verified Worker headline";
  await step("Turn 3: cms_patch enforces 3 guards (stale _rev, APCA contrast, dryRun) then commits home edit + product-catalogue SKU", async () => {
    // Guard 1: Stale _rev rejected (REV_CONFLICT / isError)
    const stale = await callTool("cms_patch", {
      mode: "page", slug: "home", _rev: homeRev + 99,
      ops: [{ op: "replace", path: "/sections/0/props/headline", value: "Should fail stale rev" }],
    });
    assert.equal(stale.result.isError, true, "Stale _rev must fail");
    assert.match(JSON.stringify(stale.result), /REV_CONFLICT|409|conflict|changed/i);

    // Guard 2: Low-contrast APCA theme rejected
    const themeBefore = (await callTool("cms_read", { target: "theme" })).data;
    const badContrast = await callTool("cms_patch", {
      mode: "theme", _rev: themeRev,
      ops: [{ op: "replace", path: "/ink", value: themeBefore.tokens.canvas }],
    });
    assert.equal(badContrast.result.isError, true, "Low-contrast APCA theme edit must fail");
    assert.match(JSON.stringify(badContrast.result), /CONTRAST|APCA|contrast/i);

    // Guard 3: dryRun returns diff with 0 DB write
    const dry = await callTool("cms_patch", {
      mode: "page", slug: "home", _rev: homeRev, dryRun: true,
      ops: [{ op: "replace", path: "/sections/0/props/headline", value: agentHeadline }],
    });
    assert.ok(!dry.result.isError);
    assert.equal(dry.data.dryRun, true);
    assert.equal(dry.data.committed, false);
    assert.ok(dry.data.changes.length >= 1);
    const revCheck = (await callTool("cms_read", { target: "page", slug: "home", draft: true })).data._rev;
    assert.equal(revCheck, homeRev, "dryRun must not mutate D1");

    // Real commit on home headline (draft first, verified & published in Turn 4)
    const committed = await callTool("cms_patch", {
      mode: "page", slug: "home", _rev: homeRev, publish: false, label: "Gate 3 headline update",
      ops: [{ op: "replace", path: "/sections/0/props/headline", value: agentHeadline }],
    });
    assert.ok(!committed.result.isError, JSON.stringify(committed.result));
    assert.equal(committed.data.committed, true);
    headlineSnapshotId = committed.data.snapshotId;
    homeRev = committed.data._rev;

    // Insert real SKU into product-catalogue via mode: "record"
    const skuRes = await callTool("cms_patch", {
      mode: "record", slug: "product-catalogue", _rev: 0,
      ops: [{
        op: "add", path: "",
        value: {
          sku: "KAI-MCP-001", name: "Fleet Pro 215/60 R16", brand: "Kairos",
          category: "commercial", size_spec: "215/60 R16", price: 1490000,
          stock_status: "in_stock", featured: true,
        },
      }],
    });
    assert.ok(!skuRes.result.isError, JSON.stringify(skuRes.result));
    assert.equal(skuRes.data.committed, true);
    const pubCat = (await fetch(`${base}/api/public/sectors/product-catalogue`).then((r) => r.json())).data;
    assert.ok(pubCat.records.some((r) => r.data.sku === "KAI-MCP-001"), "Inserted SKU must appear in public sector feed");
  });

  await step("Turn 4: cms_verify scores >= 90 and publish renders new headline on live GET / SSR HTML", async () => {
    const verify = await callTool("cms_verify", { scope: "page", slug: "home" });
    assert.ok(!verify.result.isError, JSON.stringify(verify.result));
    assert.equal(verify.data.passed, true);
    assert.ok(verify.data.score >= 90, `Expected launchScore >= 90, got ${verify.data.score}`);

    // Publish via cms_patch (idempotent test op + publish: true)
    const pub = await callTool("cms_patch", {
      mode: "page", slug: "home", _rev: homeRev, publish: true, label: "Gate 3 publish",
      ops: [{ op: "replace", path: "/sections/0/props/headline", value: agentHeadline }],
    });
    assert.ok(!pub.result.isError, JSON.stringify(pub.result));
    assert.equal(pub.data.published, true);
    headlineSnapshotId = pub.data.snapshotId || headlineSnapshotId;

    const liveHtml = await fetch(`${base}/`).then((r) => r.text());
    assert.match(liveHtml, new RegExp(agentHeadline));
  });

  await step("Turn 5: cms_memory cascades canonical fact to live SSR HTML and flight_rollback cleanly reverts GET /", async () => {
    const factCascade = await callTool("cms_memory", { action: "update_fact", key: "version", value: "2.1.0-agent" });
    assert.ok(!factCascade.result.isError, JSON.stringify(factCascade.result));
    const afterFact = await fetch(`${base}/`).then((r) => r.text());
    assert.match(afterFact, /2\.1\.0-agent/);
    await callTool("cms_memory", { action: "update_fact", key: "version", value: "2.1.0" });

    // Roll back the published headline edit (roll back both Turn 4 & Turn 3 snapshots if distinct)
    const sessions = await callTool("cms_memory", { action: "flight_sessions", limit: 10 });
    assert.ok(!sessions.result.isError);
    const pageSnaps = (sessions.data.snapshots ?? sessions.data ?? []).filter((s) => s.target === "page:home" && !s.rolledBackAt);
    assert.ok(pageSnaps.length >= 1);
    for (const snap of pageSnaps) {
      const rb = await callTool("cms_memory", { action: "flight_rollback", id: snap.id });
      assert.ok(!rb.result.isError, JSON.stringify(rb.result));
    }

    const revertedHtml = await fetch(`${base}/`).then((r) => r.text());
    assert.match(revertedHtml, /Breaks in sectors\./);
    assert.doesNotMatch(revertedHtml, new RegExp(agentHeadline));
  });

  console.log(`\nGate 3 passed: ${turns}/5 MCP agent turns verified. L0 brief: ${l0Tokens} tokens.`);
});
