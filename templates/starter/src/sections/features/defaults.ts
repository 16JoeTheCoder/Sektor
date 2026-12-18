import type { Props } from "./schema";

export const defaults: Props = {
	eyebrow: "Why Sektor",
	heading: "Built for the way agents actually edit",
	intro: "Every change is a small, typed, reviewable delta instead of a full-page rewrite.",
	columns: "3",
	surface: "raised",
	items: [
		{ icon: "◆", title: "Typed sections", description: "Zod schemas define every prop, so invalid content never reaches a draft." },
		{ icon: "≈", title: "Canonical facts", description: "Change a price once and every bound section updates through one cascade patch." },
		{ icon: "✓", title: "Policy gate", description: "SEO, alt text, links and APCA contrast are checked before anything publishes." },
	],
};
