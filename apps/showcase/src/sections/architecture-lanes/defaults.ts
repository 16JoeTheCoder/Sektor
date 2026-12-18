import type { z } from "zod";

import type { schema } from "./schema";

export const defaults: z.infer<typeof schema> = {
	index: "03",
	kicker: "TWO-LANE SYSTEM SCHEMATIC",
	heading: "Strict separation between local code and live agent mutations.",
	lead: "Engineers ship typed Astro components and APCA theme contracts in Git. AI agents operate safely inside the 5-tool MCP lane with D1 copy-on-write branching and human approval.",
	codeLaneSteps: [
		{ code: "CL-01", title: "5-File Section Contracts", detail: "schema.ts, Component.astro, Preview.tsx, defaults.ts, and migrate.ts auto-discovered from src/sections/." },
		{ code: "CL-02", title: "sektor validate + doctor", detail: "Type-checks Preview.tsx parity, tests v1→vN upcasters, verifies APCA tokens, and asserts <= 45 KB island budgets." },
		{ code: "CL-03", title: "Local Playwright Oracle", detail: "sektor verify audits desktop 1280 and mobile 375 for overflow, broken images, tap targets, and <= 150-token reports." },
	],
	liveLaneSteps: [
		{ code: "ML-01", title: "L0→L3 Progressive Context", detail: "310-token site_brief replaces multi-turn schema dumps; on-demand schemas load only when patching." },
		{ code: "ML-02", title: "D1 CoW Branching & Sentinel", detail: "Agents fork pages in D1, render HMAC-signed noindex previews, and cluster 984 B beacon errors into Repair Packets." },
		{ code: "ML-03", title: "Unified Review Inbox", detail: "Human editors inspect plain-English diffs + Before/After split slider and approve or causally roll back in one click." },
	],
};
