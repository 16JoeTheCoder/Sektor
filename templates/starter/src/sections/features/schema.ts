import { z } from "zod";

export const schema = z.object({
	eyebrow: z.string().max(60).optional(),
	heading: z.string().min(3).max(100),
	intro: z.string().max(280).optional(),
	columns: z.enum(["2", "3", "4"]).default("3"),
	surface: z.enum(["plain", "raised"]).default("raised"),
	items: z
		.array(
			z.object({
				icon: z.string().max(4).optional(),
				title: z.string().min(2).max(60),
				description: z.string().min(3).max(240),
			}),
		)
		.min(2)
		.max(12),
});

export type Props = z.infer<typeof schema>;

export const meta = {
	type: "features",
	version: 1,
	summary: "Responsive grid of 2-12 feature cards (icon glyph, title, description) on plain or raised surface.",
	allowedTokens: ["--token-bg", "--token-surface", "--token-fg", "--token-muted", "--token-border"],
};
