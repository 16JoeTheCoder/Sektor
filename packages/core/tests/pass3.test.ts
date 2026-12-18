import { describe, expect, it } from "vitest";

import {
	formatHumanDiff,
	getThemePreset,
	ReviewInboxActionInputSchema,
	serializeThemeCssOverrides,
	stripPrototypeKeys,
	THEME_PRESETS,
	validateThemePreset,
	type Section,
} from "../src/index.js";

function section(overrides: Partial<Section> & { id: string; type: string }): Section {
	return {
		version: 1,
		props: {},
		meta: { source: "agent", updatedAt: "2026-12-18T00:00:00.000Z" },
		...overrides,
	};
}

describe("Pass 3 core contracts", () => {
	it("formatHumanDiff classifies added, edited, restyled, moved, and removed sections accurately", () => {
		const before: Section[] = [
			section({
				id: "hero_01",
				type: "hero",
				props: { headline: "Old headline", primaryCta: { label: "Start", href: "/start" } },
			}),
			section({
				id: "feat_02",
				type: "features",
				props: { heading: "Why Sektor" },
				styles: { tokens: { "--token-bg": "var(--token-bg)" } },
			}),
			section({
				id: "price_03",
				type: "pricing",
				props: { heading: "Plans" },
			}),
			section({
				id: "legacy_04",
				type: "cta-banner",
				props: { headline: "Old banner" },
			}),
		];

		const after: Section[] = [
			section({
				id: "price_03",
				type: "pricing",
				props: { heading: "Plans" },
			}),
			section({
				id: "hero_01",
				type: "hero",
				props: { headline: "New architectural headline", primaryCta: { label: "Launch", href: "/dashboard" } },
			}),
			section({
				id: "feat_02",
				type: "features",
				props: { heading: "Why Sektor" },
				styles: { tokens: { "--token-bg": "var(--token-surface)" } },
			}),
			section({
				id: "docs_05",
				type: "code-quickstart",
				props: { title: "Quickstart", command: "corepack pnpm dev" },
			}),
		];

		const cards = formatHumanDiff(before, after);
		const byId = new Map(cards.map((card) => [card.sectionId, card]));

		expect(byId.get("legacy_04")?.kind).toBe("removed");
		expect(byId.get("legacy_04")?.label).toContain("Removed CTA Banner");

		expect(byId.get("docs_05")?.kind).toBe("added");
		expect(byId.get("docs_05")?.label).toContain("Added Code Quickstart");
		expect(byId.get("docs_05")?.rawOps[0]?.op).toBe("add");

		expect(byId.get("price_03")?.kind).toBe("moved");
		expect(byId.get("price_03")?.label).toContain("#3 → #1");
		expect(byId.get("price_03")?.rawOps[0]?.op).toBe("move");

		expect(byId.get("hero_01")?.kind).toBe("edited");
		expect(byId.get("hero_01")?.fieldChanges.some((c) => c.fieldLabel === "Headline" && c.afterPreview.includes("architectural"))).toBe(true);
		expect(byId.get("hero_01")?.fieldChanges.some((c) => c.fieldLabel.includes("Primary CTA"))).toBe(true);

		expect(byId.get("feat_02")?.kind).toBe("restyled");
		expect(byId.get("feat_02")?.fieldChanges.some((c) => c.fieldLabel.includes("--token-bg"))).toBe(true);
	});

	it("formatHumanDiff and stripPrototypeKeys eliminate prototype-pollution keys", () => {
		const maliciousProps = JSON.parse('{"headline":"Safe","__proto__":{"polluted":true},"nested":{"constructor":"bad","prototype":"worse","ok":"yes"}}') as Record<string, unknown>;
		const cleaned = stripPrototypeKeys(maliciousProps);
		expect(Object.keys(cleaned)).toEqual(["headline", "nested"]);
		expect(Object.keys(cleaned.nested as Record<string, unknown>)).toEqual(["ok"]);

		const before: Section[] = [section({ id: "hero_sec1", type: "hero", props: { headline: "Before" } })];
		const after: Section[] = [section({ id: "hero_sec1", type: "hero", props: maliciousProps })];
		const cards = formatHumanDiff(before, after);
		const serialized = JSON.stringify(cards);
		expect(serialized).not.toContain("__proto__");
		expect(serialized).not.toContain("constructor");
		expect(serialized).not.toContain("prototype");
	});

	it("all 4 curated THEME_PRESETS pass APCA validation with strong contrast", () => {
		expect(THEME_PRESETS.map((preset) => preset.id)).toEqual([
			"architectural-vellum",
			"drafting-mono",
			"cobalt-blueprint",
			"slate-console",
		]);
		for (const preset of THEME_PRESETS) {
			const result = validateThemePreset({ ...preset.tokens });
			expect(result.ok, `${preset.id} issues: ${JSON.stringify(result.issues)}`).toBe(true);
			expect(result.minBodyLc).toBeGreaterThanOrEqual(60);
			expect(result.minDisplayLc).toBeGreaterThanOrEqual(45);
		}
		const vellum = getThemePreset("architectural-vellum")!;
		const vellumCheck = validateThemePreset({ ...vellum.tokens });
		expect(vellumCheck.minBodyLc).toBeGreaterThanOrEqual(70);
		expect(vellumCheck.minDisplayLc).toBeGreaterThanOrEqual(60);
	});

	it("validateThemePreset hard-rejects low-contrast overrides and CSS injection", () => {
		const base = { ...getThemePreset("architectural-vellum")!.tokens };
		const lowContrast = validateThemePreset({ ...base, "--token-fg": "#CBD5E1" });
		expect(lowContrast.ok).toBe(false);
		expect(lowContrast.issues.some((issue) => issue.code === "CONTRAST_TOO_LOW" && typeof issue.lc === "number")).toBe(true);

		const injected = validateThemePreset({ ...base, "--token-accent": "#0B43C6; background: url(https://evil.test)" });
		expect(injected.ok).toBe(false);
		expect(injected.issues.some((issue) => issue.code === "INJECTION")).toBe(true);

		const newlineInjected = validateThemePreset({ ...base, "--token-accent": "#0B43C6\ncolor:red" });
		expect(newlineInjected.ok).toBe(false);
		expect(newlineInjected.issues.some((issue) => issue.code === "INJECTION")).toBe(true);

		const emptyMap = validateThemePreset({});
		expect(emptyMap.ok).toBe(false);
		expect(emptyMap.issues[0]?.code).toBe("MISSING_REQUIRED_TOKENS");

		const css = serializeThemeCssOverrides({ "--token-bg": "#F8FAFC", "--token-fg": "#0B1220", "evil": "red", "--token-x": "1;}" });
		expect(css).toBe(":root{--token-bg:#F8FAFC;--token-fg:#0B1220;}");
	});

	it("formatHumanDiff emits fieldChanges and rawOps when section type or version changes", () => {
		const before: Section[] = [section({ id: "hero_ver", type: "hero", version: 1, props: { headline: "Same" } })];
		const after: Section[] = [section({ id: "hero_ver", type: "showcase-hero", version: 2, props: { headline: "Same" } })];
		const cards = formatHumanDiff(before, after);
		expect(cards).toHaveLength(1);
		expect(cards[0]?.fieldChanges.some((c) => c.fieldLabel === "Section Type" && c.afterPreview === "showcase-hero")).toBe(true);
		expect(cards[0]?.fieldChanges.some((c) => c.fieldLabel === "Schema Version" && c.afterPreview === "v2")).toBe(true);
		expect(cards[0]?.rawOps.length).toBeGreaterThanOrEqual(2);
	});

	it("ReviewInboxActionInputSchema validates approve/reject payloads strictly", () => {
		expect(
			ReviewInboxActionInputSchema.safeParse({
				kind: "branch",
				id: "spring-launch",
				action: "approve",
			}).success,
		).toBe(true);
		expect(
			ReviewInboxActionInputSchema.safeParse({
				kind: "invalid",
				id: "x",
				action: "approve",
			}).success,
		).toBe(false);
	});
});
