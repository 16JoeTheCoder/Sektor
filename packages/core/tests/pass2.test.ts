import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
	PASS2_BUDGETS,
	applyPatch,
	assignStickyVariant,
	buildCausalRollbackPlan,
	buildOracleReport,
	clusterEvents,
	computeBanditAllocation,
	computeTokenSavings,
	createRegistryMap,
	defineSection,
	eraseSection,
	estimateTokens,
	formatOracleTokenBudget,
	hashJson,
	invertOps,
	mulberry32,
	normalizeMessage,
	parseThemeCss,
	sampleGamma,
	signBranchPreviewToken,
	simulateShadowPatch,
	synthesizeRepairPacket,
	threeWayMergePage,
	verifyBranchPreviewToken,
	type CausalSnapshot,
	type PageDocument,
	type SentinelEvent,
	type ViewportProbe,
} from "../src/index.js";

const meta = { source: "agent" as const, updatedAt: "2026-01-01T00:00:00.000Z" };
const hero = defineSection({
	type: "hero",
	version: 1,
	summary: "Hero",
	schema: z.object({ headline: z.string().min(1), cta: z.object({ label: z.string(), href: z.string() }) }),
	allowedTokens: ["--token-fg", "--token-bg"],
	defaults: { headline: "Hi", cta: { label: "Go", href: "/" } },
});
const note = defineSection({ type: "note", version: 1, summary: "Note", schema: z.object({ text: z.string() }), allowedTokens: [], defaults: { text: "x" } });
const registry = createRegistryMap([eraseSection(hero), eraseSection(note)]);
const theme = parseThemeCss(`@theme { --token-bg: #ffffff; --token-surface: #f4f4f5; --token-fg: #111111; --token-muted: #52525b; --token-accent: #1d4ed8; --token-accent-fg: #ffffff; --color-sand: #f2e8d5; }`);

function page(sections: PageDocument["sections"], seo: PageDocument["seo"] = {}): PageDocument {
	return { slug: "home", title: "Home page for the tests", seo, sections };
}
const heroSec = (headline: string, href = "/") => ({ id: "hero_0001", type: "hero", version: 1, props: { headline, cta: { label: "Go", href } }, meta });
const noteSec = (id: string, text: string) => ({ id, type: "note", version: 1, props: { text }, meta });

describe("3-way merge", () => {
	it("auto-merges disjoint edits, additions and a one-sided reorder", () => {
		const base = page([heroSec("Base"), noteSec("note_0001", "a"), noteSec("note_0002", "b")]);
		const main = page([heroSec("Main headline"), noteSec("note_0001", "a"), noteSec("note_0002", "b")]);
		const branch = page([noteSec("note_0002", "b"), heroSec("Base", "/pricing"), noteSec("note_0001", "a"), noteSec("note_0003", "new")], { description: "Branch description" });
		const result = threeWayMergePage(base, main, branch);
		expect(result.clean).toBe(true);
		expect(result.merged.sections.map((s) => s.id)).toEqual(["note_0002", "hero_0001", "note_0001", "note_0003"]);
		const mergedHero = result.merged.sections.find((s) => s.id === "hero_0001");
		expect(mergedHero?.props).toEqual({ headline: "Main headline", cta: { label: "Go", href: "/pricing" } });
		expect(result.merged.seo.description).toBe("Branch description");
		expect(result.applied.sectionsAdded).toBe(1);
	});

	it("emits exact MergeConflict[] for the same pointer changed differently and keeps main", () => {
		const base = page([heroSec("Base")]);
		const main = page([heroSec("Main wins")]);
		const branch = page([heroSec("Branch wants")]);
		const result = threeWayMergePage(base, main, branch);
		expect(result.clean).toBe(false);
		expect(result.conflicts).toEqual([
			expect.objectContaining({ sectionId: "hero_0001", pointer: "/props/headline", baseValue: "Base", mainValue: "Main wins", branchValue: "Branch wants" }),
		]);
		expect(result.merged.sections[0]?.props.headline).toBe("Main wins");
	});

	it("flags edit-vs-delete as a conflict", () => {
		const base = page([heroSec("Base"), noteSec("note_0001", "a")]);
		const main = page([heroSec("Base")]);
		const branch = page([heroSec("Base"), noteSec("note_0001", "edited")]);
		const result = threeWayMergePage(base, main, branch);
		expect(result.conflicts).toEqual([expect.objectContaining({ sectionId: "note_0001", pointer: "/", mainValue: null })]);
	});
});

describe("HMAC preview tokens", () => {
	it("verifies, rejects tampering and expiry", async () => {
		const exp = "2030-01-01T00:00:00.000Z";
		const token = await signBranchPreviewToken("spring-sale", exp, "s3cret");
		const epoch = Math.floor(Date.parse(exp) / 1000);
		expect(await verifyBranchPreviewToken("spring-sale", epoch, token, "s3cret", Date.parse("2029-01-01"))).toEqual({ ok: true });
		expect(await verifyBranchPreviewToken("spring-sale", epoch, `${token.slice(0, -2)}xx`, "s3cret", Date.parse("2029-01-01"))).toEqual({ ok: false, reason: "bad_signature" });
		expect(await verifyBranchPreviewToken("other-branch", epoch, token, "s3cret", Date.parse("2029-01-01"))).toEqual({ ok: false, reason: "bad_signature" });
		expect(await verifyBranchPreviewToken("spring-sale", epoch, token, "s3cret", Date.parse("2031-01-01"))).toEqual({ ok: false, reason: "expired" });
	});
});

describe("Shadow dry-run + causal undo", () => {
	const current = page([heroSec("Base")], { title: "Home page for the tests", description: "A description that is long enough to satisfy the SEO policy gate." });
	const ctx = { routes: ["/", "/pricing"], themeTokens: theme, facts: {} };

	it("returns exact reverse ops and score delta without mutating input", () => {
		const frozen = JSON.stringify(current);
		const result = simulateShadowPatch({ currentPage: current, ops: [{ op: "replace", path: "/sections/0/props/cta/href", value: "/nowhere" }], siteContext: ctx, registry });
		expect(JSON.stringify(current)).toBe(frozen);
		expect(result.valid).toBe(false);
		expect(result.policyViolations.map((v) => v.code)).toContain("BROKEN_INTERNAL_LINK");
		expect(result.scoreDelta).toBeLessThan(0);
		expect(result.invertible).toBe(true);
		expect(applyPatch(result.nextPage, result.reverseOps)).toEqual(current);
	});

	it("catches unreadable contrast inline", () => {
		const withStyles = applyPatch(current, [{ op: "add", path: "/sections/0/styles", value: { tokens: { "--token-fg": "var(--color-sand)" } } }]);
		const result = simulateShadowPatch({ currentPage: current, ops: [{ op: "add", path: "/sections/0/styles", value: { tokens: { "--token-fg": "var(--color-sand)" } } }], siteContext: ctx, registry });
		expect(withStyles.sections[0]?.styles).toBeDefined();
		expect(result.valid).toBe(false);
		expect(JSON.stringify(result.policyViolations)).toContain("CONTRAST_TOO_LOW");
	});

	it("plans a causal rollback across a multi-page commit", () => {
		const s0 = page([heroSec("v0")]);
		const s1 = page([heroSec("v1")]);
		const s2 = page([heroSec("v2")]);
		const s3 = page([heroSec("v3")]);
		const other0 = { ...page([noteSec("note_0001", "o0")]), slug: "other" };
		const other1 = { ...page([noteSec("note_0001", "o1")]), slug: "other" };
		const snap = (id: string, seq: number, commitId: string, parent: string | null, ref: string, before: PageDocument, after: PageDocument): CausalSnapshot => ({
			id,
			seq,
			commitId,
			parentSnapshotId: parent,
			targetRef: ref,
			forwardOps: invertOps(after, before).ops,
			reverseOps: invertOps(before, after).ops,
			afterHash: hashJson(after),
			createdAt: `2026-01-0${seq}`,
		});
		const snapshots = [
			snap("a", 1, "c1", null, "pages/home", s0, s1),
			snap("b", 2, "c2", "a", "pages/home", s1, s2),
			snap("c", 3, "c3", "b", "pages/home", s2, s3),
			snap("d", 4, "c3", null, "pages/other", other0, other1),
		];
		const plan = buildCausalRollbackPlan(snapshots, "a");
		if (!plan.ok) throw new Error(plan.message);
		expect(plan.undone).toBe(3);
		const home = plan.steps.find((step) => step.targetRef === "pages/home");
		const other = plan.steps.find((step) => step.targetRef === "pages/other");
		expect(home?.expectedHeadHash).toBe(hashJson(s3));
		expect(applyPatch(s3, home?.reverseOps ?? [], { maxOps: 1000 })).toEqual(s1);
		expect(applyPatch(other1, other?.reverseOps ?? [], { maxOps: 1000 })).toEqual(other0);
		const broken = buildCausalRollbackPlan([...snapshots.slice(0, 2), { ...(snapshots[2] as CausalSnapshot), parentSnapshotId: "zzz" }], "a");
		expect(broken).toMatchObject({ ok: false, code: "CAUSAL_GAP" });
		expect(computeTokenSavings(400, 300, "patch", 6000).estTokensSaved).toBe(Math.ceil((18000 - 700) / 4));
	});
});

describe("Sentinel clustering", () => {
	it("dedupes volatile noise and keeps packets within budget", async () => {
		const events: SentinelEvent[] = Array.from({ length: 5 }, (_, i) => ({
			kind: "hydration_error",
			route: `/pricing?utm=${i}`,
			message: `Hydration failed at https://site.test/_astro/Calc.Ab12Cd34.js:${10 + i}:${i * 3} id ${1000 + i}`,
			sectionId: "calc_home03",
			sectionType: "hero",
			stack: `Error: x\n at render (https://site.test/_astro/Calc.Zz99Yy88.js:1:${i})`,
			at: `2026-01-01T00:00:0${i}.000Z`,
		}));
		const clusters = await clusterEvents(events);
		expect(clusters).toHaveLength(1);
		expect(clusters[0]?.occurrences).toBe(5);
		expect(normalizeMessage("x.Ab12Cd34.js:10:3")).toBe("x.[hash].js:L:C");
		const packet = synthesizeRepairPacket(clusters[0] as (typeof clusters)[number], registry);
		expect(packet.filePath).toBe("src/sections/hero/Component.astro");
		expect(packet.severity).toBe("high");
		expect(packet.stackDigest.length).toBeLessThanOrEqual(200);
		expect(estimateTokens(packet)).toBeLessThanOrEqual(PASS2_BUDGETS.repairPacketTokens);
	});
});

describe("Thompson sampling", () => {
	it("is deterministic, respects the exploration floor and recommends a clear winner", () => {
		const random = mulberry32(42);
		const mean = Array.from({ length: 4000 }, () => sampleGamma(3, random)).reduce((a, b) => a + b, 0) / 4000;
		expect(mean).toBeGreaterThan(2.8);
		expect(mean).toBeLessThan(3.2);
		const variants = [
			{ id: "a", impressions: 400, conversions: 20 },
			{ id: "b", impressions: 400, conversions: 60 },
		];
		const first = computeBanditAllocation(variants, { seed: 7 });
		expect(computeBanditAllocation(variants, { seed: 7 })).toEqual(first);
		expect(first.recommendedWinner).toBe("b");
		expect(first.weights.a).toBeGreaterThanOrEqual(0.05);
		expect((first.weights.b ?? 0) + (first.weights.a ?? 0)).toBeCloseTo(1, 3);
		expect(computeBanditAllocation([{ id: "a", impressions: 50, conversions: 1 }, { id: "b", impressions: 50, conversions: 30 }]).recommendedWinner).toBeNull();
		const sticky = assignStickyVariant("abc123", "exp1", first.weights);
		expect(assignStickyVariant("abc123", "exp1", first.weights)).toBe(sticky);
	});
});

describe("Visual oracle report", () => {
	const clean: ViewportProbe = { viewportWidth: 1280, overflow: 0, brokenImages: 0, clipped: 0, clippedCta: 0, crowded: 0, consoleErrors: 0, aria: { noMain: 0, headingSkips: 0, unlabeled: 0, missingAlt: 0 } };
	it("scores and tags defects within 150 tokens", () => {
		const report = buildOracleReport({
			route: "/broken",
			desktop: { ...clean, brokenImages: 1, aria: { ...clean.aria, unlabeled: 1 } },
			mobile: { ...clean, viewportWidth: 375, overflow: 18, brokenImages: 1, clippedCta: 1, clipped: 1, crowded: 3 },
		});
		expect(report.failures).toEqual(expect.arrayContaining(["overflow-x:18px@375px", "broken-img:1@1280px", "cta-clipped@375px", "aria:unlabeled:1"]));
		expect(report.launchScore).toBeLessThan(85);
		const formatted = formatOracleTokenBudget({ ...report, failures: [...report.failures, ...Array.from({ length: 40 }, (_, i) => `extra-failure-tag:${i}@375px`)] });
		expect(formatted.withinBudget).toBe(true);
		expect(formatted.tokens).toBeLessThanOrEqual(150);
		expect(buildOracleReport({ route: "/", desktop: clean, mobile: { ...clean, viewportWidth: 375 } }).launchScore).toBe(100);
	});
});
