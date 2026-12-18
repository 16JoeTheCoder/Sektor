import { z } from "zod";

export const schema = z.object({
	heading: z.string().min(3).max(100),
	intro: z.string().max(280).optional(),
	plans: z
		.array(
			z.object({
				name: z.string().min(2).max(40),
				price: z.number().min(0).max(100_000),
				currency: z.string().max(4).default("$"),
				period: z.string().max(16).default("month"),
				description: z.string().max(200),
				features: z.array(z.string().min(2).max(120)).max(12),
				cta: z.object({ label: z.string().min(1).max(40), href: z.string().min(1).max(300) }),
				highlighted: z.boolean().default(false),
			}),
		)
		.min(1)
		.max(4),
	note: z.string().max(200).optional(),
});

export type Props = z.infer<typeof schema>;

export const meta = {
	type: "pricing",
	version: 1,
	summary: "1-4 plan cards; bind each /plans/N/price to a canonical facts.* price for cascade updates.",
	allowedTokens: ["--token-bg", "--token-surface", "--token-fg", "--token-accent", "--token-accent-fg"],
};
