import { z } from "zod";

export const schema = z
	.object({
		index: z.string().min(2).max(8),
		kicker: z.string().min(2).max(60),
		heading: z.string().min(6).max(120),
		lead: z.string().min(10).max(260),
		codeLaneSteps: z
			.array(
				z
					.object({
						code: z.string().min(2).max(24),
						title: z.string().min(2).max(64),
						detail: z.string().min(6).max(180),
					})
					.strict(),
			)
			.min(2)
			.max(6),
		liveLaneSteps: z
			.array(
				z
					.object({
						code: z.string().min(2).max(24),
						title: z.string().min(2).max(64),
						detail: z.string().min(6).max(180),
					})
					.strict(),
			)
			.min(2)
			.max(6),
	})
	.strict();

export const meta = {
	type: "architecture-lanes",
	version: 1,
	summary: "Two-Lane System Schematic separating Local Code Lane from Live MCP Lane with $0/mo Free vs $5/mo Paid Adapters toggle.",
	allowedTokens: ["--token-bg", "--token-surface", "--token-fg", "--token-muted", "--token-accent"],
};
