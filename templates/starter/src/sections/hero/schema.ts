import { z } from "zod";

const link = z.object({
	label: z.string().min(1).max(40),
	href: z.string().min(1).max(300),
});

export const schema = z.object({
	eyebrow: z.string().max(60).optional(),
	headline: z.string().min(3).max(120),
	subheadline: z.string().max(280).optional(),
	primaryCta: link,
	secondaryCta: link.optional(),
	image: z
		.object({
			src: z.string().min(1),
			alt: z.string(),
		})
		.optional(),
	align: z.enum(["left", "center"]).default("left"),
});

export type Props = z.infer<typeof schema>;

export const meta = {
	type: "hero",
	version: 2,
	summary: "Opening statement: eyebrow, serif headline, subheadline, primary/secondary CTA, optional image.",
	allowedTokens: ["--token-bg", "--token-fg", "--token-muted", "--token-accent", "--token-accent-fg"],
};
