import { z } from "zod";

export const schema = z
	.object({
		index: z.string().min(2).max(8),
		kicker: z.string().min(2).max(80),
		heading: z.string().min(4).max(120),
		lead: z.string().min(8).max(320),
		isHero: z.boolean().optional(),
		showBenchmarkTable: z.boolean().optional(),
		blocks: z
			.array(
				z
					.object({
						tag: z.string().min(2).max(32),
						title: z.string().min(2).max(96),
						body: z.string().min(8).max(520),
						code: z.string().max(1200).optional(),
					})
					.strict(),
			)
			.min(1)
			.max(8),
	})
	.strict();

export const meta = {
	type: "prose-grid",
	version: 1,
	summary: "Architectural Vellum technical specification grid with optional code snippets and live benchmark table.",
	allowedTokens: ["--token-bg", "--token-surface", "--token-fg", "--token-muted", "--token-accent"],
};
