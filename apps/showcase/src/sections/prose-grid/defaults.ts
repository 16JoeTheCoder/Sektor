import type { z } from "zod";

import type { schema } from "./schema";

export const defaults: z.infer<typeof schema> = {
	index: "01",
	kicker: "TECHNICAL SPECIFICATION",
	heading: "Under the hood of Sektor.",
	lead: "Transparent architecture, deterministic benchmarks, and open-source licensing.",
	isHero: false,
	showBenchmarkTable: false,
	blocks: [
		{
			tag: "SPEC-01",
			title: "Native EmDash Plugin",
			body: "Sektor runs as a native EmDash 1.8.0 plugin on Astro 7.5.2 and @astrojs/cloudflare@14.4.11.",
		},
	],
};
