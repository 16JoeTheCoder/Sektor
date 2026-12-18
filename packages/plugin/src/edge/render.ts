/**
 * SSR helpers for public pages: lazily upcast stored sections, resolve canonical
 * facts, and emit ONLY token overrides that pass validation (defence in depth for
 * values saved outside the MCP gateway, e.g. via the admin form).
 */
import {
	resolvePageFacts,
	upcastSectionTree,
	validateTokenOverrides,
	type FactValues,
	type Section,
	type TokenMap,
} from "@sektor/core";

import type { SektorSiteConfig } from "../site-config.js";

export interface RenderableSection {
	section: Section;
	/** Inline `style` value with validated `--token-*` overrides. */
	style: string;
	/** Scoped `<style>` text for responsive overrides (may be empty). */
	responsiveCss: string;
	children: RenderableSection[];
}

const BREAKPOINTS = { sm: 640, md: 768, lg: 1024 } as const;

function safeLayer(layer: TokenMap | undefined, allowed: readonly string[], theme: TokenMap): TokenMap {
	const out: TokenMap = {};
	for (const [token, value] of Object.entries(layer ?? {})) {
		if (validateTokenOverrides({ tokens: { [token]: value } }, theme, allowed).length === 0) out[token] = value.trim();
	}
	return out;
}

function declarations(tokens: TokenMap): string {
	return Object.entries(tokens)
		.map(([key, value]) => `${key}:${value}`)
		.join(";");
}

function cssIdent(id: string): string {
	return id.replace(/[^A-Za-z0-9_-]/g, "");
}

export function prepareSections(site: SektorSiteConfig, sections: readonly Section[], facts: FactValues): RenderableSection[] {
	const definitions = site.registry.definitions;
	const upcast = upcastSectionTree(sections, definitions).sections;
	const resolved = resolvePageFacts(upcast, facts).sections;
	const build = (section: Section): RenderableSection => {
		const allowed = definitions.get(section.type)?.allowedTokens ?? [];
		const base = safeLayer(section.styles?.tokens, allowed, site.themeTokens);
		const responsive = (Object.keys(BREAKPOINTS) as Array<keyof typeof BREAKPOINTS>)
			.map((bp) => {
				const layer = safeLayer(section.styles?.responsive?.[bp], allowed, site.themeTokens);
				return Object.keys(layer).length === 0
					? ""
					: `@media (min-width:${BREAKPOINTS[bp]}px){#${cssIdent(section.id)}{${declarations(layer)}}}`;
			})
			.join("");
		return { section, style: declarations(base), responsiveCss: responsive, children: (section.children ?? []).map(build) };
	};
	return resolved.map(build);
}
