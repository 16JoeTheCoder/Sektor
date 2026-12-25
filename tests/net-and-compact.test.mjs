// Unit checks with stubbed fetch: safeFetch refuses 3xx via redirect "manual" (Workers reject "error"),
// and Operator tool results are compacted to valid JSON under 12k characters.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { root } from "./harness.mjs";

const out = mkdtempSync(join(tmpdir(), "sektor-unit-"));
try {
  await build({ entryPoints: { net: join(root, "apps/sektor/src/server/net.ts"), core: join(root, "packages/core/src/index.ts") }, bundle: true, format: "esm", platform: "neutral", outdir: out, outExtension: { ".js": ".mjs" }, logLevel: "error", mainFields: ["module", "main"] });
  const net = await import(pathToFileURL(join(out, "net.mjs")).href);
  const core = await import(pathToFileURL(join(out, "core.mjs")).href);
  let seen = null;
  globalThis.fetch = async (url, init) => { seen = init; return new Response(null, { status: 302, headers: { Location: "http://169.254.169.254/" } }); };
  await assert.rejects(net.safeFetch("https://example.com/hook", { method: "POST" }), (error) => {
    assert.equal(error.status, 400);
    assert.match(error.message, /unexpected redirect \(3xx\)/);
    return true;
  });
  assert.equal(seen.redirect, "manual", "safeFetch must use redirect: manual");
  assert.ok(seen.signal instanceof AbortSignal, "safeFetch must time-box the request");
  globalThis.fetch = async () => new Response("{}", { status: 200 });
  assert.equal((await net.safeFetch("https://example.com/ok")).status, 200);
  await assert.rejects(net.safeFetch("http://127.0.0.1/x"), /HTTPS|public|private|URL/i);
  console.log("  ok   safeFetch uses redirect: manual, refuses 3xx with a 400, keeps the SSRF guard");

  const big = { items: Array.from({ length: 900 }, (_, i) => ({ id: `rec_${i}`, body: "x".repeat(400) })), note: "y".repeat(30_000) };
  const compacted = core.compactToolResult(big);
  const text = JSON.stringify(compacted);
  assert.ok(text.length <= 12_000, `${text.length} chars`);
  assert.doesNotThrow(() => JSON.parse(text));
  assert.equal(compacted.items.truncated, true);
  assert.equal(compacted.items.totalCount, 900);
  assert.match(compacted.note, /… \[truncated\]$/);
  assert.deepEqual(core.compactToolResult({ small: [1, 2, 3] }), { small: [1, 2, 3] });
  console.log(`  ok   compactToolResult keeps valid JSON (${text.length} chars, arrays summarised, strings cut cleanly)`);
} finally {
  rmSync(out, { recursive: true, force: true });
}
console.log("\nUnit checks passed: 2.");
