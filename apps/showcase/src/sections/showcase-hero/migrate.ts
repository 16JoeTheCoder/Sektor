/**
 * v1 -> v2 upcaster for `showcase-hero`:
 * v1 used a flat `ctaLabel` / `ctaHref` pair and omitted `kpis` / `quickstartCmd`.
 * v2 upgrades to structured `primaryCta`, `secondaryCta`, `quickstartCmd`, and `kpis`.
 */
import { defaults } from "./defaults";

export const fixtures: Record<number, Record<string, unknown>> = {
	1: {
		kicker: "[00 / SEKTOR v0.2.0]",
		headline: "The agent-native CMS for Cloudflare.",
		subheadline: "Memory-first typed sections, canonical facts, and a 5-tool MCP gateway on Workers Free.",
		ctaLabel: "Try Simulator",
		ctaHref: "#simulator",
	},
};

export const migrations: Record<number, (props: Record<string, unknown>) => Record<string, unknown>> = {
	2: (props) => ({
		kicker: typeof props.kicker === "string" ? props.kicker : defaults.kicker,
		headline: typeof props.headline === "string" ? props.headline : defaults.headline,
		subheadline: typeof props.subheadline === "string" ? props.subheadline : defaults.subheadline,
		quickstartCmd: typeof props.quickstartCmd === "string" ? props.quickstartCmd : defaults.quickstartCmd,
		primaryCta: {
			label: typeof props.ctaLabel === "string" ? props.ctaLabel : defaults.primaryCta.label,
			href: typeof props.ctaHref === "string" ? props.ctaHref : defaults.primaryCta.href,
		},
		secondaryCta: defaults.secondaryCta,
		kpis: defaults.kpis,
	}),
};
