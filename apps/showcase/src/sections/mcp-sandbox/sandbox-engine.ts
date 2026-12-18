/**
 * Browser-side `@sektor/core` execution engine for `McpSandboxIsland`.
 * Loaded dynamically when the `mcp-sandbox` island enters the viewport so the
 * initial React + Motion island stays strictly <= 45 KB gzipped while running
 * the REAL `@sektor/core` `evaluatePolicy`, `apcaContrast`, `applyPatch`, and `formatHumanDiff`.
 */
import {
	apcaContrast,
	applyPatch,
	defineSection,
	evaluatePolicy,
	formatHumanDiff,
	roundLc,
	type AnySectionDefinition,
	type HumanDiffCard,
	type PageDocument,
	type Rfc6902Op,
	type Section,
	type SectionRegistryMap,
} from "@sektor/core";
import { z } from "zod";

export type PatchMode = "valid" | "dry_run" | "stale_rev" | "low_contrast";
export type MemoryMode = "fact_cascade" | "rollback";

export const DEMO_HERO_SCHEMA = z
	.object({
		headline: z.string().min(6).max(90),
		subheadline: z.string().min(10).max(200),
		ctaLabel: z.string().min(2).max(40),
		ctaHref: z.string().min(1).max(120),
		priceNote: z.string().min(2).max(80),
	})
	.strict();

export type DemoHeroProps = z.infer<typeof DEMO_HERO_SCHEMA>;

const DEMO_HERO_DEF = defineSection({
	type: "demo-hero",
	version: 1,
	summary: "Demo hero section for interactive MCP sandbox.",
	schema: DEMO_HERO_SCHEMA,
	defaults: {
		headline: "Ship autonomous CMS edits with mathematical guardrails.",
		subheadline: "Every mutation validates Zod schemas, APCA contrast, and optimistic concurrency before publish.",
		ctaLabel: "Read Benchmarks",
		ctaHref: "/benchmarks",
		priceNote: "Core engine: $0/mo on Workers Free",
	},
	allowedTokens: ["--token-bg", "--token-fg", "--token-accent"],
});

const DEMO_REGISTRY: SectionRegistryMap = new Map<string, AnySectionDefinition>([
	["demo-hero", DEMO_HERO_DEF as unknown as AnySectionDefinition],
]);

const DEMO_ROUTES = { paths: ["/", "/dashboard", "/about", "/benchmarks", "/docs"] };

const THEME_TOKENS: Record<string, string> = {
	"--token-bg": "#F8FAFC",
	"--token-surface": "#FFFFFF",
	"--token-fg": "#0B1220",
	"--token-muted": "#475569",
	"--token-accent": "#0B43C6",
	"--token-accent-fg": "#FFFFFF",
	"--color-vellum": "#F8FAFC",
	"--color-paper": "#FFFFFF",
	"--color-graphite": "#0B1220",
	"--color-cobalt": "#0B43C6",
	"--color-fog": "#CBD5E1",
};

export interface StepEvaluation {
	status: string;
	statusTone: "ok" | "blocked";
	request: Record<string, unknown>;
	response: Record<string, unknown>;
	humanDiff: HumanDiffCard[];
}

export function applyDemoPatch(sections: Section[], ops: Rfc6902Op[]): Section[] {
	return applyPatch<Section[]>(sections, ops);
}

export function evaluateSandboxStep(params: {
	step: number;
	patchMode: PatchMode;
	memoryMode: MemoryMode;
	sections: Section[];
	initialSections: Section[];
	liveRev: string;
	factPrice: string;
	l0CapsuleTokens: number;
	briefTokens: number;
}): StepEvaluation {
	const { step, patchMode, memoryMode, sections, initialSections, liveRev, factPrice, l0CapsuleTokens, briefTokens } = params;
	const baseDoc: PageDocument = {
		slug: "home",
		title: "Sektor — Architectural Agent-Native CMS",
		seo: {
			title: "Sektor — Architectural Agent-Native CMS",
			description: "Memory-first, agent-native Cloudflare CMS with a 5-tool MCP gateway and APCA contrast enforcement.",
		},
		sections,
	};

	if (step === 0) {
		return {
			status: "OK · 200",
			statusTone: "ok",
			request: { tool: "sektor__site_brief", arguments: { forceRefresh: false } },
			response: {
				ok: true,
				l0CapsuleTokens,
				l0CapsuleBudget: "<= 420 tokens",
				mcpEnvelopeTokensO200k: briefTokens,
				routes: ["/", "/dashboard", "/about", "/benchmarks", "/docs"],
				catalog: ["showcase-hero@v2", "benchmark-proof@v1", "mcp-sandbox@v1", "architecture-lanes@v1"],
				facts: { sektor_version: "0.3.0", free_tier_price: factPrice, core_mcp_tools: 5 },
				alerts: [],
			},
			humanDiff: [],
		};
	}

	if (step === 1) {
		return {
			status: "OK · L1 OUTLINE",
			statusTone: "ok",
			request: { tool: "sektor__cms_read", arguments: { target: "page", slug: "home", depth: "L1", schemas: ["demo-hero"] } },
			response: {
				ok: true,
				_rev: liveRev,
				outline: sections.map((s) => ({ id: s.id, type: s.type, v: s.version, bindings: Object.keys(s.dataBindings ?? {}) })),
				schemasIncluded: ["demo-hero@v1"],
			},
			humanDiff: [],
		};
	}

	if (step === 2) {
		const ops: Rfc6902Op[] = [
			{ op: "replace", path: "/0/props/headline", value: "Ship verified agent edits in minimal tokens — zero brand drift." },
		];
		if (patchMode === "stale_rev") {
			return {
				status: "409 CONFLICT",
				statusTone: "blocked",
				request: {
					tool: "sektor__cms_patch",
					arguments: { mode: "patch", slug: "home", expectedRev: "ent_sim01@1", reason: "Update hero headline", ops },
				},
				response: {
					ok: false,
					code: "CONFLICT",
					message: `expectedRev "ent_sim01@1" is stale; current live _rev is "${liveRev}". Re-read L1 before patching.`,
					currentRev: liveRev,
				},
				humanDiff: [],
			};
		}

		if (patchMode === "low_contrast") {
			const lc = roundLc(apcaContrast("#CBD5E1", "#F8FAFC"));
			const badSections: Section[] = [
				{
					...sections[0]!,
					styles: { tokens: { "--token-fg": "var(--color-fog)", "--token-bg": "var(--color-vellum)" } },
				},
			];
			const badPolicy = evaluatePolicy({
				page: { ...baseDoc, sections: badSections },
				routes: DEMO_ROUTES,
				registry: DEMO_REGISTRY,
				themeTokens: THEME_TOKENS,
				facts: { free_tier_price: factPrice },
			});
			return {
				status: `REJECTED · APCA Lc ${Math.abs(lc)}`,
				statusTone: "blocked",
				request: {
					tool: "sektor__cms_patch",
					arguments: {
						mode: "restyle",
						slug: "home",
						sectionId: "hero_sim01",
						expectedRev: liveRev,
						tokens: { "--token-fg": "var(--color-fog)", "--token-bg": "var(--color-vellum)" },
					},
				},
				response: {
					ok: false,
					code: "DESIGN_VIOLATION",
					measuredApcaLc: lc,
					requiredBodyLc: 60,
					policyPass: badPolicy.pass,
					violations: badPolicy.errors.map((e) => ({ code: e.code, message: e.message })),
				},
				humanDiff: formatHumanDiff(sections, badSections),
			};
		}

		const nextSections = applyPatch<Section[]>(sections, ops);
		const cards = formatHumanDiff(sections, nextSections);
		const nextPolicy = evaluatePolicy({
			page: { ...baseDoc, sections: nextSections },
			routes: DEMO_ROUTES,
			registry: DEMO_REGISTRY,
			themeTokens: THEME_TOKENS,
			facts: { free_tier_price: factPrice },
		});
		if (patchMode === "dry_run") {
			return {
				status: "SHADOW DRY-RUN · ZERO MUTATION",
				statusTone: "ok",
				request: {
					tool: "sektor__cms_patch",
					arguments: { mode: "patch", slug: "home", expectedRev: liveRev, dryRun: true, reason: "Preview headline delta", ops },
				},
				response: {
					ok: true,
					dryRun: true,
					productionMutated: false,
					humanDiff: cards.map((c) => c.label),
					launchScoreAfter: nextPolicy.score,
					policyPass: nextPolicy.pass,
				},
				humanDiff: cards,
			};
		}

		return {
			status: "OK · DRAFT COMMITTED",
			statusTone: "ok",
			request: {
				tool: "sektor__cms_patch",
				arguments: { mode: "patch", slug: "home", expectedRev: liveRev, reason: "Tighten hero value proposition", ops },
			},
			response: {
				ok: true,
				newRev: "ent_sim01@5",
				opsApplied: ops.length,
				humanDiff: cards.map((c) => c.label),
				apcaPass: true,
			},
			humanDiff: cards,
		};
	}

	if (step === 3) {
		const policy = evaluatePolicy({
			page: baseDoc,
			routes: DEMO_ROUTES,
			registry: DEMO_REGISTRY,
			themeTokens: THEME_TOKENS,
			facts: { free_tier_price: factPrice },
		});
		return {
			status: `LAUNCH SCORE ${policy.score}/100`,
			statusTone: policy.pass ? "ok" : "blocked",
			request: { tool: "sektor__cms_verify", arguments: { slug: "home", action: "audit" } },
			response: {
				ok: true,
				pass: policy.pass,
				launchScore: policy.score,
				errors: policy.errors.length,
				warnings: policy.warnings.length,
				apcaBodyLc: roundLc(apcaContrast("#0B1220", "#F8FAFC")),
			},
			humanDiff: [],
		};
	}

	if (memoryMode === "fact_cascade") {
		return {
			status: "CASCADE · 3 PAGES SYNCED",
			statusTone: "ok",
			request: {
				tool: "sektor__cms_memory",
				arguments: { action: "update_fact", payload: { key: "free_tier_price", value: "$0/mo Forever (Workers Free)" } },
			},
			response: {
				ok: true,
				factKey: "free_tier_price",
				affectedRefs: ["pages/home#hero_sim01:/priceNote", "pages/about#spec01", "pages/docs#pricing01"],
				kvBriefInvalidated: true,
			},
			humanDiff: [],
		};
	}

	return {
		status: "CAUSAL ROLLBACK READY",
		statusTone: "ok",
		request: {
			tool: "sektor__cms_memory",
			arguments: { action: "flight_rollback", payload: { snapshotId: "snp_01_live_baseline" } },
		},
		response: {
			ok: true,
			restoredTo: "snp_01_live_baseline",
			undoneSnapshots: 1,
			stateHashVerified: true,
		},
		humanDiff: formatHumanDiff(sections, initialSections),
	};
}
