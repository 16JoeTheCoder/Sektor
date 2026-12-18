/**
 * Pass 2 non-vacuous end-to-end suite (T1-T10). Real `node:sqlite` database shared by the
 * EmDash contract host and Sektor's tables, the real plugin from `createSektorPlugin()`
 * with the real starter site config, invoked ONLY through its private routes, hooks, cron,
 * the real edge middleware and the real `sektor` CLI binary. No core logic is mocked;
 * T7 injects binding-shaped fakes (the real `SektorSiteCoordinator` class backs the DO).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { PASS2_BUDGETS, estimateTokens, estimateToolSchemaTokens, stableHash, type SiteBriefL0 } from "@sektor/core";
import type { ResolvedPlugin } from "emdash";
import type { APIContext } from "astro";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import site from "../../../templates/starter/src/sektor/site";
import seed from "../../../templates/starter/seed/seed.json";
import { SektorSiteCoordinator, createAdapterRegistry, type BrowserLauncher } from "../src/adapters/index.js";
import { toPageDocument } from "../src/content/pages.js";
import { SektorRepository } from "../src/db/repository.js";
import { openNodeSqlite, type NodeSqliteHandle } from "../src/db/node-sqlite.js";
import { sektorEdgeMiddleware, type SektorLocals } from "../src/edge/index.js";
import { SEKTOR_MCP_SCOPE, SEKTOR_TOOL_NAMES, TOOL_DEFINITIONS, type SektorToolName } from "../src/mcp/tools.js";
import { createSektorPlugin } from "../src/plugin.js";
import { sentinelRuntime } from "../src/sentinel/service.js";
import { assertSiteConfig, pathFor } from "../src/site-config.js";
import { ContractHost } from "./harness/host.js";

const here = dirname(fileURLToPath(import.meta.url));
const starterRoot = resolve(here, "../../../templates/starter");
const cliBin = resolve(here, "../../cli/dist/cli.js");

type Json = Record<string, unknown>;
interface SeedPage {
	slug: string;
	status: "published" | "draft";
	data: Record<string, unknown>;
}
const meta = { source: "human", updatedAt: "2026-12-01T00:00:00.000Z" };
const REASONS: string[] = [];
const reason = (text: string) => {
	REASONS.push(text);
	return text;
};

const config = assertSiteConfig(site);
const ENV: Record<string, unknown> = {};
let workDir: string;
let sqlite: NodeSqliteHandle;
let host: ContractHost;
let plugin: ResolvedPlugin;
let session = "default";

async function call(target: ResolvedPlugin, name: SektorToolName, input: unknown, options: { role?: number; session?: string } = {}): Promise<Json> {
	const definition = TOOL_DEFINITIONS.find((candidate) => candidate.name === name);
	if (!definition) throw new Error(`unknown tool ${name}`);
	const route = target.routes[definition.route];
	if (!route) throw new Error(`route ${definition.route} missing`);
	const ctx = host.routeContext(input, { via: "mcp", ...(options.role !== undefined ? { role: options.role } : {}) });
	const request = new Request("https://site.test/_emdash/api/mcp", { method: "POST", headers: { "mcp-session-id": options.session ?? session } });
	return (await route.handler({ ...ctx, request })) as Json;
}
const tool = (name: SektorToolName, input: unknown, options: { role?: number; session?: string } = {}) => call(plugin, name, input, options);
const memory = (action: string, payload: Json = {}, extra: Json = {}) => tool("cms_memory", { action, payload, ...extra });

function rows<T>(sql: string, ...params: Array<string | number>): T[] {
	return sqlite.database.prepare(sql).all(...params) as T[];
}
const kvGeneration = () => Number(JSON.parse(rows<{ value_json: string }>(`SELECT value_json FROM _host_kv WHERE key = 'cache:sektor:brief:generation'`)[0]?.value_json ?? '"0"'));
const snapshotCount = () => rows<{ n: number }>(`SELECT COUNT(*) AS n FROM sektor_snapshots`)[0]?.n ?? 0;
const draft = (slug: string) => host.storedDraft("pages", slug) as { title: string; sections: Array<{ id: string; props: Json; meta: Json }> };
const repo = () => new SektorRepository(sqlite.driver);

function middleware(env: Record<string, unknown> = ENV) {
	return sektorEdgeMiddleware({
		site: config,
		deps: {
			repo: async () => repo(),
			env: async () => env,
			now: () => new Date(host.now()),
			listPublishedPages: async () => host.publishedEntries("pages").map((item) => ({ collection: "pages", document: toPageDocument(item, item.data, "sections") })),
			findPublishedPage: async (path) => {
				const item = host.publishedEntries("pages").find((entry) => pathFor(config, "pages", entry.slug ?? entry.id) === path);
				return item ? { collection: "pages", document: toPageDocument(item, item.data, "sections") } : null;
			},
			loadFacts: async () => ({ ...config.seedFacts, ...(await repo().getFacts()) }),
		},
	});
}

async function runEdge(handler: ReturnType<typeof middleware>, url: string, init: RequestInit = {}, upstream: () => Response = () => new Response("<!doctype html><main>ok</main>", { status: 200, headers: { "content-type": "text/html" } })) {
	const locals: { sektor?: SektorLocals } = {};
	const context = { request: new Request(url, init), locals } as unknown as APIContext;
	const response = (await handler(context, async () => upstream())) as Response;
	return { response, locals };
}

function runCli(args: string[]) {
	const result = spawnSync(process.execPath, [cliBin, "brain", "sync", "--root", starterRoot, "--json", ...args], { encoding: "utf8" });
	return { status: result.status, report: JSON.parse(result.stdout) as { ok: boolean; changes: { toDb: number; toFile: number }; conflicts: Array<{ kind: string; key: string; reason: string }>; errors: string[] } };
}

beforeAll(() => {
	workDir = mkdtempSync(join(tmpdir(), "sektor-pass2-"));
	sqlite = openNodeSqlite(join(workDir, "site.db"));
	host = new ContractHost(sqlite.database);
	for (const page of (seed as { content: { pages: SeedPage[] } }).content.pages) host.seed("pages", { slug: page.slug, status: page.status, data: page.data });
	host.seed("pages", {
		slug: "blog-agents",
		status: "published",
		data: {
			title: "How agents edit typed sections safely",
			excerpt: "A field guide to letting coding agents edit typed sections, canonical facts and policy-gated drafts without breaking a site.",
			sections: [
				{ id: "hero_blog01", type: "hero", version: 2, props: { headline: "Agents editing typed sections", subheadline: "Why typed sections and policy gates keep agent edits safe.", primaryCta: { label: "See pricing", href: "/pricing" }, align: "left" }, meta },
			],
		},
	});
	host.seed("pages", {
		slug: "agents-launch",
		status: "published",
		data: {
			title: "Launching agent sections and policy gates",
			excerpt: "Sektor now ships agent-ready typed sections, branch previews and a policy gate that blocks unsafe edits before publish.",
			sections: [{ id: "hero_launch1", type: "hero", version: 2, props: { headline: "Agent sections are live", primaryCta: { label: "Pricing", href: "/pricing" }, align: "left" }, meta }],
		},
	});
	plugin = createSektorPlugin({ site: config, sql: () => sqlite.driver, now: () => new Date(host.now()), env: () => ENV });
	host.attach(plugin);
});

afterAll(() => {
	sqlite.close();
	rmSync(workDir, { recursive: true, force: true });
});

describe("Sektor Pass 2 end-to-end invariants", () => {
	it("T1 — O(1) slug index (zero collection scans) + tombstone brain sync without resurrection", async () => {
		session = "t1";
		const brief = await tool("site_brief", {});
		expect(brief.ok).toBe(true);
		const indexed = rows<{ slug: string; status: string }>(`SELECT slug, status FROM sektor_slug_index ORDER BY slug`);
		expect(indexed).toEqual(expect.arrayContaining([{ slug: "home", status: "published" }, { slug: "pricing", status: "published" }]));

		const originalList = host.content.list;
		let listCalls = 0;
		host.content.list = async (...args) => {
			listCalls++;
			return originalList(...args);
		};
		try {
			const l1 = await tool("cms_read", { target: "page", slug: "pricing", depth: "L1" });
			expect(l1.ok).toBe(true);
			await tool("cms_read", { target: "section", slug: "pricing", sectionId: "pricing_price02", depth: "L2" });
			const patched = await tool("cms_patch", { mode: "patch", slug: "pricing", expectedRev: l1._rev, ops: [{ op: "replace", path: "/sections/1/props/heading", value: "Simple pricing that scales with every edit" }], reason: reason("Tighten pricing heading wording") });
			expect(patched.ok).toBe(true);
			const audit = await tool("cms_verify", { slug: "pricing", action: "audit" });
			expect(audit.ok).toBe(true);
			expect(listCalls).toBe(0);
			// Lazy self-heal: a row missing from the index costs exactly one scan, then is O(1) again.
			sqlite.database.prepare(`DELETE FROM sektor_slug_index WHERE slug = 'pricing'`).run();
			expect((await tool("cms_read", { target: "page", slug: "pricing", depth: "L1" })).ok).toBe(true);
			expect(listCalls).toBe(1);
			expect(rows(`SELECT 1 FROM sektor_slug_index WHERE slug = 'pricing'`)).toHaveLength(1);
			await tool("cms_read", { target: "page", slug: "pricing", depth: "L1" });
			expect(listCalls).toBe(1);
		} finally {
			host.content.list = originalList;
		}

		// Tombstones: a decision deleted in Git propagates to D1 and is never resurrected.
		const dbPath = join(workDir, "site.db");
		const dir = join(workDir, "brain-t1");
		expect((await memory("write_decision", { ruleKey: "pricing.no-annual", content: reason("Never show an annual discount toggle on pricing") }, { scopeSlug: "pricing" })).ok).toBe(true);
		expect(runCli(["--direction", "pull", "--db", dbPath, "--dir", dir]).status).toBe(0);
		const decisionsPath = join(dir, "decisions.json");
		const decisions = JSON.parse(readFileSync(decisionsPath, "utf8")) as Array<{ ruleKey: string }>;
		expect(decisions.map((decision) => decision.ruleKey)).toContain("pricing.no-annual");
		writeFileSync(decisionsPath, `${JSON.stringify(decisions.filter((decision) => decision.ruleKey !== "pricing.no-annual"), null, 2)}\n`);
		const deleted = runCli(["--direction", "both", "--db", dbPath, "--dir", dir]);
		expect(deleted.status).toBe(0);
		expect(deleted.report.changes.toDb).toBe(1);
		expect(rows(`SELECT 1 FROM sektor_memory_decisions WHERE rule_key = 'pricing.no-annual'`)).toHaveLength(0);
		expect(rows<{ entity_key: string }>(`SELECT entity_key FROM sektor_brain_tombstones WHERE kind = 'decision'`).map((row) => row.entity_key)).toContain("pricing::pricing.no-annual");
		expect(JSON.parse(readFileSync(join(dir, "tombstones.json"), "utf8"))).toEqual([expect.objectContaining({ kind: "decision", key: "pricing::pricing.no-annual" })]);
		const again = runCli(["--direction", "both", "--db", dbPath, "--dir", dir]);
		expect(again.report.changes).toEqual({ toDb: 0, toFile: 0 });
		expect(rows(`SELECT 1 FROM sektor_memory_decisions WHERE rule_key = 'pricing.no-annual'`)).toHaveLength(0);

		// DB-side delete (`forget`) removes it from the files; edit-vs-delete is a conflict.
		await memory("write_decision", { ruleKey: "brand.voice-two", content: reason("Second voice rule written by an agent") });
		await memory("write_decision", { ruleKey: "brand.contested", content: reason("Rule edited in Git while deleted in D1") });
		expect(runCli(["--direction", "pull", "--db", dbPath, "--dir", dir]).status).toBe(0);
		expect((await memory("forget", { kind: "decision", key: "brand.voice-two" })).deleted).toBe(true);
		const pulledDelete = runCli(["--direction", "both", "--db", dbPath, "--dir", dir]);
		expect(pulledDelete.status).toBe(0);
		expect(readFileSync(decisionsPath, "utf8")).not.toContain("brand.voice-two");
		const contested = JSON.parse(readFileSync(decisionsPath, "utf8")) as Array<{ ruleKey: string; content: string }>;
		for (const decision of contested) if (decision.ruleKey === "brand.contested") decision.content = "Edited in Git after the database deleted it";
		writeFileSync(decisionsPath, `${JSON.stringify(contested, null, 2)}\n`);
		await memory("forget", { kind: "decision", key: "brand.contested" });
		const conflict = runCli(["--direction", "both", "--db", dbPath, "--dir", dir]);
		expect(conflict.status).toBe(1);
		expect(conflict.report.conflicts).toEqual([expect.objectContaining({ kind: "decision", key: "*::brand.contested", reason: expect.stringContaining("deleted in the database") })]);
	});

	it("T2 — D1 CoW branch, signed noindex preview, 403 on tampering, 3-way merge + exact conflicts", async () => {
		session = "t2";
		const created = await memory("branch_create", { branch: "spring-sale", pages: ["home"] });
		expect(created).toMatchObject({ ok: true, forked: ["home"] });
		const productionBefore = JSON.stringify(draft("home"));
		const branchRead = await tool("cms_read", { target: "page", slug: "home", depth: "L1", branch: "spring-sale" });
		const branchPatch = await tool("cms_patch", { mode: "patch", slug: "home", branch: "spring-sale", expectedRev: branchRead._rev, ops: [{ op: "replace", path: "/sections/0/props/headline", value: "Spring sale: ship safer agent edits" }], reason: reason("Spring sale hero headline on a branch") });
		expect(branchPatch).toMatchObject({ ok: true, production: "untouched" });
		expect(JSON.stringify(draft("home"))).toBe(productionBefore);

		// Signed preview through the real middleware.
		const preview = await memory("branch_preview_url", { branch: "spring-sale" });
		const edge = middleware();
		const good = await runEdge(edge, `https://site.test/?${String(preview.query)}`, { headers: { accept: "text/markdown" } });
		expect(good.response.status).toBe(200);
		expect(good.response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
		expect(good.response.headers.get("x-sektor-branch")).toBe("spring-sale");
		expect(await good.response.text()).toContain("Spring sale: ship safer agent edits");
		const html = await runEdge(edge, `https://site.test/?${String(preview.query)}`);
		expect(html.locals.sektor?.branch).toBe("spring-sale");
		const tampered = await runEdge(edge, `https://site.test/?${String(preview.query).replace(/sig=[^&]+/, "sig=bad")}`);
		expect(tampered.response.status).toBe(403);
		const live = await runEdge(edge, "https://site.test/", { headers: { accept: "text/markdown" } });
		expect(await live.response.text()).not.toContain("Spring sale");

		// Disjoint main edit + branch edit auto-merge.
		const mainRead = await tool("cms_read", { target: "page", slug: "home", depth: "L1" });
		const mainPatch = await tool("cms_patch", { mode: "patch", slug: "home", expectedRev: mainRead._rev, ops: [{ op: "replace", path: "/sections/1/props/heading", value: "Built for how agents really edit" }], reason: reason("Main-line features heading edit") });
		expect(mainPatch.ok).toBe(true);
		const diff = await memory("branch_diff", { branch: "spring-sale" });
		expect(diff.clean).toBe(true);
		const merged = await memory("branch_merge", { branch: "spring-sale" });
		expect(merged).toMatchObject({ ok: true, status: "merged" });
		const after = draft("home");
		expect(after.sections[0]?.props.headline).toBe("Spring sale: ship safer agent edits");
		expect(after.sections[1]?.props.heading).toBe("Built for how agents really edit");

		// Same pointer changed on both sides: exact MergeConflict[], production keeps main.
		await memory("branch_create", { branch: "conflict-test", pages: ["home"] });
		const conflictRead = await tool("cms_read", { target: "page", slug: "home", depth: "L1", branch: "conflict-test" });
		await tool("cms_patch", { mode: "patch", slug: "home", branch: "conflict-test", expectedRev: conflictRead._rev, ops: [{ op: "replace", path: "/sections/0/props/headline", value: "Branch headline A" }], reason: reason("Branch side headline") });
		const mainNow = await tool("cms_read", { target: "page", slug: "home", depth: "L1" });
		await tool("cms_patch", { mode: "patch", slug: "home", expectedRev: mainNow._rev, ops: [{ op: "replace", path: "/sections/0/props/headline", value: "Main headline B" }], reason: reason("Main side headline") });
		const conflicted = await memory("branch_merge", { branch: "conflict-test" });
		expect(conflicted).toMatchObject({ ok: false, code: "MERGE_CONFLICT" });
		expect(conflicted.conflicts).toEqual([
			expect.objectContaining({ slug: "home", sectionId: "hero_home01", pointer: "/props/headline", baseValue: "Spring sale: ship safer agent edits", mainValue: "Main headline B", branchValue: "Branch headline A" }),
		]);
		expect(draft("home").sections[0]?.props.headline).toBe("Main headline B");
	});

	it("T3 — Shadow dry-run (zero writes) + 3 causal snapshots + time-travel rollback to #1", async () => {
		session = "t3";
		const start = await tool("cms_read", { target: "page", slug: "pricing", depth: "L1" });
		const snapshotsBefore = snapshotCount();
		const storedBefore = JSON.stringify(draft("pricing"));
		const dry = await tool("cms_patch", { mode: "patch", slug: "pricing", expectedRev: start._rev, dryRun: true, ops: [{ op: "replace", path: "/sections/1/props/heading", value: "Dry run heading only" }], reason: reason("Preview a heading change") });
		expect(dry).toMatchObject({ ok: true, dryRun: true, valid: true, scoreDelta: 0 });
		expect(dry.reverseOpsPreview).toEqual(expect.arrayContaining([expect.objectContaining({ op: "replace", path: "/sections/1/props/heading" })]));
		const brokenDry = await tool("cms_patch", { mode: "patch", slug: "pricing", expectedRev: start._rev, dryRun: true, ops: [{ op: "replace", path: "/sections/2/props/cta/href", value: "/nowhere-at-all" }], reason: reason("Preview a broken link") });
		expect(brokenDry).toMatchObject({ ok: true, dryRun: true, valid: false });
		expect(brokenDry.scoreDelta).toBe(-15);
		expect(JSON.stringify(brokenDry.violations)).toContain("BROKEN_INTERNAL_LINK");
		expect(JSON.stringify(draft("pricing"))).toBe(storedBefore);
		expect(snapshotCount()).toBe(snapshotsBefore);
		expect((await tool("cms_read", { target: "page", slug: "pricing", depth: "L1" }))._rev).toBe(start._rev);

		let rev = start._rev;
		const states: string[] = [];
		const snapshotIds: string[] = [];
		for (const [index, heading] of ["Pricing v1 for agent teams", "Pricing v2 for agent teams", "Pricing v3 for agent teams"].entries()) {
			const result = await tool("cms_patch", { mode: "patch", slug: "pricing", expectedRev: rev, ops: [{ op: "replace", path: "/sections/1/props/heading", value: heading }], reason: reason(`Secret rationale number ${index} with customer@example.com`) });
			expect(result.ok).toBe(true);
			rev = result.newRev;
			snapshotIds.push(String(result.snapshotId));
			states.push(JSON.stringify(draft("pricing")));
		}
		const snaps = rows<{ id: string; parent_snapshot_id: string | null; session_id: string; tool_name: string; reverse_ops_json: string }>(`SELECT * FROM sektor_snapshots WHERE target_ref = 'pages/pricing' AND session_id = 't3' ORDER BY seq`);
		expect(snaps.map((row) => row.id)).toEqual(snapshotIds);
		expect(snaps[1]?.parent_snapshot_id).toBe(snaps[0]?.id);
		expect(snaps[2]?.parent_snapshot_id).toBe(snaps[1]?.id);
		const dump = JSON.stringify(rows(`SELECT * FROM sektor_snapshots`));
		for (const text of REASONS) expect(dump).not.toContain(text);
		expect(dump).not.toContain("customer@example.com");

		sqlite.database.prepare(`DELETE FROM sektor_facts_refs WHERE slug = 'pricing'`).run();
		const generation = kvGeneration();
		const rollback = await memory("flight_rollback", { snapshotId: snapshotIds[0] });
		expect(rollback).toMatchObject({ ok: true, restoredTo: snapshotIds[0], undone: 2 });
		expect(JSON.stringify(draft("pricing"))).toBe(states[0]);
		expect(rows(`SELECT 1 FROM sektor_facts_refs WHERE slug = 'pricing'`).length).toBeGreaterThan(0);
		expect(kvGeneration()).toBeGreaterThan(generation);
		const rollbackSnap = rows<{ tool_name: string; parent_snapshot_id: string }>(`SELECT tool_name, parent_snapshot_id FROM sektor_snapshots WHERE target_ref = 'pages/pricing' ORDER BY seq DESC LIMIT 1`)[0];
		expect(rollbackSnap).toEqual({ tool_name: "flight_rollback", parent_snapshot_id: snapshotIds[2] });
		const sessions = await memory("flight_sessions", { sessionId: "t3" });
		expect((sessions.snapshots as unknown[]).length).toBeGreaterThanOrEqual(3);
	});

	it("T4 — Edge Sentinel clusters noise into a <= 250-token Repair Packet surfaced in a <= 420-token L0", async () => {
		session = "t4";
		const edge = middleware();
		for (let i = 0; i < 5; i++) {
			const body = JSON.stringify({ r: `/?utm=${i}`, s: [{ k: "h", m: `Hydration failed at https://site.test/_astro/SavingsCalculator.A${i}b2C3d4.js:${40 + i}:${i}`, i: "calc_home03", y: "interactive-calculator", t: `Error\n at hydrate (https://site.test/_astro/client.Q${i}w2E3r4.js:1:${i * 7})` }] });
			const { response } = await runEdge(edge, "https://site.test/_sektor/telemetry", { method: "POST", body });
			expect(response.status).toBe(202);
		}
		const bad = await runEdge(edge, "https://site.test/_sektor/telemetry", { method: "POST", body: "{not json" });
		expect(bad.response.status).toBe(400);
		for (let i = 0; i < 5; i++) {
			await runEdge(edge, `https://site.test/old-pricing?ref=${i}`, { headers: { "user-agent": "Mozilla/5.0" } }, () => new Response("missing", { status: 404 }));
			await runEdge(edge, "https://site.test/wp-login.php", { headers: { "user-agent": "Mozilla/5.0" } }, () => new Response("missing", { status: 404 }));
		}
		const packets = rows<{ id: string; severity: string; occurrences: number; packet_json: string; status: string }>(`SELECT * FROM sektor_repair_packets ORDER BY last_seen_at`);
		const hydration = packets.find((row) => row.packet_json.includes('"hydration_error"'));
		const spike = packets.find((row) => row.packet_json.includes('"http_404"'));
		expect(packets.some((row) => row.packet_json.includes("wp-login"))).toBe(false);
		expect(hydration).toMatchObject({ severity: "high", occurrences: 5, status: "open" });
		expect(spike).toMatchObject({ severity: "high", occurrences: 5 });
		const packet = JSON.parse(hydration?.packet_json ?? "{}") as Json;
		expect(packet.filePath).toBe("src/sections/interactive-calculator/Component.astro");
		expect(packet.route).toBe("/");
		expect(String(packet.agentPrompt)).toContain("sektor verify --routes / --json");
		expect(estimateTokens(packet)).toBeLessThanOrEqual(PASS2_BUDGETS.repairPacketTokens);
		expect(rows(`SELECT * FROM sektor_sentinel_events`).length).toBe(10);

		const brief = await tool("site_brief", { forceRefresh: true });
		const l0 = brief.brief as SiteBriefL0;
		expect(l0.repair).toEqual(expect.arrayContaining([[hydration?.id, "hydration_error", "/", "calc_home03"]]));
		expect(estimateTokens(l0)).toBeLessThanOrEqual(PASS2_BUDGETS.l0BriefTokens);
		console.info(`[gate] L0 brief with repair alerts: ${estimateTokens(l0)} tokens; packet ${estimateTokens(packet)} tokens`);

		const unconfigured = await memory("sentinel_open_pr", { packetId: hydration?.id });
		expect(unconfigured).toMatchObject({ ok: false, code: "GITHUB_NOT_CONFIGURED" });
		const calls: string[] = [];
		sentinelRuntime.fetch = async (url, init) => {
			calls.push(`${init?.method ?? "GET"} ${url.replace("https://api.github.com/repos/acme/site", "")}`);
			const body: Json = url.endsWith("/pulls") ? { html_url: "https://github.com/acme/site/pull/7", number: 7 } : url.includes("/git/ref/") ? { object: { sha: "abc123" } } : { default_branch: "main" };
			return { ok: true, status: 200, json: async () => body };
		};
		ENV.GITHUB_TOKEN = "test-token";
		ENV.GITHUB_REPO = "acme/site";
		try {
			const opened = await memory("sentinel_open_pr", { packetId: hydration?.id });
			expect(opened).toMatchObject({ ok: true, prUrl: "https://github.com/acme/site/pull/7" });
			expect(calls).toEqual(["GET ", "GET /git/ref/heads/main", "POST /git/refs", `PUT /contents/.sektor/repairs/${String(hydration?.id)}.md`, "POST /pulls"]);
		} finally {
			delete ENV.GITHUB_TOKEN;
			delete ENV.GITHUB_REPO;
			sentinelRuntime.fetch = undefined;
		}
	});

	it("T5 — bandit SSR bucketing is sticky; Thompson cron shifts weight to B and drafts promotion at >= 95%", async () => {
		session = "t5";
		const created = await memory("bandit_create", {
			slug: "home",
			sectionId: "hero_home01",
			variants: [
				{ id: "a", label: "Control", ops: [] },
				{ id: "b", label: "Outcome headline", ops: [{ op: "replace", path: "/headline", value: "Agent edits that never break your brand" }] },
			],
			minSamples: 100,
		});
		expect(created.ok).toBe(true);
		const experimentId = String(created.experimentId);
		const edge = middleware();
		const first = await runEdge(edge, "https://site.test/");
		const cookie = first.response.headers.get("set-cookie") ?? "";
		expect(cookie).toMatch(/^sektor_vid=[a-f0-9]{32}; Path=\/; Max-Age=31536000; HttpOnly; SameSite=Lax; Secure$/);
		const assigned = first.locals.sektor?.bandit;
		expect(assigned).toMatchObject({ experimentId, sectionId: "hero_home01" });
		const vid = /sektor_vid=([a-f0-9]{32})/.exec(cookie)?.[1] ?? "";
		for (let i = 0; i < 3; i++) {
			const again = await runEdge(edge, "https://site.test/", { headers: { cookie: `sektor_vid=${vid}` } });
			expect(again.locals.sektor?.bandit?.variantId).toBe(assigned?.variantId);
			expect(again.response.headers.get("set-cookie")).toBeNull();
		}
		const seen = new Set<string>();
		for (let i = 0; i < 40; i++) {
			const visitor = await runEdge(edge, "https://site.test/", { headers: { cookie: `sektor_vid=${stableHash(`v${i}`)}${stableHash(`w${i}`)}` } });
			seen.add(visitor.locals.sektor?.bandit?.variantId ?? "?");
		}
		expect([...seen].sort()).toEqual(["a", "b"]);
		expect(rows<{ n: number }>(`SELECT COUNT(*) AS n FROM sqlite_master WHERE sql LIKE '%sektor_vid%'`)[0]?.n).toBe(0);

		// Simulated traffic through the real beacon endpoint (impressions/conversions), B >> A.
		const send = async (variant: string, event: "i" | "c", count: number) => {
			for (let sent = 0; sent < count; sent += 20) {
				const batch = Array.from({ length: Math.min(20, count - sent) }, () => ({ x: experimentId, a: variant, e: event }));
				expect((await runEdge(edge, "https://site.test/_sektor/telemetry", { method: "POST", body: JSON.stringify({ r: "/", b: batch }) })).response.status).toBe(202);
			}
		};
		await send("a", "i", 400);
		await send("a", "c", 16);
		await send("b", "i", 400);
		await send("b", "c", 72);
		const headlineBefore = draft("home").sections[0]?.props.headline;
		const cron = plugin.hooks.cron;
		if (!cron) throw new Error("cron hook missing");
		await cron.handler({ name: "sektor-bandits", scheduledAt: host.now() }, host.context());
		const status = await memory("bandit_status", { experimentId });
		const experiment = (status.experiments as Json[])[0] as { weights: Record<string, number>; winProbabilities: Record<string, number>; recommendedWinner: string | null; winner: string | null };
		expect(experiment.weights.b ?? 0).toBeGreaterThan(experiment.weights.a ?? 1);
		expect(experiment.weights.a ?? 0).toBeGreaterThanOrEqual(0.05);
		expect(experiment.winProbabilities.b ?? 0).toBeGreaterThanOrEqual(0.95);
		expect(experiment.recommendedWinner).toBe("b");
		expect(experiment.winner).toBe("b");
		const proposal = rows<{ kind: string; payload_json: string }>(`SELECT kind, payload_json FROM sektor_proposals WHERE kind = 'bandit_promotion'`)[0];
		expect(proposal?.payload_json).toContain(`"variantId":"b"`);
		expect(draft("home").sections[0]?.props.headline).toBe(headlineBefore);
	});

	it("T6 — exactly 5 MCP tools, each behind a private POST route + permission, scope mcp:tools:sektor", () => {
		const tools = plugin.mcp?.tools ?? {};
		expect(Object.keys(tools).sort()).toEqual(["cms_memory", "cms_patch", "cms_read", "cms_verify", "site_brief"]);
		expect(SEKTOR_TOOL_NAMES).toHaveLength(5);
		expect(SEKTOR_MCP_SCOPE).toBe("mcp:tools:sektor");
		for (const [name, definition] of Object.entries(tools)) {
			expect(`sektor__${name}`).toMatch(/^sektor__(site_brief|cms_read|cms_patch|cms_verify|cms_memory)$/);
			const route = plugin.routes[definition.route];
			expect(route?.methods).toEqual(["POST"]);
			expect(["content:read_drafts", "content:edit_any"]).toContain(route?.permission);
		}
		const schemaTokens = TOOL_DEFINITIONS.reduce((sum, definition) => sum + estimateToolSchemaTokens({ name: definition.name, description: definition.description, inputSchema: z.toJSONSchema(definition.input, { unrepresentable: "any" }) }), 0);
		console.info(`[gate] tools/list estimated tokens (5 tools): ${schemaTokens}`);
	});

	it("T7 — empty env boots 5 free fallbacks; binding fakes activate 5 paid seams; DO enforces blast radius", async () => {
		const free = createAdapterRegistry({}, { driver: sqlite.driver, repo: repo() });
		expect(free.status.map((status) => `${status.seam}:${status.mode}:${status.kind}`)).toEqual(["lock:free:sql", "vectorMemory:free:fts5", "visualOracle:free:cli", "workflow:free:inline", "telemetry:free:d1"]);

		const storage = new Map<string, unknown>();
		const coordinator = new SektorSiteCoordinator({ storage: { get: async (key) => storage.get(key) as never, put: async (key, value) => void storage.set(key, structuredClone(value)), delete: async (key) => storage.delete(key) } });
		const vectors = new Map<string, { id: string; values: number[]; metadata?: Record<string, string | number | boolean> }>();
		const embed = (text: string) => {
			const vector = new Array<number>(16).fill(0);
			for (const word of text.toLowerCase().match(/[a-z]{3,}/g) ?? []) {
				const bucket = Number.parseInt(stableHash(word).slice(0, 2), 16) % 16;
				vector[bucket] = (vector[bucket] ?? 0) + 1;
			}
			const norm = Math.hypot(...vector) || 1;
			return vector.map((value) => value / norm);
		};
		const points: unknown[] = [];
		const launcher: BrowserLauncher = async () => ({
			newPage: async () => {
				let width = 0;
				return {
					setViewport: async (viewport) => void (width = viewport.width),
					goto: async () => undefined,
					evaluate: async () => ({ viewportWidth: width, overflow: width < 400 ? 12 : 0, brokenImages: 0, clipped: 0, clippedCta: 0, crowded: 1, aria: { noMain: 0, headingSkips: 0, unlabeled: 0, missingAlt: 0 } }),
					on: () => undefined,
					close: async () => undefined,
				};
			},
			close: async () => undefined,
		});
		const paidEnv: Record<string, unknown> = {
			SEKTOR_COORDINATOR: { idFromName: (name: string) => name, get: () => ({ fetch: (input: string, init?: RequestInit) => coordinator.fetch(new Request(input, init)) }) },
			SEKTOR_VECTORIZE: {
				upsert: async (items: Array<{ id: string; values: number[]; metadata?: Record<string, string | number | boolean> }>) => items.forEach((item) => vectors.set(item.id, item)),
				query: async (vector: number[], options: { topK: number }) => ({ matches: [...vectors.values()].map((item) => ({ id: item.id, score: item.values.reduce((sum, value, i) => sum + value * (vector[i] ?? 0), 0), metadata: item.metadata })).sort((a, b) => b.score - a.score).slice(0, options.topK) }),
			},
			AI: { run: async (_model: string, input: { text: string[] }) => ({ data: input.text.map(embed) }) },
			BROWSER: { fetch: () => undefined },
			SEKTOR_WORKFLOW: { create: async () => ({ id: "wf_1", status: async () => ({ status: "queued" }) }), get: async (id: string) => ({ id, status: async () => ({ status: "complete", output: { proposals: 1 } }) }) },
			SEKTOR_ANALYTICS: { writeDataPoint: (point: unknown) => void points.push(point) },
			CF_IMAGES_DELIVERY_URL: "https://img.site.test",
		};
		const paid = createAdapterRegistry(paidEnv, { driver: sqlite.driver, repo: repo(), browserLauncher: launcher });
		expect(paid.status.map((status) => `${status.seam}:${status.mode}:${status.kind}`)).toEqual([
			"lock:paid:durable-object",
			"vectorMemory:paid:vectorize",
			"visualOracle:paid:browser-rendering",
			"workflow:paid:workflows",
			"telemetry:paid:analytics-engine",
		]);
		const lease = await paid.registry.lock.acquire("page:pages:home", 5000);
		expect(lease).not.toBeNull();
		expect(await paid.registry.lock.acquire("page:pages:home", 5000)).toBeNull();
		await lease?.release();
		expect(await paid.registry.lock.acquire("page:pages:home", 5000)).not.toBeNull();
		expect(await paid.registry.vectorMemory.upsert([{ id: "dec_1", text: "pricing annual discount toggle hidden", metadata: { kind: "decision" } }])).toBe(1);
		expect((await paid.registry.vectorMemory.query("annual pricing discount", { topK: 1 }))[0]?.id).toBe("dec_1");
		const report = await paid.registry.visualOracle.audit?.({ url: "https://site.test/", route: "/" });
		expect(report?.failures).toContain("overflow-x:12px@375px");
		expect(estimateTokens(report)).toBeLessThanOrEqual(PASS2_BUDGETS.visualOracleTokens);
		expect(await paid.registry.workflow.trigger?.("weekly404ToRedirectDrafts", {})).toEqual({ id: "wf_1", status: "queued" });
		expect((await paid.registry.workflow.status?.("wf_1"))?.status).toBe("completed");
		await paid.registry.telemetry.emit({ name: "sentinel.js_error", at: "2026-12-18T00:00:00.000Z", attributes: { route: "/", metric: 1 } });
		expect(points).toEqual([{ indexes: ["sentinel.js_error"], blobs: ["route=/"], doubles: [1] }]);
		expect(paid.registry.mediaDelivery?.url("/media/a.png", { width: 640 })).toBe("https://img.site.test/cdn-cgi/image/format=auto,width=640/media/a.png");

		// Through the plugin: paid flags in L0 and DO-enforced blast radius (1 page per session).
		const paidPlugin = createSektorPlugin({ site: config, sql: () => sqlite.driver, now: () => new Date(host.now()), env: paidEnv, browserLauncher: launcher, blastRadius: { maxPagesPerSession: 1, maxBytesPerSession: 262_144 } });
		const brief = (await call(paidPlugin, "site_brief", { forceRefresh: true }, { session: "t7" })).brief as SiteBriefL0;
		expect(brief.adapters).toBe("lock=DO vec=VEC vis=BR wf=WF tel=AE");
		const blogRead = await call(paidPlugin, "cms_read", { target: "page", slug: "blog-agents", depth: "L1" }, { session: "t7" });
		const ok = await call(paidPlugin, "cms_patch", { mode: "patch", slug: "blog-agents", expectedRev: blogRead._rev, ops: [{ op: "replace", path: "/sections/0/props/subheadline", value: "Typed sections and policy gates keep agent edits safe." }], reason: reason("DO session first page") }, { session: "t7" });
		expect(ok.ok).toBe(true);
		const launchRead = await call(paidPlugin, "cms_read", { target: "page", slug: "agents-launch", depth: "L1" }, { session: "t7" });
		const blocked = await call(paidPlugin, "cms_patch", { mode: "patch", slug: "agents-launch", expectedRev: launchRead._rev, ops: [{ op: "replace", path: "/sections/0/props/headline", value: "Agent sections are now live" }], reason: reason("DO session second page") }, { session: "t7" });
		expect(blocked).toMatchObject({ ok: false, code: "BLAST_RADIUS_EXCEEDED", reason: "pages", pagesUsed: 1 });
		expect(storage.get("budget:t7")).toEqual({ pages: ["pages/blog-agents"], bytes: expect.any(Number) });
		const audit = await call(paidPlugin, "cms_verify", { slug: "home", action: "visual_audit" }, { session: "t7" });
		expect(audit).toMatchObject({ ok: true, action: "visual_audit", mode: "cli" });
	});

	it("T8 — declarative operators draft proposals and never mutate live or draft entries", async () => {
		session = "t8";
		const before = rows<{ slug: string; version: number; data_json: string; draft_revision_id: string | null }>(`SELECT slug, version, data_json, draft_revision_id FROM _host_content ORDER BY slug`);
		const links = await memory("operator_run", { operator: "onBlogPublishLinkDrafts", slug: "agents-launch" });
		expect(links).toMatchObject({ ok: true, mutated: 0 });
		expect(links.proposals).toEqual(expect.arrayContaining([expect.objectContaining({ target: "pages/blog-agents", linkTo: "/agents-launch", valid: true })]));
		const redirects = await memory("operator_run", { operator: "weekly404ToRedirectDrafts", minHits: 3 });
		expect(redirects.proposals).toEqual([expect.objectContaining({ from: "/old-pricing", to: "/pricing", status: 301, hits: 5 })]);
		const after = rows<{ slug: string; version: number; data_json: string; draft_revision_id: string | null }>(`SELECT slug, version, data_json, draft_revision_id FROM _host_content ORDER BY slug`);
		expect(after).toEqual(before);
		const proposals = rows<{ operator: string; kind: string; status: string }>(`SELECT DISTINCT operator, kind, status FROM sektor_proposals WHERE operator <> 'bandit' ORDER BY kind`);
		expect(proposals).toEqual([
			{ operator: "onBlogPublishLinkDrafts", kind: "internal_link", status: "pending" },
			{ operator: "weekly404ToRedirectDrafts", kind: "redirect_301", status: "pending" },
		]);
	});

	it("T9 — branch_merge, flight_rollback and bandit_promote re-index facts + slugs + KV without save hooks", async () => {
		session = "t9";
		const wipe = (slug: string) => {
			sqlite.database.prepare(`DELETE FROM sektor_facts_refs WHERE slug = ?`).run(slug);
			sqlite.database.prepare(`DELETE FROM sektor_slug_index WHERE slug = ?`).run(slug);
		};
		const assertReindexed = (slug: string, generation: number) => {
			expect(rows(`SELECT 1 FROM sektor_facts_refs WHERE slug = ?`, slug).length).toBeGreaterThan(0);
			expect(rows(`SELECT 1 FROM sektor_slug_index WHERE slug = ?`, slug)).toHaveLength(1);
			expect(kvGeneration()).toBeGreaterThan(generation);
		};
		expect(host.logs.some((entry) => entry.message.includes("afterSave"))).toBe(false);

		// branch_merge
		await memory("branch_create", { branch: "t9-merge", pages: ["pricing"] });
		const branchRead = await tool("cms_read", { target: "page", slug: "pricing", depth: "L1", branch: "t9-merge" });
		await tool("cms_patch", { mode: "patch", slug: "pricing", branch: "t9-merge", expectedRev: branchRead._rev, ops: [{ op: "replace", path: "/sections/1/props/intro", value: "Both plans run on Workers Free; upgrade when your team does." }], reason: reason("Branch intro copy") });
		wipe("pricing");
		let generation = kvGeneration();
		expect((await memory("branch_merge", { branch: "t9-merge" })).ok).toBe(true);
		assertReindexed("pricing", generation);

		// flight_rollback
		const read = await tool("cms_read", { target: "page", slug: "pricing", depth: "L1" });
		const head = rows<{ id: string }>(`SELECT id FROM sektor_snapshots WHERE target_ref = 'pages/pricing' ORDER BY seq DESC LIMIT 1`)[0]?.id;
		await tool("cms_patch", { mode: "patch", slug: "pricing", expectedRev: read._rev, ops: [{ op: "replace", path: "/sections/1/props/intro", value: "Temporary intro to roll back." }], reason: reason("Temporary intro") });
		wipe("pricing");
		generation = kvGeneration();
		expect((await memory("flight_rollback", { snapshotId: head })).ok).toBe(true);
		assertReindexed("pricing", generation);
		expect(draft("pricing").sections[1]?.props.intro).toBe("Both plans run on Workers Free; upgrade when your team does.");

		// bandit_promote
		const experimentId = rows<{ id: string }>(`SELECT id FROM sektor_bandit_experiments WHERE page_slug = 'home'`)[0]?.id;
		wipe("home");
		generation = kvGeneration();
		const promoted = await memory("bandit_promote", { experimentId });
		expect(promoted).toMatchObject({ ok: true, promoted: "b" });
		assertReindexed("home", generation);
		expect(draft("home").sections[0]?.props.headline).toBe("Agent edits that never break your brand");
		expect(rows<{ status: string; winner_variant_id: string }>(`SELECT status, winner_variant_id FROM sektor_bandit_experiments WHERE id = ?`, experimentId ?? "")[0]).toEqual({ status: "concluded", winner_variant_id: "b" });
	});

	it("T10 — blast radius blocks the 3rd page and the byte budget deterministically", async () => {
		const tight = createSektorPlugin({ site: config, sql: () => sqlite.driver, now: () => new Date(host.now()), env: ENV, blastRadius: { maxPagesPerSession: 2, maxBytesPerSession: 600 } });
		const patch = async (slug: string, path: string, value: string, sid: string, dryRun = false) => {
			const read = await call(tight, "cms_read", { target: "page", slug, depth: "L1" }, { session: sid });
			return call(tight, "cms_patch", { mode: "patch", slug, expectedRev: read._rev, ops: [{ op: "replace", path, value }], reason: reason(`Blast radius probe ${slug}`), ...(dryRun ? { dryRun: true } : {}) }, { session: sid });
		};
		expect((await patch("home", "/sections/1/props/heading", "Built for agents", "t10")).ok).toBe(true);
		expect((await patch("pricing", "/sections/1/props/heading", "Pricing for agents", "t10")).ok).toBe(true);
		expect((await patch("blog-agents", "/sections/0/props/headline", "Agents on typed sections", "t10", true)).ok).toBe(true);
		const third = await patch("blog-agents", "/sections/0/props/headline", "Agents on typed sections", "t10");
		expect(third).toMatchObject({ ok: false, code: "BLAST_RADIUS_EXCEEDED", reason: "pages", pagesUsed: 2, limits: { maxPagesPerSession: 2, maxBytesPerSession: 600 } });
		expect(draft("blog-agents").sections[0]?.props.headline).toBe("Agents editing typed sections");
		const long = (n: number) => `Typed sections keep every agent edit reviewable ${"and safe ".repeat(n)}`.slice(0, 115);
		expect((await patch("home", "/sections/0/props/headline", long(30), "t10-bytes")).ok).toBe(true);
		const overBytes = await patch("home", "/sections/1/props/intro", `${long(30)} ${long(30)} ${long(30)} ${long(30)}`.slice(0, 280), "t10-bytes");
		expect(overBytes).toMatchObject({ ok: false, code: "BLAST_RADIUS_EXCEEDED", reason: "bytes" });
		expect(existsSync(cliBin)).toBe(true);
	});
});
