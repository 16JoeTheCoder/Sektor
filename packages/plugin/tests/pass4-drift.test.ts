/**
 * Pass 4 non-vacuous plugin E2E suite (V4-T5).
 * Real `node:sqlite` DB shared by EmDash ContractHost and Sektor tables,
 * testing `GET sync-drift`, `POST sync-drift/repair` (with RBAC role >= 40),
 * bounded sample arrays, KV L0 invalidation, strict 5-tool MCP ceiling, and L0 <= 420 tokens.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { estimateTokens, type Section, type SiteBriefL0 } from "@sektor/core";
import type { ResolvedPlugin } from "emdash";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import seed from "../../../templates/starter/seed/seed.json";
import site from "../../../templates/starter/src/sektor/site";
import { openNodeSqlite, type NodeSqliteHandle } from "../src/db/node-sqlite.js";
import { SektorRepository } from "../src/db/repository.js";
import { TOOL_DEFINITIONS, type SektorToolName } from "../src/mcp/tools.js";
import { createSektorPlugin } from "../src/plugin.js";
import { assertSiteConfig } from "../src/site-config.js";
import { auditFrontendBackendDrift, type DriftAuditReport, type DriftPageInput, type DriftRepairReport } from "../src/sync/drift.js";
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

describe("Sektor Pass 4 Sync & Drift Repair (V4-T5)", () => {
	beforeAll(async () => {
		workDir = mkdtempSync(join(tmpdir(), "sektor-pass4-"));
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

	it("V4-T5a — preserves immutable 5-tool MCP ceiling and L0 <= 420 tokens", async () => {
		const registeredTools = Object.keys(plugin.mcp?.tools ?? {});
		expect(registeredTools).toHaveLength(5);
		expect(registeredTools.sort()).toEqual(["cms_memory", "cms_patch", "cms_read", "cms_verify", "site_brief"]);

		const briefRes = await callMcp("site_brief", { forceRefresh: true });
		expect(briefRes.ok).toBe(true);
		const brief = briefRes.brief as SiteBriefL0;
		const tokens = estimateTokens(brief);
		expect(tokens).toBeLessThanOrEqual(420);
	});

	it("V4-T5b — detects drift (unindexed slugs, static public images, broken media IDs, stale fact refs) and repairs with RBAC role >= 40", async () => {
		// Seed a page with a static /images/* ref, a broken mediaId, and a fact binding while bypassing Sektor indexes
		const rogueSections: Section[] = [
			{
				id: "hero_drift01",
				type: "hero",
				version: 2,
				props: {
					headline: "Drift test {{facts.brand_name}}",
					subheadline: "Static image and broken media reference.",
					image: {
						src: "/images/unregistered-hero.png",
						alt: "Unregistered",
						mediaId: "med_does_not_exist",
					},
					align: "left",
				},
				dataBindings: {
					"/headline": "facts.brand_name",
				},
				meta: { source: "human", updatedAt: "2026-12-01T00:00:00.000Z" },
			},
		];
		host.seed("pages", {
			slug: "drifted-page",
			status: "published",
			data: {
				title: "Drifted Page",
				excerpt: "Created bypassing Sektor indexes.",
				sections: rogueSections,
			},
		});

		// Also corrupt existing index: delete home from sektor_slug_index, insert an orphan row, and clear fact refs
		const repo = new SektorRepository(sqlite.driver);
		await repo.deleteSlugIndex("pages", "home");
		await repo.upsertSlugIndex({
			collection: "pages",
			slug: "ghost-deleted-page",
			entryId: "entry_ghost",
			status: "published",
			title: "Ghost",
			description: null,
		});
		sqlite.database.prepare(`DELETE FROM sektor_facts_refs`).run();

		// 1. GET sync-drift detects all four drift categories
		const before = (await callAdmin("sync-drift", "GET", undefined, 40)) as unknown as DriftAuditReport;
		expect(before.ok).toBe(true);
		expect(before.healthy).toBe(false);
		expect(before.counts.unindexedSlugs).toBeGreaterThanOrEqual(3); // missing home, missing drifted-page, orphan ghost
		expect(before.counts.staticPublicImageRefs).toBe(1);
		expect(before.samples.staticPublicImageRefs[0]?.path).toBe("/images/unregistered-hero.png");
		expect(before.counts.brokenMediaIds).toBe(1);
		expect(before.samples.brokenMediaIds[0]?.mediaId).toBe("med_does_not_exist");
		expect(before.counts.staleFactRefs).toBeGreaterThanOrEqual(1);

		// 2. RBAC check: role < 40 (author = 20) AND missing user (undefined) MUST be rejected with FORBIDDEN (H1)
		const forbidden = await callAdmin("sync-drift/repair", "POST", {}, 20);
		expect(forbidden.ok).toBe(false);
		expect(forbidden.code).toBe("FORBIDDEN");

		const route = plugin.routes["sync-drift/repair"]!;
		const { user: _omittedUser, ...ctxWithoutUser } = host.routeContext({}, { via: "admin", role: 40 });
		const noUserRes = (await route.handler(ctxWithoutUser)) as Json;
		expect(noUserRes.ok).toBe(false);
		expect(noUserRes.code).toBe("FORBIDDEN");

		// 3. Stage an UNPUBLISHED draft title on `home` — repair MUST NOT leak it into public sektor_slug_index (H3)
		const homeLiveTitleBefore = "Sektor — the agent-native CMS for Cloudflare";
		const homeEntries = await host.content.list("pages", { limit: 100 });
		const homeItem = homeEntries.items.find((i) => i.slug === "home")!;
		await host.content.update("pages", homeItem.id, { ...homeItem.data, title: "UNPUBLISHED DRAFT SECRET TITLE" });

		// 4. Editor/Admin (role = 40) executes repair -> rebuilds indexes, prunes orphans, invalidates KV L0 brief
		const genBefore = kvGeneration();
		const repaired = (await callAdmin("sync-drift/repair", "POST", {}, 40)) as unknown as DriftRepairReport;
		expect(repaired.ok).toBe(true);
		expect(repaired.repairedSlugs).toBe(2); // ONLY home + drifted-page were missing (pricing was healthy!)
		expect(repaired.prunedOrphanSlugs).toBe(1);
		expect(repaired.repairedFactRefs).toBeGreaterThanOrEqual(1);
		expect(repaired.remainingStaticImages).toBe(1);
		expect(repaired.remainingBrokenMedia).toBe(1);
		expect(repaired.audit.counts.unindexedSlugs).toBe(0);
		expect(repaired.audit.counts.staleFactRefs).toBe(0);
		expect(kvGeneration()).toBeGreaterThan(genBefore);

		// Verify orphan slug was actually removed AND live title was preserved (draft title NOT leaked!)
		const ghost = await repo.getSlugIndex("pages", "ghost-deleted-page");
		expect(ghost).toBeUndefined();
		const homeIdx = await repo.getSlugIndex("pages", "home");
		expect(homeIdx?.slug).toBe("home");
		expect(homeIdx?.title).toBe(homeLiveTitleBefore);
		expect(homeIdx?.status).toBe("published");

		// Second repair on healthy indexes reports 0 repairedSlugs & 0 repairedFactRefs (H3 exact counter check)
		const secondRepair = (await callAdmin("sync-drift/repair", "POST", {}, 40)) as unknown as DriftRepairReport;
		expect(secondRepair.repairedSlugs).toBe(0);
		expect(secondRepair.repairedFactRefs).toBe(0);
		expect(secondRepair.prunedOrphanSlugs).toBe(0);
	});

	it("V4-T5d — sync_apply conforms to strict EmDash 1.8.0 create (no status/slug) and propagates theme APCA rejection (C1)", async () => {
		// Create a strict EmDash 1.8.0-conforming plugin instance whose content.create rejects `status` or `slug`
		const strictPlugin = createSektorPlugin({
			site: config,
			sql: () => sqlite.driver,
			now: () => new Date(host.now()),
		});
		const applyRoute = strictPlugin.routes["sync_apply"]!;
		const baseCtx = host.routeContext(
			{
				pages: [
					{
						slug: "strict-created-page",
						status: "published",
						title: "Strict Created Page",
						excerpt: "Created via real EmDash contract.",
						sections: [
							{
								id: "hero_strict01",
								type: "hero",
								version: 2,
								props: {
									headline: "Strict EmDash Create",
									subheadline: "Zero status or slug passed to create().",
									align: "left",
								},
								meta: { source: "human", updatedAt: "2026-12-01T00:00:00.000Z" },
							},
						],
					},
				],
				facts: { brand_name: "Sektor" },
			},
			{ via: "admin", role: 40 },
		);

		let createSawStatus = false;
		let createSawSlug = false;
		let updateSawSlug: string | undefined;
		const strictContent = {
			...baseCtx.content!,
			create: async (collection: string, data: Record<string, unknown>) => {
				if (Object.hasOwn(data, "status")) {
					createSawStatus = true;
					throw new Error("VALIDATION_ERROR: status cannot be set in content data");
				}
				if (Object.hasOwn(data, "slug")) {
					createSawSlug = true;
					throw new Error("VALIDATION_ERROR: slug: unknown field on collection");
				}
				return baseCtx.content!.create!(collection, data);
			},
			update: async (collection: string, id: string, data: Record<string, unknown>) => {
				if (typeof data.slug === "string") updateSawSlug = data.slug;
				return baseCtx.content!.update!(collection, id, data);
			},
		};

		const okRes = (await applyRoute.handler({ ...baseCtx, content: strictContent })) as Json;
		expect(okRes.ok, JSON.stringify(okRes)).toBe(true);
		expect(createSawStatus).toBe(false);
		expect(createSawSlug).toBe(false);
		expect(updateSawSlug).toBe("strict-created-page");
		expect(okRes.pagesCreated).toBe(1);
		// R2-L1: verify slug was ACTUALLY persisted in _host_content (not just passed to spy)
		const persistedList = await host.content.list("pages", { limit: 100 });
		expect(persistedList.items.some((i) => i.slug === "strict-created-page")).toBe(true);

		// R2-H3: Invalid theme MUST fail BEFORE creating any pages in the same batch (zero partial writes!)
		const badThemeCtx = host.routeContext(
			{
				pages: [
					{
						slug: "should-never-be-created",
						status: "draft",
						title: "Should Not Exist",
						sections: [],
					},
				],
				facts: {},
				theme: { presetId: "does-not-exist", tokens: {} },
			},
			{ via: "admin", role: 40 },
		);
		const badThemeRes = (await applyRoute.handler(badThemeCtx)) as Json;
		expect(badThemeRes.ok).toBe(false);
		expect(badThemeRes.code).toBe("UNKNOWN_PRESET");
		const afterBadTheme = await host.content.list("pages", { limit: 100 });
		expect(afterBadTheme.items.some((i) => i.slug === "should-never-be-created")).toBe(false);
	});

	it("V4-T5c — caps sample arrays strictly to sampleLimit <= 50 while preserving exact total counts", async () => {
		const manyPages: DriftPageInput[] = [];
		for (let i = 0; i < 65; i++) {
			manyPages.push({
				collection: "pages",
				entryId: `bulk_${i}`,
				slug: `bulk-${i}`,
				status: "draft",
				title: `Bulk ${i}`,
				sections: [
					{
						id: `sec_${i}`,
						type: "hero",
						version: 2,
						props: { headline: `Bulk ${i}`, image: { src: `/images/bulk-${i}.png`, mediaId: `missing_${i}` } },
						meta: { source: "human", updatedAt: "2026-12-01T00:00:00.000Z" },
					},
				],
			});
		}

		// Even if caller requests sampleLimit: 999, service enforces MAX_DRIFT_SAMPLE_LIMIT === 50
		const report = await auditFrontendBackendDrift(sqlite.driver, manyPages, { sampleLimit: 999 });
		expect(report.sampleLimit).toBe(50);
		expect(report.counts.staticPublicImageRefs).toBe(65);
		expect(report.samples.staticPublicImageRefs).toHaveLength(50);
		expect(report.truncated.staticPublicImageRefs).toBe(true);
		expect(report.counts.brokenMediaIds).toBe(65);
		expect(report.samples.brokenMediaIds).toHaveLength(50);
		expect(report.truncated.brokenMediaIds).toBe(true);
		expect(report.counts.unindexedSlugs).toBeGreaterThanOrEqual(65);
		expect(report.samples.unindexedSlugs).toHaveLength(50);
		expect(report.truncated.unindexedSlugs).toBe(true);
	});
});
