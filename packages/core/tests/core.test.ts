import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
	MigrationChainError,
	PatchError,
	apcaContrast,
	applyPatch,
	compileSiteBriefL0,
	computeFactCascadePatches,
	createRegistryMap,
	defineSection,
	diffDocuments,
	eraseSection,
	estimateTokens,
	evaluatePolicy,
	parseColor,
	parseThemeCss,
	resolveSectionFacts,
	serializePageToMarkdown,
	upcastSection,
	validateTokenOverrides,
	type PageDocument,
	type Section,
} from "../src/index.js";

const hero = defineSection({
	type: "hero",
	version: 2,
	summary: "Hero with headline and CTA",
	schema: z.object({
		headline: z.string().min(1),
		primaryCta: z.object({ label: z.string(), href: z.string() }),
		image: z.object({ src: z.string(), alt: z.string() }).optional(),
	}),
	allowedTokens: ["--token-bg", "--token-fg", "--token-accent"],
	defaults: { headline: "Hello", primaryCta: { label: "Start", href: "/" } },
	migrations: {
		2: (prev) => {
			const { ctaText, ...rest } = prev;
			return { ...rest, primaryCta: { label: String(ctaText ?? "Start"), href: "/" } };
		},
	},
});
const registry = createRegistryMap([eraseSection(hero)]);
const meta = { source: "agent" as const, updatedAt: "2026-01-01T00:00:00.000Z" };
const theme = parseThemeCss(`@theme static { --token-bg: #ffffff; --token-surface: #f4f4f5; --token-fg: #111111; --token-muted: #52525b; --token-accent: #1d4ed8; --token-accent-fg: #ffffff; --color-lemon: #fff7a1; --color-ink: #0b0b0b; }`);

describe("APCA 0.0.98G-4g", () => {
	it("matches published reference values", () => {
		expect(apcaContrast("#000000", "#ffffff")).toBeCloseTo(106.04, 1);
		expect(apcaContrast("#ffffff", "#000000")).toBeCloseTo(-107.88, 1);
		expect(apcaContrast("#888888", "#ffffff")).toBeCloseTo(63.06, 1);
		expect(apcaContrast("#ffffff", "#888888")).toBeCloseTo(-68.54, 1);
	});
	it("parses rgb, hsl and oklch", () => {
		expect(parseColor("rgb(255 0 0 / 50%)")).toMatchObject({ r: 255, g: 0, b: 0, a: 0.5 });
		expect(parseColor("hsl(0, 0%, 100%)")).toMatchObject({ r: 255, g: 255, b: 255 });
		const white = parseColor("oklch(1 0 0)");
		expect(Math.round(white?.r ?? 0)).toBe(255);
	});
});

describe("token overrides", () => {
	it("rejects raw hex, injections, unwhitelisted keys and low contrast", () => {
		const v = validateTokenOverrides(
			{ tokens: { "--token-bg": "#ff0000", "--token-accent": "url(x)", "--token-radius": "4px", color: "red" } },
			theme,
			hero.allowedTokens,
		);
		expect(v.map((x) => x.code).sort()).toEqual(["INJECTION", "RAW_COLOR", "TOKEN_NOT_ALLOWED", "TOKEN_PREFIX"]);
		const low = validateTokenOverrides({ tokens: { "--token-bg": "lemon", "--token-fg": "var(--color-lemon)" } }, theme, hero.allowedTokens);
		expect(low.some((x) => x.code === "CONTRAST_TOO_LOW")).toBe(true);
		const ok = validateTokenOverrides({ tokens: { "--token-bg": "var(--color-lemon)", "--token-fg": "ink" } }, theme, hero.allowedTokens);
		expect(ok).toEqual([]);
	});
});

describe("RFC 6902", () => {
	const doc = { a: { b: [1, 2, 3] }, c: "x" };
	it("applies all ops immutably", () => {
		const out = applyPatch(doc, [
			{ op: "add", path: "/a/b/-", value: 4 },
			{ op: "remove", path: "/a/b/0" },
			{ op: "replace", path: "/c", value: "y" },
			{ op: "copy", from: "/c", path: "/d" },
			{ op: "move", from: "/d", path: "/e" },
			{ op: "test", path: "/e", value: "y" },
			{ op: "add", path: "/k~1l", value: true },
		]);
		expect(out).toEqual({ a: { b: [2, 3, 4] }, c: "y", e: "y", "k/l": true });
		expect(doc).toEqual({ a: { b: [1, 2, 3] }, c: "x" });
	});
	it("guards prototype pollution, limits and failed tests", () => {
		expect(() => applyPatch(doc, [{ op: "add", path: "/__proto__/x", value: 1 }])).toThrow(PatchError);
		expect(() => applyPatch(doc, JSON.parse('[{"op":"add","path":"/z","value":{"__proto__":{"p":1}}}]'))).toThrow(/forbidden/);
		expect(() => applyPatch(doc, [{ op: "test", path: "/c", value: "nope" }])).toThrow(/Test failed/);
		expect(() => applyPatch(doc, Array.from({ length: 65 }, () => ({ op: "test", path: "/c", value: "x" })))).toThrow(/max 64/);
	});
	it("diff round-trips", () => {
		const after = { a: { b: [1, 5] }, z: 1 };
		expect(applyPatch(doc, diffDocuments(doc, after))).toEqual(after);
	});
});

describe("upcaster", () => {
	const legacy: Section = { id: "hero_legacy1", type: "hero", version: 1, props: { headline: "Hi", ctaText: "Go" }, meta };
	it("upcasts v1 -> v2", () => {
		const result = upcastSection(legacy, eraseSection(hero));
		expect(result.upgraded).toBe(true);
		expect(result.section.props).toEqual({ headline: "Hi", primaryCta: { label: "Go", href: "/" } });
		expect(legacy.version).toBe(1);
	});
	it("throws typed errors on broken chains", () => {
		const broken = { ...eraseSection(hero), migrations: {} };
		expect(() => upcastSection(legacy, broken)).toThrow(MigrationChainError);
	});
});

describe("facts + policy + markdown + brief", () => {
	const page: PageDocument = {
		slug: "pricing",
		title: "Pricing that scales",
		seo: { title: "Pricing that scales with you", description: "" },
		sections: [
			{
				id: "hero_a1b2",
				type: "hero",
				version: 2,
				props: { headline: "Pro is {{facts.pro_price}} a month", primaryCta: { label: "Go", href: "/missing" }, image: { src: "/a.png", alt: "" } },
				dataBindings: { "/primaryCta/label": "facts.cta_label" },
				meta,
			},
		],
	};
	it("resolves facts and computes cascades", () => {
		const resolved = resolveSectionFacts(page.sections[0] as Section, { pro_price: 49, cta_label: "Buy" });
		expect(resolved.section.props.headline).toBe("Pro is 49 a month");
		expect((resolved.section.props.primaryCta as { label: string }).label).toBe("Buy");
		const cascade = computeFactCascadePatches("cta_label", "Go", "Buy now", [{ collection: "pages", entryId: "1", slug: "pricing", sections: page.sections }]);
		expect(cascade.bundles[0]?.ops).toEqual([
			{ op: "test", path: "/sections/0/props/primaryCta/label", value: "Go" },
			{ op: "replace", path: "/sections/0/props/primaryCta/label", value: "Buy now" },
		]);
	});
	it("policy gate flags seo, alt, links and facts deterministically", () => {
		const result = evaluatePolicy({ page, routes: { paths: ["/", "/pricing"] }, themeTokens: theme, registry, facts: { pro_price: 49 } });
		expect(result.pass).toBe(false);
		const codes = result.errors.map((e) => e.code);
		expect(codes).toEqual(expect.arrayContaining(["SEO_DESCRIPTION_MISSING", "IMAGE_ALT_MISSING", "BROKEN_INTERNAL_LINK", "FACT_MISSING"]));
		expect(result.compactReason.length).toBeGreaterThan(0);
		expect(result.compactReason.length).toBeLessThanOrEqual(500);
		expect(evaluatePolicy({ page, routes: { paths: ["/", "/pricing"] }, themeTokens: theme, registry, facts: { pro_price: 49 } })).toEqual(result);
	});
	it("renders markdown without html", () => {
		const md = serializePageToMarkdown(page, [resolveSectionFacts(page.sections[0] as Section, { pro_price: 49, cta_label: "Buy" }).section]);
		expect(md).toContain("## Pro is 49 a month");
		expect(md).not.toMatch(/<[a-z]/i);
	});
	it("compiles a bounded L0 brief", () => {
		const { brief, tokens } = compileSiteBriefL0({
			site: { name: "Demo" },
			pages: Array.from({ length: 60 }, (_, i) => ({ slug: `p${i}`, path: `/p${i}`, title: `Page number ${i} with a long title`, status: "published" })),
			themeTokens: theme,
			registry,
			factKeys: ["pro_price"],
			alerts: { registryDrift: 0, policyErrors: 1, legacySections: 2 },
			blueprints: ["landing-page"],
		});
		expect(tokens).toBe(estimateTokens(brief));
		expect(tokens).toBeLessThanOrEqual(500);
		expect(brief.moreRoutes).toBeGreaterThan(0);
	});
});
