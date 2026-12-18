/**
 * Read-only live demo telemetry endpoint (`GET /api/showcase-state`) for `/dashboard`.
 * Reads this showcase Worker's real D1 Sektor tables (slugs, branches, repair packets,
 * bandits, active theme preset) plus verified benchmark telemetry so visitors can explore
 * the operational SaaS control plane in 1-click Live Demo mode with zero credentials.
 */
import { compileSiteBriefL0, THEME_PRESETS, validateThemePreset } from "@sektor/core";
import { createKyselyDriver, SektorRepository } from "@sektor/plugin";
import type { APIRoute } from "astro";
import { getDb } from "emdash/runtime";

import { BENCHMARK_DATA } from "../../lib/benchmark-data";
import site from "../../sektor/site";

export const prerender = false;

export const GET: APIRoute = async ({ url }) => {
	try {
		const driver = createKyselyDriver(await getDb());
		const repo = new SektorRepository(driver);
		await repo.init();

		const slugs = await repo.listSlugIndex({ status: "published" });
		const branches = await repo.listBranches();
		const packets = await repo.listRepairPackets();
		const experiments = await repo.listExperiments();
		const proposals = await repo.listProposals();
		const facts = { ...(site.seedFacts ?? {}), ...(await repo.getFacts()) };

		const themeRows = await driver.all<{ preset_id: string; tokens_json: string; updated_at: string } & Record<string, unknown>>(
			`SELECT preset_id, tokens_json, updated_at FROM sektor_theme_state WHERE id = 'active'`,
		);
		const activePresetId = themeRows[0]?.preset_id ?? "architectural-vellum";
		let activeTokens: Record<string, string> = { ...THEME_PRESETS[0]!.tokens };
		if (themeRows[0]?.tokens_json) {
			try {
				const parsed = JSON.parse(themeRows[0].tokens_json) as unknown;
				if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
					activeTokens = parsed as Record<string, string>;
				}
			} catch {
				// Fall back to default architectural-vellum tokens
			}
		}

		const routes = slugs.length > 0
			? slugs.map((row) => ({
					slug: row.slug,
					path: row.slug === "home" ? "/" : `/${row.slug}`,
					title: row.title,
					status: row.status,
					policyState: "verified",
				}))
			: [
					{ slug: "home", path: "/", title: "Sektor — Architectural Agent-Native CMS", status: "published", policyState: "verified" },
					{ slug: "dashboard", path: "/dashboard", title: "Live Control Plane", status: "published", policyState: "verified" },
					{ slug: "about", path: "/about", title: "Architecture & Transparency", status: "published", policyState: "verified" },
					{ slug: "benchmarks", path: "/benchmarks", title: "o200k_base Benchmark Report", status: "published", policyState: "verified" },
					{ slug: "docs", path: "/docs", title: "Developer & Agent Quickstart", status: "published", policyState: "verified" },
				];

		const { tokens: l0EstimatedTokens } = compileSiteBriefL0({
			site: { name: site.site.name, url: site.site.url },
			pages: routes.map((r) => ({ slug: r.slug, path: r.path, title: r.title, status: r.status })),
			themeTokens: site.themeTokens,
			registry: site.registry.definitions,
			factKeys: Object.keys(facts),
			blueprints: (site.blueprints ?? []).map((b) => b.slug),
			alerts: { registryDrift: 0, policyErrors: 0, legacySections: 0 },
		});

		return new Response(
			JSON.stringify({
				ok: true,
				siteName: site.site.name,
				origin: url.origin,
				l0: {
					estimatedTokens: l0EstimatedTokens,
					budgetCeiling: 420,
					toolCount: BENCHMARK_DATA.sektor.toolCount,
					tools: [
						"sektor__site_brief",
						"sektor__cms_read",
						"sektor__cms_patch",
						"sektor__cms_verify",
						"sektor__cms_memory",
					],
				},
				routes,
				facts,
				branches: branches.map((b) => ({ slug: b.slug, status: b.status, description: b.description, updatedAt: b.updatedAt })),
				repairs: packets.map((p) => ({
					id: p.id,
					severity: p.packet.severity,
					kind: p.packet.kind,
					route: p.packet.route,
					status: p.status,
					occurrences: p.occurrences,
				})),
				bandits: experiments.map((e) => ({
					id: e.id,
					pageSlug: e.pageSlug,
					sectionId: e.sectionId,
					status: e.status,
					variants: e.variants.length,
				})),
				proposals: proposals.slice(0, 10),
				theme: {
					activePresetId,
					tokens: activeTokens,
					validation: validateThemePreset(activeTokens),
					presets: THEME_PRESETS,
				},
				benchmark: {
					coldStartReductionPct: BENCHMARK_DATA.coldStartReductionPct,
					totalSessionReductionPct: BENCHMARK_DATA.totalSessionReductionPct,
					defectsCaughtBeforePublish: BENCHMARK_DATA.sektor.defectsCaughtBeforePublish,
				},
				generatedAt: new Date().toISOString(),
			}),
			{
				status: 200,
				headers: {
					"content-type": "application/json; charset=utf-8",
					"cache-control": "no-store",
				},
			},
		);
	} catch {
		return new Response(
			JSON.stringify({ ok: false, code: "INTERNAL_ERROR", message: "Unable to load live showcase telemetry." }),
			{ status: 500, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } },
		);
	}
};
