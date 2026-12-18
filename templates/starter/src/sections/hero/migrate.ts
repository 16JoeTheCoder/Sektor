import type { SectionMigrations } from "@sektor/core";

/**
 * v1 stored the CTA as a bare string (`ctaText`, optional `ctaHref`).
 * v2 models it as `primaryCta: { label, href }`.
 */
export const migrations: SectionMigrations = {
	2: (prev) => {
		const { ctaText, ctaHref, ...rest } = prev;
		const label = typeof ctaText === "string" && ctaText.trim().length > 0 ? ctaText.trim().slice(0, 40) : "Get started";
		const href = typeof ctaHref === "string" && ctaHref.length > 0 ? ctaHref : "/";
		return { align: "left", ...rest, primaryCta: { label, href } };
	},
};

/** Synthetic legacy fixtures exercised by `sektor validate` (keyed by source version). */
export const fixtures = {
	1: { headline: "Ship pages your agents can safely edit", ctaText: "Start free", ctaHref: "/pricing" },
};
