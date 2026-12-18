import type { Props } from "./schema";

export const defaults: Props = {
	heading: "Simple pricing that scales with your edits",
	intro: "Both plans run on Cloudflare Workers Free. Upgrade only when your team does.",
	plans: [
		{
			name: "Starter",
			price: 19,
			currency: "$",
			period: "month",
			description: "For a single site with a handful of editors and agents.",
			features: ["1 site", "5-tool MCP gateway", "Policy gate + APCA checks"],
			cta: { label: "Start with Starter", href: "/" },
			highlighted: false,
		},
		{
			name: "Pro",
			price: 49,
			currency: "$",
			period: "month",
			description: "For teams shipping daily with agents in the loop.",
			features: ["Unlimited sites", "Canonical fact cascades", "Priority support"],
			cta: { label: "Go Pro", href: "/" },
			highlighted: true,
		},
	],
	note: "Prices in USD, billed monthly. Cancel anytime.",
};
