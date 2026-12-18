/**
 * Live server-side telemetry computation for `apps/showcase`.
 * Zero hardcoded L0 capsule token counts or beacon byte counts.
 */
import { gzipSync } from "node:zlib";

import { compileSiteBriefL0 } from "@sektor/core";
import { SEKTOR_BEACON_SOURCE } from "@sektor/plugin/edge";

import site from "../sektor/site";

export const BEACON_GZIP_BYTES: number = gzipSync(SEKTOR_BEACON_SOURCE).byteLength;

const DEFAULT_SHOWCASE_PAGES = [
	{ slug: "home", path: "/", title: "Sektor — The Agent-Native Cloudflare CMS", status: "published" },
	{ slug: "dashboard", path: "/dashboard", title: "Live Control Plane — Sektor", status: "published" },
	{ slug: "about", path: "/about", title: "Architecture & Transparency — Sektor", status: "published" },
	{ slug: "benchmarks", path: "/benchmarks", title: "Reproducible o200k_base Benchmarks — Sektor", status: "published" },
	{ slug: "docs", path: "/docs", title: "Developer & Agent Quickstart — Sektor", status: "published" },
] as const;

export const SHOWCASE_L0_CAPSULE_TOKENS: number = compileSiteBriefL0({
	site: { name: site.site.name, url: "https://sektor.josefyang.com" },
	pages: DEFAULT_SHOWCASE_PAGES,
	themeTokens: site.themeTokens,
	registry: site.registry.definitions,
	factKeys: Object.keys(site.seedFacts ?? {}),
	blueprints: (site.blueprints ?? []).map((b) => b.slug),
	alerts: { registryDrift: 0, policyErrors: 0, legacySections: 0 },
}).tokens;
