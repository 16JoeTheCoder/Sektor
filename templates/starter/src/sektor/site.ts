/**
 * Server-side Sektor site config (exposed to the plugin as `virtual:sektor/site`).
 * Sections are auto-discovered from src/sections/<type>/ — never registered by hand.
 */
import { BlueprintDefinitionSchema, parseThemeCss, type FactValue } from "@sektor/core";
import { createSectionRegistry, defineSektorSite } from "@sektor/plugin";
import { z } from "zod";

import blueprintsJson from "../../.cms-brain/blueprints.json";
import factsSnapshot from "../../.cms-brain/facts.snapshot.json";
import { facts } from "../facts.schema";
import themeCss from "../styles/theme.css?raw";

export const registry = createSectionRegistry({
	schemas: import.meta.glob("../sections/*/schema.ts", { eager: true }),
	defaults: import.meta.glob("../sections/*/defaults.ts", { eager: true }),
	migrations: import.meta.glob("../sections/*/migrate.ts", { eager: true }),
	// Lazy maps: only their keys are needed for drift detection on the server.
	components: import.meta.glob("../sections/*/Component.astro"),
	previews: import.meta.glob("../sections/*/Preview.tsx"),
});

const seedFacts: Record<string, FactValue> = z
	.record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
	.parse(factsSnapshot);

export default defineSektorSite({
	site: {
		name: "Sektor",
		description: "Memory-first, agent-native CMS for Cloudflare: typed sections, canonical facts and a 5-tool MCP gateway.",
	},
	registry,
	themeTokens: parseThemeCss(themeCss),
	facts,
	seedFacts,
	blueprints: z.array(BlueprintDefinitionSchema).parse(blueprintsJson),
	collections: ["pages"],
	sectionsField: "sections",
	staticPaths: ["/", "/llms.txt", "/llms-full.txt"],
	pathFor: (_collection, slug) => (slug === "home" ? "/" : `/${slug}`),
});
