import { z } from "zod";

export const schema = z
	.object({
		index: z.string().min(2).max(8),
		kicker: z.string().min(2).max(60),
		heading: z.string().min(6).max(120),
		lead: z.string().min(10).max(260),
		freePrice: z.string().min(2).max(32),
		scalePrice: z.string().min(2).max(32),
		cloudHeading: z.string().min(4).max(80),
	})
	.strict();

export const meta = {
	type: "pricing-waitlist",
	version: 1,
	summary: "Transparent 3-tier Cloudflare Free/Paid/Cloud matrix paired with a real D1-backed waitlist form.",
	allowedTokens: ["--token-bg", "--token-surface", "--token-fg", "--token-muted", "--token-accent"],
};
