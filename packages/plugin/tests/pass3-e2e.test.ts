/**
 * Pass 3 non-vacuous end-to-end suite (P3-T1 through P3-T6).
 * Real `node:sqlite` DB shared by EmDash ContractHost and Sektor tables, real
 * `createSektorPlugin()` + `sektorEdgeMiddleware()` invoked through private admin/MCP routes.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
	estimateTokens,
	formatHumanDiff,
	getThemePreset,
	type ConnectAgentInfo,
	type PresenceLease,
	type ReviewInboxResponse,
	type Section,
	type SiteBriefL0,
} from "@sektor/core";
import type { APIContext } from "astro";
import type { ResolvedPlugin } from "emdash";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import seed from "../../../templates/starter/seed/seed.json";
import site from "../../../templates/starter/src/sektor/site";
import { toPageDocument } from "../src/content/pages.js";
import { openNodeSqlite, type NodeSqliteHandle } from "../src/db/node-sqlite.js";
import { SektorRepository } from "../src/db/repository.js";
import { sektorEdgeMiddleware } from "../src/edge/index.js";
import { SEKTOR_MCP_SCOPE, TOOL_DEFINITIONS, type SektorToolName } from "../src/mcp/tools.js";
import { createSektorPlugin } from "../src/plugin.js";
import { acquirePresenceLease, releasePresenceLease } from "../src/presence/service.js";
import { assertSiteConfig, pathFor } from "../src/site-config.js";
import { ContractHost } from "./harness/host.js";

type Json = Record<string, unknown>;
interface SeedPage {
	slug: string;
	status: "published" | "draft";
	data: Record<string, unknown>;
}

const config = assertSiteConfig(site);
let workDir: string;
let sqlite: NodeSqliteHandle;
let host: ContractHost;
let plugin: ResolvedPlugin;

const repo = () => new SektorRepository(sqlite.driver);

async function callMcp(name: SektorToolName, input: unknown): Promise<Json> {
	const definition = TOOL_DEFINITIONS.find((candidate) => candidate.name === name);
	if (!definition) throw new Error(`unknown tool ${name}`);
	const route = plugin.routes[definition.route];
	if (!route) throw new Error(`route ${definition.route} missing`);
	const ctx = host.routeContext(input, { via: "mcp" });
	return (await route.handler(ctx)) as Json;
}

async function callAdmin(routeName: string, method: "GET" | "POST", input?: unknown, role = 40): Promise<Json> {
	const route = plugin.routes[routeName];
	if (!route) throw new Error(`admin route ${routeName} missing`);
	const ctx = host.routeContext(input, { via: "admin", role });
	const request = new Request(`https://site.test/_emdash/api/plugins/sektor/${routeName}`, {
		method,
		headers: { "x-sektor-origin": "admin", ...(method === "POST" ? { "content-type": "application/json" } : {}) },
	});
	return (await route.handler({ ...ctx, request })) as Json;
}

function kvGeneration(): number {
	const row = sqlite.database
		.prepare(`SELECT value_json FROM _host_kv WHERE key = 'cache:sektor:brief:generation'`)
		.get() as { value_json: string } | undefined;
	return Number(JSON.parse(row?.value_json ?? '"0"'));
}

function readRev(res: Json): string {
	const page = res.page as Json | undefined;
	return String(page?._rev ?? page?.rev ?? res._rev ?? res.rev ?? "");
}

describe("Sektor Pass 3 end-to-end invariants", () => {
	beforeAll(async () => {
		workDir = mkdtempSync(join(tmpdir(), "sektor-pass3-"));
		sqlite = openNodeSqlite(join(workDir, "sektor.db"));
		host = new ContractHost(sqlite.database);
		for (const entry of seed.content.pages as SeedPage[]) {
			host.seed("pages", { slug: entry.slug, status: entry.status, data: entry.data });
		}
		plugin = createSektorPlugin({
			site: config,
			sql: () => sqlite.driver,
			now: () => new Date(host.now()),
		});
		host.attach(plugin);
		await callMcp("site_brief", { forceRefresh: true });
	});

	afterAll(() => {
		sqlite.close();
		rmSync(workDir, { recursive: true, force: true });
	});

	it("P3-T1 — Review Inbox aggregates all 5 queues with human diffs and 1-click approve refreshes indexes + KV", async () => {
		// 1. Pending agent draft on home
		const homeRead = await callMcp("cms_read", { target: "page", slug: "home", depth: "L1" });
		expect(homeRead.ok, JSON.stringify(homeRead)).toBe(true);
		const homeRev = readRev(homeRead);
		const patched = await callMcp("cms_patch", {
			mode: "patch",
			slug: "home",
			expectedRev: homeRev,
			reason: "Update hero headline for Pass 3 review inbox test",
			ops: [{ op: "replace", path: "/sections/0/props/headline", value: "Pass 3 editorial approval verified." }],
		});
		expect(patched.ok, JSON.stringify(patched)).toBe(true);

		// 2. Active D1 branch
		const branchCreated = await callMcp("cms_memory", {
			action: "branch_create",
			payload: { branch: "p3-inbox-branch", pages: ["pricing"], description: "Update pricing copy" },
		});
		expect(branchCreated.ok, JSON.stringify(branchCreated)).toBe(true);
		const pricingBranchRead = await callMcp("cms_read", { target: "page", slug: "pricing", depth: "L1", branch: "p3-inbox-branch" });
		expect(pricingBranchRead.ok, JSON.stringify(pricingBranchRead)).toBe(true);
		const pricingPatched = await callMcp("cms_patch", {
			mode: "patch",
			slug: "pricing",
			branch: "p3-inbox-branch",
			expectedRev: readRev(pricingBranchRead),
			reason: "Update pricing heading in branch",
			ops: [{ op: "replace", path: "/sections/1/props/heading", value: "Transparent Pricing (Merged)" }],
		});
		expect(pricingPatched.ok, JSON.stringify(pricingPatched)).toBe(true);

		// 3. Open Sentinel repair packet
		const r = repo();
		await r.init();
		await r.upsertRepairPacket({
			occurrencesDelta: 4,
			at: "2026-12-18T00:00:00.000Z",
			packet: {
				id: "pkt_p3_01",
				signatureHash: "sig_p3_01",
				kind: "hydration_error",
				severity: "high",
				route: "/",
				sectionId: "hero_home01",
				sectionType: "hero",
				filePath: "src/sections/hero/Component.astro",
				occurrences: 4,
				stackDigest: "mismatch",
				agentPrompt: "Fix hydration mismatch in hero section.",
				verifyCmd: "sektor verify --routes /",
			},
		});

		// 4. Actionable bandit experiment
		await r.insertExperiment({
			id: "exp_p3_01",
			pageSlug: "home",
			sectionId: "hero_home01",
			status: "running",
			variants: [
				{ id: "control", label: "Control", ops: [] },
				{ id: "challenger", label: "Challenger", ops: [{ op: "replace", path: "/headline", value: "Bandit winner headline" }] },
			],
			weights: { control: 0.2, challenger: 0.8 },
			winnerVariantId: null,
			minSamples: 10,
			winThreshold: 0.9,
			autoPromote: false,
		});
		await r.incrementBanditStat("exp_p3_01", "control", "impressions", 120);
		await r.incrementBanditStat("exp_p3_01", "control", "conversions", 6);
		await r.incrementBanditStat("exp_p3_01", "challenger", "impressions", 120);
		await r.incrementBanditStat("exp_p3_01", "challenger", "conversions", 42);

		// 5. Pending operator proposal
		const prop = await r.upsertProposal({
			operator: "weekly404ToRedirectDrafts",
			kind: "redirect",
			targetRef: "/old-docs",
			payload: { from: "/old-docs", to: "/docs", status: 301 },
		});

		// Verify inbox aggregates all 5 kinds with formatHumanDiff summaries
		const inbox = (await callAdmin("inbox", "GET")) as unknown as ReviewInboxResponse;
		expect(inbox.ok).toBe(true);
		expect(inbox.counts.draft).toBeGreaterThanOrEqual(1);
		expect(inbox.counts.branch).toBeGreaterThanOrEqual(1);
		expect(inbox.counts.repair).toBeGreaterThanOrEqual(1);
		expect(inbox.counts.bandit).toBeGreaterThanOrEqual(1);
		expect(inbox.counts.proposal).toBeGreaterThanOrEqual(1);

		const homeDraftItem = inbox.items.find((item) => item.kind === "draft" && item.pageSlug === "home");
		expect(homeDraftItem?.diff?.cards.length).toBeGreaterThan(0);
		expect(homeDraftItem?.diff?.cards[0]?.label).toContain("Edited Hero");

		// 1-click approve on draft publishes + refreshes slug_index + fact refs + bumps KV cache generation
		const genBefore = kvGeneration();
		const approvedDraft = await callAdmin("inbox_action", "POST", {
			kind: "draft",
			id: "pages/home",
			action: "approve",
		});
		expect(approvedDraft.ok).toBe(true);
		expect(kvGeneration()).toBeGreaterThan(genBefore);

		const slugRow = await r.getSlugIndex("pages", "home");
		expect(slugRow?.status).toBe("published");
		const factRefs = await r.listFactRefs();
		expect(factRefs.length).toBeGreaterThan(0);

		// 1-click approve on branch merges cleanly
		const approvedBranch = await callAdmin("inbox_action", "POST", {
			kind: "branch",
			id: "p3-inbox-branch",
			action: "approve",
		});
		expect(approvedBranch.ok).toBe(true);

		// 1-click approve on repair, proposal, and reject on bandit
		expect((await callAdmin("inbox_action", "POST", { kind: "repair", id: "pkt_p3_01", action: "approve" })).ok).toBe(true);
		expect((await callAdmin("inbox_action", "POST", { kind: "proposal", id: prop.id, action: "approve" })).ok).toBe(true);
		expect((await callAdmin("inbox_action", "POST", { kind: "bandit", id: "exp_p3_01", action: "reject" })).ok).toBe(true);
	});

	it("P3-T2 — Review Inbox 1-click reject on agent draft triggers causal rollback and restores prior live state", async () => {
		const before = await callMcp("cms_read", { target: "page", slug: "home", depth: "L1" });
		expect(before.ok, JSON.stringify(before)).toBe(true);
		const liveHeadline = (host.storedDraft("pages", "home").sections as Section[])[0]?.props.headline;

		const patched = await callMcp("cms_patch", {
			mode: "patch",
			slug: "home",
			expectedRev: readRev(before),
			reason: "Simulate risky agent draft rewrite",
			ops: [{ op: "replace", path: "/sections/0/props/headline", value: "Unapproved risky agent rewrite" }],
		});
		expect(patched.ok, JSON.stringify(patched)).toBe(true);
		expect((host.storedDraft("pages", "home").sections as Section[])[0]?.props.headline).toBe("Unapproved risky agent rewrite");

		const rejected = await callAdmin("inbox_action", "POST", {
			kind: "draft",
			id: "pages/home",
			action: "reject",
		});
		expect(rejected.ok, JSON.stringify(rejected)).toBe(true);
		expect(typeof rejected.snapshotId).toBe("string");

		const restoredHeadline = (host.storedDraft("pages", "home").sections as Section[])[0]?.props.headline;
		expect(restoredHeadline).toBe(liveHeadline);

		// Verify causal hash chain remained intact: a subsequent patch + flight_rollback to rejected.snapshotId succeeds!
		const afterRejectRead = await callMcp("cms_read", { target: "page", slug: "home", depth: "L1" });
		const secondPatch = await callMcp("cms_patch", {
			mode: "patch",
			slug: "home",
			expectedRev: readRev(afterRejectRead),
			reason: "Second edit after inbox reject to prove causal chain continuity",
			ops: [{ op: "replace", path: "/sections/0/props/headline", value: "Post-reject follow-up draft" }],
		});
		expect(secondPatch.ok, JSON.stringify(secondPatch)).toBe(true);

		const causalRollback = await callMcp("cms_memory", {
			action: "flight_rollback",
			payload: { snapshotId: String(rejected.snapshotId) },
		});
		expect(causalRollback.ok, JSON.stringify(causalRollback)).toBe(true);
		expect((host.storedDraft("pages", "home").sections as Section[])[0]?.props.headline).toBe(liveHeadline);
	});

	it("P3-T3 — Theme Studio enforces RBAC + APCA, supports causal flight_rollback, injects SSR tokens cleanly, and keeps L0 <= 420 tokens", async () => {
		// Author (role = 30) MUST be blocked from mutating site-wide theme
		const forbidden = await callAdmin("theme_update", "POST", { presetId: "drafting-mono" }, 30);
		expect(forbidden.ok).toBe(false);
		expect(forbidden.code).toBe("FORBIDDEN");

		// Low-contrast override MUST be rejected with exact APCA Lc diagnostics
		const rejected = await callAdmin("theme_update", "POST", {
			presetId: "custom",
			tokens: {
				"--token-bg": "#F8FAFC",
				"--token-surface": "#FFFFFF",
				"--token-fg": "#CBD5E1",
				"--token-muted": "#E2E8F0",
				"--token-accent": "#0B43C6",
				"--token-accent-fg": "#FFFFFF",
			},
		});
		expect(rejected.ok).toBe(false);
		expect(rejected.code).toBe("APCA_CONTRAST_REJECTED");
		expect(String(rejected.message)).toContain("APCA");

		// Valid preset #1 persists and returns chained snapshot
		const vellum = getThemePreset("architectural-vellum")!;
		const savedFirst = await callAdmin("theme_update", "POST", { presetId: vellum.id });
		expect(savedFirst.ok).toBe(true);
		const firstSnapshotId = String(savedFirst.snapshotId);

		// Valid preset #2 persists cleanly
		const blueprint = getThemePreset("cobalt-blueprint")!;
		const saved = await callAdmin("theme_update", "POST", { presetId: blueprint.id });
		expect(saved.ok).toBe(true);

		const fetched = (await callAdmin("theme", "GET")) as { ok: true; state: { presetId: string; tokens: Record<string, string> } };
		expect(fetched.ok).toBe(true);
		expect(fetched.state.presetId).toBe("cobalt-blueprint");
		expect(fetched.state.tokens["--token-accent"]).toBe(blueprint.tokens["--token-accent"]);

		// SSR middleware injects validated :root CSS overrides cleanly & strips stale ETag
		const mw = sektorEdgeMiddleware({
			site: config,
			deps: {
				repo: async () => repo(),
				env: async () => ({}),
				now: () => new Date(host.now()),
				listPublishedPages: async () =>
					host.publishedEntries("pages").map((item) => ({ collection: "pages", document: toPageDocument(item, item.data, "sections") })),
				findPublishedPage: async (path) => {
					const item = host.publishedEntries("pages").find((entry) => pathFor(config, "pages", entry.slug ?? entry.id) === path);
					return item ? { collection: "pages", document: toPageDocument(item, item.data, "sections") } : null;
				},
				loadFacts: async () => ({ ...config.seedFacts, ...(await repo().getFacts()) }),
			},
		});

		const request = new Request("https://site.test/", { headers: { accept: "text/html" } });
		const response = (await mw(
			{ request, locals: {} } as unknown as APIContext,
			async () =>
				new Response("<!doctype html><html><head><title>Test</title></head><body><h1>Hi</h1></body></html>", {
					status: 200,
					headers: { "content-type": "text/html; charset=utf-8", etag: '"upstream-stale"' },
				}),
		)) as Response;
		expect(response.headers.get("etag")).toBeNull();
		const html = await response.text();
		expect(html).toContain(`<style id="sektor-theme-overrides">:root{`);
		expect(html).toContain(`--token-accent:${blueprint.tokens["--token-accent"]};`);

		// Causal flight_rollback restores theme/active back to firstSnapshotId (architectural-vellum)
		const rolledBack = await callMcp("cms_memory", {
			action: "flight_rollback",
			payload: { snapshotId: firstSnapshotId },
		});
		expect(rolledBack.ok, JSON.stringify(rolledBack)).toBe(true);
		const afterRollback = (await callAdmin("theme", "GET")) as { ok: true; state: { presetId: string } };
		expect(afterRollback.state.presetId).toBe("architectural-vellum");

		// L0 brief stays strictly <= 420 tokens (no Theme Studio bloat!)
		const briefRes = (await callMcp("site_brief", { forceRefresh: true })) as { ok: true; brief: SiteBriefL0; tokens: number };
		expect(briefRes.ok).toBe(true);
		expect(briefRes.tokens).toBeLessThanOrEqual(420);
		expect(estimateTokens(briefRes.brief)).toBeLessThanOrEqual(420);
	});

	it("P3-T4 — Live Presence Free-Core fallback reflects section & colon-delimited page leases and clears on release", async () => {
		const r = repo();
		await acquirePresenceLease(r, { slug: "home", sectionId: "hero_home01", principal: "claude-code", ttlMs: 60_000 }, () => new Date(host.now()));
		await r.driver.run(
			`INSERT OR REPLACE INTO sektor_locks (key, token, expires_at) VALUES (?, ?, ?)`,
			["page:pages:pricing", "agent-2|tok", new Date(host.now()).getTime() + 60_000],
		);

		const active = (await callAdmin("presence", "GET")) as { ok: true; leases: PresenceLease[] };
		expect(active.ok).toBe(true);
		const found = active.leases.find((lease) => lease.slug === "home" && lease.sectionId === "hero_home01");
		expect(found).toBeDefined();
		expect(found?.principal).toBe("claude-code");
		expect(found?.source).toBe("d1");
		const pageLock = active.leases.find((lease) => lease.slug === "pricing" && lease.sectionId === "*");
		expect(pageLock).toBeDefined();
		expect(pageLock?.principal).toBe("agent-2");

		await releasePresenceLease(r, { slug: "home", sectionId: "hero_home01" });
		await r.driver.run(`DELETE FROM sektor_locks WHERE key = ?`, ["page:pages:pricing"]);
		const cleared = (await callAdmin("presence", "GET")) as { ok: true; leases: PresenceLease[] };
		expect(cleared.leases.some((lease) => lease.sectionId === "hero_home01")).toBe(false);
	});

	it("P3-T5 — Connect Agent info returns exact 5 sektor__* tools, mcp:tools:sektor scope, zero external design-MCP strings, and MCP tool count === 5", async () => {
		const info = (await callAdmin("connect_info", "GET")) as unknown as ConnectAgentInfo;
		expect(info.ok).toBe(true);
		expect(info.toolCount).toBe(5);
		expect(info.requiredScope).toBe(SEKTOR_MCP_SCOPE);
		expect(info.tools.map((t) => t.exposedName)).toEqual([
			"sektor__site_brief",
			"sektor__cms_read",
			"sektor__cms_patch",
			"sektor__cms_verify",
			"sektor__cms_memory",
		]);
		expect(info.snippets.map((s) => s.client)).toEqual(["claude-code", "antigravity", "codex", "opencode"]);
		expect(JSON.stringify(info).toLowerCase()).not.toContain("moduskill");

		// Immutable 5-tool MCP ceiling
		expect(Object.keys(plugin.mcp?.tools ?? {})).toHaveLength(5);
	});

	it("P3-T6 — formatHumanDiff covers added, edited, restyled, moved, removed sections without prototype key leaks", () => {
		const meta = { source: "agent" as const, updatedAt: "2026-12-18T00:00:00.000Z" };
		const before: Section[] = [
			{ id: "hero_a", type: "hero", version: 2, props: { headline: "Alpha" }, meta },
			{ id: "feat_b", type: "features", version: 1, props: { heading: "Beta" }, meta },
			{ id: "drop_c", type: "cta-banner", version: 1, props: { headline: "Drop" }, meta },
		];
		const after: Section[] = [
			{ id: "feat_b", type: "features", version: 1, props: { heading: "Beta" }, styles: { tokens: { "--token-bg": "var(--token-surface)" } }, meta },
			{ id: "hero_a", type: "hero", version: 2, props: JSON.parse('{"headline":"Alpha 2","__proto__":{"x":1}}') as Record<string, unknown>, meta },
			{ id: "new_d", type: "pricing", version: 1, props: { heading: "Pricing" }, meta },
		];
		const cards = formatHumanDiff(before, after);
		const kinds = new Set(cards.map((c) => c.kind));
		expect(kinds.has("removed")).toBe(true);
		expect(kinds.has("added")).toBe(true);
		expect(kinds.has("edited")).toBe(true);
		expect(kinds.has("restyled")).toBe(true);
		expect(JSON.stringify(cards)).not.toContain("__proto__");
	});
});
