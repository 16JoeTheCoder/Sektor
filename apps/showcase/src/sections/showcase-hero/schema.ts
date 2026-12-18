import { z } from "zod";

export const schema = z
	.object({
		kicker: z.string().min(4).max(96),
		headline: z.string().min(8).max(120),
		subheadline: z.string().min(12).max(260),
		quickstartCmd: z.string().min(4).max(160),
		primaryCta: z
			.object({
				label: z.string().min(2).max(40),
				href: z.string().min(1).max(200),
			})
			.strict(),
		secondaryCta: z
			.object({
				label: z.string().min(2).max(40),
				href: z.string().min(1).max(200),
			})
			.strict(),
		kpis: z
			.array(
				z
					.object({
						code: z.string().min(2).max(16),
						label: z.string().min(2).max(48),
						value: z.string().min(1).max(40),
					})
					.strict(),
			)
			.min(2)
			.max(4),
	})
	.strict();

export const meta = {
	type: "showcase-hero",
	version: 2,
	summary: "Architectural Vellum flagship hero with copyable CLI bar, KPI strip, and lazy isometric blueprint canvas.",
	allowedTokens: ["--token-bg", "--token-surface", "--token-fg", "--token-muted", "--token-accent", "--token-accent-fg"],
	islandBudgetKb: 220,
};
