import { z } from "zod";

export const schema = z.object({
	heading: z.string().min(3).max(100),
	intro: z.string().max(280).optional(),
	pagesPerMonth: z.number().int().min(1).max(100_000),
	editsPerPage: z.number().int().min(1).max(1_000),
	naiveTokensPerEdit: z.number().int().min(100).max(1_000_000),
	sektorTokensPerEdit: z.number().int().min(10).max(1_000_000),
	usdPerMillionTokens: z.number().min(0.01).max(1_000),
});

export type Props = z.infer<typeof schema>;

export const meta = {
	type: "interactive-calculator",
	version: 1,
	summary: "Token/cost savings calculator: React 19 client:visible island + vanilla unit toggle (<45 KB gz).",
	allowedTokens: ["--token-bg", "--token-surface", "--token-fg", "--token-accent"],
	islandBudgetKb: 12,
};
