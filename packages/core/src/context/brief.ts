/**
 * Progressive context, level L0: a tightly bounded site capsule (<= ~500 estimated
 * tokens) an agent reads first. Deeper levels (L1-L3) are served by the plugin.
 */
import type { SectionRegistryMap, TokenMap } from "../contracts/section.js";
import { themeTokenKeys } from "../design/tokens.js";
import { hashJson, truncate } from "../util/json.js";

/** Pass 2 ceiling (was 500 in Pass 1); includes compact repair alerts. */
export const L0_TOKEN_TARGET = 420;
export const TOKEN_PREFIX = "--token-";

/** Deterministic token estimate: ceil(chars / 4) of the compact JSON encoding. */
export function estimateTokens(payload: unknown): number {
	const text = typeof payload === "string" ? payload : JSON.stringify(payload) ?? "";
	return Math.ceil(text.length / 4);
}

/** Estimated tokens an MCP tool definition costs in a client's context window. */
export function estimateToolSchemaTokens(tool: { name: string; description: string; inputSchema: unknown }): number {
	const FRAMING_OVERHEAD = 12;
	return estimateTokens(tool.name) + estimateTokens(tool.description) + estimateTokens(tool.inputSchema) + FRAMING_OVERHEAD;
}

export interface SiteBriefPage {
	slug: string;
	path: string;
	title: string;
	status: string;
}

export interface SiteBriefAlerts {
	registryDrift: number;
	policyErrors: number;
	legacySections: number;
}

export interface SiteBriefInput {
	site: { name: string; url?: string | undefined };
	pages: readonly SiteBriefPage[];
	themeTokens: TokenMap;
	registry: SectionRegistryMap;
	factKeys: readonly string[];
	alerts: SiteBriefAlerts;
	blueprints: readonly string[];
	budget?: number;
	/** Pass 2: top open high/critical repair packets as [id, kind, route, sectionId]. */
	repairAlerts?: ReadonlyArray<[string, string, string, string]>;
	/** Pass 2: active (unmerged) D1 branches. */
	branches?: number;
	/** Pass 2: adapter flags, e.g. `lock=sql vec=fts vis=cli wf=inline tel=d1`. */
	adapters?: string;
}

export interface SiteBriefL0 {
	v: 1;
	site: string;
	/** [path, title, status] — status: p=published, d=draft, s=scheduled. */
	routes: Array<[string, string, string]>;
	moreRoutes?: number;
	/** Token keys with the `--token-` prefix stripped. */
	tokenPrefix: typeof TOKEN_PREFIX;
	tokens: string[];
	/** [type, version, summary] */
	sections: Array<[string, number, string]>;
	facts: string[];
	blueprints: string[];
	alerts: { drift: number; policy: number; legacy: number };
	/** Pass 2: [packetId, kind, route, sectionId]. */
	repair?: Array<[string, string, string, string]>;
	branches?: number;
	adapters?: string;
	hash: string;
}

function statusCode(status: string): string {
	if (status === "published") return "p";
	if (status === "scheduled") return "s";
	return "d";
}

export function compileSiteBriefL0(input: SiteBriefInput): { brief: SiteBriefL0; tokens: number } {
	const budget = input.budget ?? L0_TOKEN_TARGET;
	const routesAll: Array<[string, string, string]> = [...input.pages]
		.sort((a, b) => a.path.localeCompare(b.path))
		.map((page) => [page.path, truncate(page.title, 40), statusCode(page.status)]);
	const sectionsAll: Array<[string, number, string]> = [...input.registry.values()]
		.sort((a, b) => a.type.localeCompare(b.type))
		.map((definition) => [definition.type, definition.version, definition.summary]);
	const tokenKeys = themeTokenKeys(input.themeTokens).map((key) => key.slice(TOKEN_PREFIX.length));

	const build = (summaryMax: number, routeCap: number, repairCap = 3): SiteBriefL0 => {
		const routes = routesAll.slice(0, routeCap);
		const core: Omit<SiteBriefL0, "hash"> = {
			v: 1,
			site: truncate(input.site.name, 60),
			routes,
			...(routesAll.length > routes.length ? { moreRoutes: routesAll.length - routes.length } : {}),
			tokenPrefix: TOKEN_PREFIX,
			tokens: tokenKeys,
			sections: sectionsAll.map(([type, version, summary]): [string, number, string] => [type, version, truncate(summary, summaryMax)]),
			facts: [...input.factKeys].sort(),
			blueprints: [...input.blueprints].sort(),
			alerts: {
				drift: input.alerts.registryDrift,
				policy: input.alerts.policyErrors,
				legacy: input.alerts.legacySections,
			},
			...(input.repairAlerts && input.repairAlerts.length > 0
				? { repair: input.repairAlerts.slice(0, repairCap).map(([id, kind, route, sectionId]): [string, string, string, string] => [id, kind, truncate(route, 40), sectionId]) }
				: {}),
			...(input.branches !== undefined && input.branches > 0 ? { branches: input.branches } : {}),
			...(input.adapters ? { adapters: truncate(input.adapters, 80) } : {}),
		};
		return { ...core, hash: hashJson(core) };
	};

	// Progressive trimming until the capsule fits the budget.
	const attempts: Array<[number, number, number]> = [
		[120, 40, 3],
		[80, 30, 3],
		[60, 20, 3],
		[40, 12, 2],
		[24, 8, 1],
		[16, 6, 1],
	];
	let brief = build(120, 40);
	for (const [summaryMax, routeCap, repairCap] of attempts) {
		brief = build(summaryMax, routeCap, repairCap);
		if (estimateTokens(brief) <= budget) break;
	}
	return { brief, tokens: estimateTokens(brief) };
}
