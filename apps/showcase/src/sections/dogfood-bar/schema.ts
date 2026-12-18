import { z } from "zod";

export const schema = z
	.object({
		label: z.string().min(4).max(96),
		description: z.string().min(8).max(200),
		buttonLabel: z.string().min(4).max(60),
	})
	.strict();

export const meta = {
	type: "dogfood-bar",
	version: 1,
	summary: "Vanilla script bar proving live content negotiation via real Accept: text/markdown fetch against this Worker.",
	allowedTokens: ["--token-bg", "--token-surface", "--token-fg", "--token-muted", "--token-accent"],
};
