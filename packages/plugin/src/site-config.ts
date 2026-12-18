/**
 * The host-site contract. A Sektor site exports one `SektorSiteConfig` from
 * `src/sektor/site.ts`; the `sektor()` Astro integration exposes it to the plugin
 * runtime as `virtual:sektor/site`. Everything here is plain data + pure functions.
 */
import {
	BlueprintDefinitionSchema,
	type BlueprintDefinition,
	type FactValue,
	type TokenMap,
} from "@sektor/core";

import type { SektorSectionRegistry } from "./registry/loader.js";

export interface SektorSiteInfo {
	name: string;
	description: string;
	/** Absolute origin used for llms.txt links; falls back to the request origin. */
	url?: string | undefined;
}

/** Erased facts schema (from `defineFactsSchema`). */
export interface SektorFactsContract {
	readonly keys: readonly string[];
	validateFact(key: string, value: unknown): { ok: true; value: FactValue } | { ok: false; message: string };
}

export interface SektorSiteConfig {
	site: SektorSiteInfo;
	registry: SektorSectionRegistry;
	themeTokens: TokenMap;
	facts: SektorFactsContract;
	/** Seed values (e.g. `.cms-brain/facts.snapshot.json`) used when D1 has no value yet. */
	seedFacts?: Readonly<Record<string, FactValue>> | undefined;
	blueprints: readonly BlueprintDefinition[];
	/** EmDash collections whose entries carry a Sektor `sections` field. Default `["pages"]`. */
	collections?: readonly string[] | undefined;
	/** Name of the JSON field holding `Section[]`. Default `sections`. */
	sectionsField?: string | undefined;
	/** Non-CMS public routes for link validation (e.g. `/`, `/blog`). */
	staticPaths?: readonly string[] | undefined;
	/** Map a collection entry to its public path. Default `/{slug}` (`home` -> `/`). */
	pathFor?: ((collection: string, slug: string) => string) | undefined;
}

export interface SektorAdminSiteConfig {
	registry: SektorSectionRegistry;
	themeTokens: TokenMap;
	factKeys: readonly string[];
	/** Compiled theme/Tailwind CSS injected into the isolated preview iframe. */
	previewCss?: string | undefined;
}

export function defineSektorSite(config: SektorSiteConfig): SektorSiteConfig {
	for (const blueprint of config.blueprints) BlueprintDefinitionSchema.parse(blueprint);
	return config;
}

export function defineSektorAdmin(config: SektorAdminSiteConfig): SektorAdminSiteConfig {
	return config;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object";
}

/** Runtime guard for values arriving through the virtual module boundary. */
export function assertSiteConfig(value: unknown): SektorSiteConfig {
	if (!isRecord(value)) throw new TypeError("virtual:sektor/site must default-export defineSektorSite({...})");
	const registry = value.registry;
	if (!isRecord(registry) || !(registry.definitions instanceof Map)) {
		throw new TypeError("Sektor site config is missing `registry` (use createSectionRegistry)");
	}
	if (!isRecord(value.site) || typeof value.site.name !== "string") throw new TypeError("Sektor site config is missing `site.name`");
	if (!isRecord(value.themeTokens)) throw new TypeError("Sektor site config is missing `themeTokens`");
	const facts = value.facts;
	if (!isRecord(facts) || typeof facts.validateFact !== "function" || !Array.isArray(facts.keys)) {
		throw new TypeError("Sektor site config is missing `facts` (use defineFactsSchema)");
	}
	if (!Array.isArray(value.blueprints)) throw new TypeError("Sektor site config is missing `blueprints`");
	return value as unknown as SektorSiteConfig;
}

export function assertAdminConfig(value: unknown): SektorAdminSiteConfig {
	if (!isRecord(value) || !isRecord(value.registry) || !(value.registry.definitions instanceof Map)) {
		throw new TypeError("virtual:sektor/admin must default-export defineSektorAdmin({...})");
	}
	return value as unknown as SektorAdminSiteConfig;
}

export function collectionsOf(site: SektorSiteConfig): readonly string[] {
	return site.collections && site.collections.length > 0 ? site.collections : ["pages"];
}

export function sectionsFieldOf(site: SektorSiteConfig): string {
	return site.sectionsField ?? "sections";
}

export function pathFor(site: SektorSiteConfig, collection: string, slug: string): string {
	if (site.pathFor) return site.pathFor(collection, slug);
	return slug === "home" || slug === "index" ? "/" : `/${slug}`;
}
