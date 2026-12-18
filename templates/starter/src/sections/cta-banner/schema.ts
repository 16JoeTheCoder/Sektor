import { z } from "zod";

export const schema = z.object({
	heading: z.string().min(3).max(100),
	body: z.string().max(240).optional(),
	cta: z.object({ label: z.string().min(1).max(40), href: z.string().min(1).max(300) }),
	tone: z.enum(["accent", "night"]).default("night"),
});

export type Props = z.infer<typeof schema>;

export const meta = {
	type: "cta-banner",
	version: 1,
	summary: "High-contrast closing callout (accent or night tone) with one internal-link CTA.",
	allowedTokens: ["--token-accent", "--token-accent-fg"],
};
