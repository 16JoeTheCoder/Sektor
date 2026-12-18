/**
 * Load the REAL `@sektor/starter` site config in plain Node (tsx), without Vite:
 * section modules, theme.css, facts schema, blueprints and the facts snapshot.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { BlueprintDefinitionSchema, parseThemeCss, type FactValue } from "@sektor/core";
import { createSectionRegistry, defineSektorSite, type SektorFactsContract, type SektorSiteConfig } from "@sektor/plugin";
import { z } from "zod";

export const starterRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../templates/starter");

export async function loadStarterSite(): Promise<SektorSiteConfig> {
	const sectionsDir = join(starterRoot, "src", "sections");
	const schemas: Record<string, unknown> = {};
	const defaults: Record<string, unknown> = {};
	const migrations: Record<string, unknown> = {};
	const components: Record<string, unknown> = {};
	const previews: Record<string, unknown> = {};
	for (const type of readdirSync(sectionsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()) {
		const file = (name: string) => join(sectionsDir, type, name);
		const key = (name: string) => `./sections/${type}/${name}`;
		schemas[key("schema.ts")] = await import(file("schema.ts"));
		defaults[key("defaults.ts")] = await import(file("defaults.ts"));
		migrations[key("migrate.ts")] = await import(file("migrate.ts"));
		if (existsSync(file("Component.astro"))) components[key("Component.astro")] = true;
		if (existsSync(file("Preview.tsx"))) previews[key("Preview.tsx")] = true;
	}
	const factsModule = (await import(join(starterRoot, "src", "facts.schema.ts"))) as { facts: SektorFactsContract };
	const seedFacts: Record<string, FactValue> = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).parse(JSON.parse(readFileSync(join(starterRoot, ".cms-brain", "facts.snapshot.json"), "utf8")));
	return defineSektorSite({
		site: { name: "Sektor", description: "Memory-first, agent-native CMS for Cloudflare: typed sections, canonical facts and a 5-tool MCP gateway." },
		registry: createSectionRegistry({ schemas, defaults, migrations, components, previews }),
		themeTokens: parseThemeCss(readFileSync(join(starterRoot, "src", "styles", "theme.css"), "utf8")),
		facts: factsModule.facts,
		seedFacts,
		blueprints: z.array(BlueprintDefinitionSchema).parse(JSON.parse(readFileSync(join(starterRoot, ".cms-brain", "blueprints.json"), "utf8"))),
		collections: ["pages"],
		sectionsField: "sections",
		staticPaths: ["/", "/llms.txt", "/llms-full.txt"],
		pathFor: (_collection, slug) => (slug === "home" ? "/" : `/${slug}`),
	});
}

export interface SeedPage {
	slug: string;
	status: "published" | "draft";
	data: Record<string, unknown>;
}

/** The starter's real seeded pages plus the scenario's launch draft (missing SEO description on purpose). */
export function scenarioPages(): SeedPage[] {
	const seed = JSON.parse(readFileSync(join(starterRoot, "seed", "seed.json"), "utf8")) as { content: { pages: SeedPage[] } };
	return [
		...seed.content.pages,
		{
			slug: "launch",
			status: "draft",
			data: {
				title: "Launch week: Sektor 0.2 ships today",
				sections: [
					{
						id: "hero_launch01",
						type: "hero",
						version: 2,
						props: { eyebrow: "Release notes", headline: "Sektor 0.2: branches, bandits and Sentinel", subheadline: "Everything agents need to ship safely on Workers Free.", primaryCta: { label: "See pricing", href: "/pricing" }, align: "left" },
						meta: { source: "human", updatedAt: "2026-12-01T00:00:00.000Z" },
					},
				],
			},
		},
	];
}
