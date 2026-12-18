/**
 * Pass 1 non-vacuous end-to-end suite. Real `node:sqlite` database (Sektor tables +
 * EmDash contract tables in ONE file, as on D1), the real plugin built by
 * `createSektorPlugin()` from the real starter site config, invoked only through its
 * routes/hooks/cron, plus the real `sektor` CLI binary for brain sync.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { estimateTokens, type Rfc6902Op, type SiteBriefL0 } from "@sektor/core";
import type { ResolvedPlugin } from "emdash";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import site from "../../../templates/starter/src/sektor/site";
import seed from "../../../templates/starter/seed/seed.json";
import { toPageDocument } from "../src/content/pages.js";
import { SektorRepository } from "../src/db/repository.js";
import { openNodeSqlite, type NodeSqliteHandle } from "../src/db/node-sqlite.js";
import { handleEdgeRequest, type EdgeDeps } from "../src/edge/negotiate.js";
import { TOOL_DEFINITIONS, type SektorToolName } from "../src/mcp/tools.js";
import { createSektorPlugin } from "../src/plugin.js";
import { assertSiteConfig } from "../src/site-config.js";
import { ContractHost, PublishRejectedError } from "./harness/host.js";

const here = dirname(fileURLToPath(import.meta.url));
const starterRoot = resolve(here, "../../../templates/starter");
const cliBin = resolve(here, "../../cli/dist/cli.js");

type Json = Record<string, unknown>;
interface SeedPage {
	slug: string;
	status: "published" | "draft";
	data: Record<string, unknown>;
}

const meta = { source: "human", updatedAt: "2026-12-01T00:00:00.000Z" };
const FREE_TEXT: string[] = [];
const remember = <T extends string>(text: T): T => {
	FREE_TEXT.push(text);
	return text;
};

let workDir: string;
let sqlite: NodeSqliteHandle;
let host: ContractHost;
let plugin: ResolvedPlugin;
let mcpCalls = 0;

async function tool(name: SektorToolName, input: unknown, options: { role?: number } = {}): Promise<Json> {
	const definition = TOOL_DEFINITIONS.find((candidate) => candidate.name === name);
	if (!definition) throw new Error(`unknown tool ${name}`);
	const route = plugin.routes[definition.route];
	if (!route) throw new Error(`route ${definition.route} not registered`);
	mcpCalls++;
	return (await route.handler(host.routeContext(input, { via: "mcp", ...options }))) as Json;
}

function pagesSeed(): SeedPage[] {
	return (seed as { content: { pages: SeedPage[] } }).content.pages;
}

beforeAll(async () => {
	workDir = mkdtempSync(join(tmpdir(), "sektor-e2e-"));
	sqlite = openNodeSqlite(join(workDir, "site.db"));
	host = new ContractHost(sqlite.database);
	for (const page of pagesSeed()) host.seed("pages", { slug: page.slug, status: page.status, data: page.data });
	host.seed("pages", {
		slug: "about",
		status: "published",
		data: {
			title: "About Sektor",
			sections: [
				{ id: "hero_about01", type: "hero", version: 1, props: { headline: "Why we built Sektor", ctaText: "Read the docs", ctaHref: "/pricing" }, meta },
			],
		},
	});
	host.seed("pages", {
		slug: "launch",
		status: "draft",
		data: {
			title: "Launch week",
			sections: [
				{
					id: "hero_launch01",
					type: "hero",
					version: 2,
					props: { headline: "Sektor 0.1 is live", primaryCta: { label: "See pricing", href: "/pricing" }, image: { src: "/media/launch.png", alt: "" }, align: "left" },
					meta,
				},
				{ id: "cta_launch02", type: "cta-banner", version: 1, props: { heading: "Ship with agents today", cta: { label: "Compare plans", href: "/pricing" }, tone: "night" }, meta },
			],
		},
		seo: { title: "Launch week: Sektor 0.1 ships today" },
	});
	host.addMedia({ id: "med_hero", filename: "launch-hero-dark.jpg", mimeType: "image/jpeg", url: "/media/launch.png", size: 1, createdAt: "2026-12-01T00:00:00.000Z", width: 1600, height: 900, alt: "Launch hero", dominantColor: "#101018" });
	plugin = createSektorPlugin({ site: assertSiteConfig(site), sql: () => sqlite.driver, now: () => new Date(host.now()) });
	host.attach(plugin);
});

afterAll(() => {
	sqlite.close();
	rmSync(workDir, { recursive: true, force: true });
});

describe("Sektor Pass 1 end-to-end invariants", () => {
	it("Test 1 — cold-start compression: L0 brief < 600 tokens with routes, tokens, catalog, facts", async () => {
		const result = await tool("site_brief", {});
		expect(result.ok).toBe(true);
		const brief = result.brief as SiteBriefL0;
		const tokens = estimateTokens(brief);
		expect(tokens).toBeLessThan(600);
		expect(result.tokens).toBe(tokens);
		expect(brief.routes.map(([path]) => path)).toEqual(expect.arrayContaining(["/", "/pricing", "/about", "/launch"]));
		expect(brief.tokens).toEqual(expect.arrayContaining(["bg", "fg", "accent", "accent-fg"]));
		expect(brief.sections.map(([type]) => type).sort()).toEqual(["cta-banner", "features", "hero", "interactive-calculator", "pricing"]);
		expect(brief.facts).toEqual(expect.arrayContaining(["pro_price_monthly", "starter_price_monthly", "brand_name"]));
		expect(brief.blueprints).toEqual(["case-study", "landing-page"]);
		expect(brief.alerts.legacy).toBeGreaterThanOrEqual(2);
		const cached = await tool("site_brief", {});
		expect(cached.cached).toBe(true);
		expect(cached.hash).toBe(result.hash);
		console.info(`[gate] L0 brief estimated tokens: ${tokens}`);
	});

	it("Test 2 — progressive disclosure L1 -> L2 -> L3", async () => {
		const l1 = await tool("cms_read", { target: "page", slug: "pricing", depth: "L1" });
		expect(l1.ok).toBe(true);
		expect(typeof l1._rev).toBe("string");
		const outline = l1.sections as Array<Json>;
		expect(outline.map((entry) => entry.id)).toEqual(["hero_price01", "pricing_price02", "cta_price03"]);
		expect(outline.every((entry) => !("props" in entry))).toBe(true);
		// L1 carries no props or schemas: plan names and schema keywords must be absent.
		expect(JSON.stringify(l1)).not.toContain("Unlimited sites");
		expect(JSON.stringify(l1)).not.toContain("Talk to us");
		expect(JSON.stringify(l1)).not.toContain("$schema");

		const l2 = await tool("cms_read", { target: "section", slug: "pricing", sectionId: "pricing_price02", depth: "L2" });
		const section = l2.section as { type: string; props: { plans: Array<{ price: number }> } };
		expect(section.type).toBe("pricing");
		expect(section.props.plans[1]?.price).toBe(49);
		const schema = l2.schema as { properties: Record<string, unknown> };
		expect(Object.keys(schema.properties).sort()).toEqual(["heading", "intro", "note", "plans"]);
		expect(JSON.stringify(l2.schema)).not.toContain("primaryCta");
		expect(l2.pointer).toBe("/sections/1");

		const decision = await tool("cms_memory", {
			action: "write_decision",
			scopeSlug: "pricing",
			payload: { ruleKey: "pricing.annual-toggle", content: remember("Annual billing toggle stays hidden until finance approves discounts"), sectionType: "pricing" },
		});
		expect(decision.ok).toBe(true);
		const playbook = await tool("cms_memory", {
			action: "write_playbook",
			payload: { slug: "seasonal-promo", title: remember("Seasonal promotion rollout"), steps: [remember("Duplicate the pricing page as a promo draft"), remember("Bind promo prices to facts before publishing")] },
		});
		expect(playbook.ok).toBe(true);

		const l3 = await tool("cms_read", { target: "section", slug: "pricing", sectionId: "pricing_price02", depth: "L3", intent: remember("hide annual billing discounts") });
		const memory = l3.memory as Array<{ kind: string; text: string; scope: string }>;
		expect(memory.length).toBeGreaterThan(0);
		expect(memory[0]?.kind).toBe("decision");
		expect(memory[0]?.text).toContain("Annual billing toggle");
		expect(l3.facts).toEqual({ pro_price_monthly: 49, starter_price_monthly: 19, uptime_sla: "99.9%" });
		const otherScope = await tool("cms_read", { target: "section", slug: "home", sectionId: "features_home02", depth: "L3", intent: "annual billing discounts" });
		expect((otherScope.memory as Array<{ text: string }>).some((hit) => hit.text.includes("Annual billing toggle"))).toBe(false);
	});

	it("Test 3 — RFC 6902 delta + _rev guard + APCA/whitelist rejection", async () => {
		const before = await tool("cms_read", { target: "page", slug: "home", depth: "L1" });
		const rev = before._rev as string;
		const ok = await tool("cms_patch", {
			mode: "patch",
			slug: "home",
			expectedRev: rev,
			ops: [{ op: "replace", path: "/sections/1/props/items/0/title", value: "Typed, versioned sections" }],
			reason: remember("Sharpen first feature title for clarity"),
		});
		expect(ok.ok).toBe(true);
		expect(ok.newRev).not.toBe(rev);
		expect((ok.diff as { ops: number }).ops).toBeGreaterThanOrEqual(1);
		const stored = host.storedDraft("pages", "home") as { sections: Array<{ props: { items?: Array<{ title: string }> }; meta: { source: string } }> };
		expect(stored.sections[1]?.props.items?.[0]?.title).toBe("Typed, versioned sections");
		expect(stored.sections[1]?.meta.source).toBe("agent");

		const stale = await tool("cms_patch", {
			mode: "patch",
			slug: "home",
			expectedRev: rev,
			ops: [{ op: "replace", path: "/sections/1/props/heading", value: "Stale write" }],
			reason: remember("This write must be rejected"),
		});
		expect(stale).toMatchObject({ ok: false, code: "CONFLICT", currentRev: ok.newRev });

		const lowContrast = await tool("cms_patch", {
			mode: "restyle",
			slug: "home",
			expectedRev: ok.newRev,
			sectionId: "hero_home01",
			tokens: { "--token-fg": "var(--color-sand)" },
			reason: remember("Try a softer headline color"),
		});
		expect(lowContrast).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
		expect(JSON.stringify(lowContrast.errors)).toContain("CONTRAST_TOO_LOW");

		const injected = await tool("cms_patch", {
			mode: "restyle",
			slug: "home",
			expectedRev: ok.newRev,
			sectionId: "hero_home01",
			tokens: { "--token-accent": "#ff0000", "--token-radius": "4px", "background-image": "url(https://evil.test/x.png)" },
			reason: remember("Inject arbitrary styles"),
		});
		expect(injected).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
		const codes = JSON.stringify(injected.errors);
		expect(codes).toContain("RAW_COLOR");
		expect(codes).toContain("TOKEN_NOT_ALLOWED");
		expect(codes).toContain("TOKEN_PREFIX");
		const after = await tool("cms_read", { target: "page", slug: "home", depth: "L1" });
		expect(after._rev).toBe(ok.newRev);

		const restyled = await tool("cms_patch", {
			mode: "restyle",
			slug: "home",
			expectedRev: ok.newRev,
			sectionId: "hero_home01",
			tokens: { "--token-accent": "var(--color-night)" },
			reason: remember("Use night accent on the hero CTA"),
		});
		expect(restyled.ok).toBe(true);
	});

	it("Test 4 — pre-publish policy gate rejects, then allows after one patch", async () => {
		const read = await tool("cms_read", { target: "page", slug: "launch", depth: "L1" });
		const entry = host.db.prepare(`SELECT id FROM _host_content WHERE slug = 'launch'`).get() as { id: string };
		await expect(host.content.publish("pages", entry.id, { _rev: read._rev as string })).rejects.toBeInstanceOf(PublishRejectedError);

		const hook = plugin.hooks["content:beforePublish"];
		if (!hook) throw new Error("content:beforePublish not registered");
		const item = await host.content.get("pages", entry.id);
		if (!item) throw new Error("launch missing");
		const decision = await hook.handler({ content: { ...item }, collection: "pages", origin: { source: "api" } }, host.context());
		expect(decision).toBeDefined();
		if (!decision) throw new Error("expected a cancellation");
		expect(decision.cancel).toBe(true);
		expect(decision.reason.length).toBeGreaterThanOrEqual(1);
		expect(decision.reason.length).toBeLessThanOrEqual(500);
		expect(decision.reason).toContain("SEO_DESCRIPTION_MISSING");
		expect(decision.reason).toContain("IMAGE_ALT_MISSING");
		expect(decision.reason).not.toMatch(/<[a-z]/i);

		const fix = await tool("cms_patch", {
			mode: "patch",
			slug: "launch",
			expectedRev: read._rev,
			ops: [
				{ op: "add", path: "/seo/description", value: remember("Sektor 0.1 ships typed sections, canonical facts and a five-tool MCP gateway on Workers Free.") },
				{ op: "replace", path: "/sections/0/props/image/alt", value: remember("Sektor composer showing typed sections beside a live preview") },
			],
			reason: remember("Fix launch SEO description and hero alt text"),
		});
		expect(fix.ok).toBe(true);
		expect(fix.publishBlockers).toEqual([]);

		const fixedItem = await host.content.get("pages", entry.id);
		if (!fixedItem) throw new Error("launch missing");
		const allowed = await hook.handler({ content: { ...fixedItem, data: host.storedDraft("pages", "launch") }, collection: "pages", origin: { source: "api" } }, host.context());
		expect(allowed).toBeUndefined();

		const denied = await tool("cms_verify", { slug: "launch", action: "publish" }, { role: 30 });
		expect(denied).toMatchObject({ ok: false, code: "FORBIDDEN" });
		const published = await tool("cms_verify", { slug: "launch", action: "publish", expectedRev: fix.newRev });
		expect(published).toMatchObject({ ok: true, published: true });
		expect(host.publishedEntries("pages").map((page) => page.slug)).toContain("launch");
	});

	it("Test 5 — reactive canonical fact cascade", async () => {
		const update = await tool("cms_memory", { action: "update_fact", payload: { key: "pro_price_monthly", value: 59 } });
		expect(update.ok).toBe(true);
		expect(update.previous).toBe(49);
		const affected = update.affectedPages as Array<{ slug: string; sectionIds: string[] }>;
		expect(affected).toEqual([expect.objectContaining({ slug: "pricing", sectionIds: ["pricing_price02"] })]);
		const bundles = update.cascadePatches as Array<{ slug: string; expectedRev: string; ops: Rfc6902Op[] }>;
		expect(bundles).toHaveLength(1);
		const bundle = bundles[0];
		if (!bundle) throw new Error("no cascade bundle");
		expect(bundle.ops).toEqual([
			{ op: "test", path: "/sections/1/props/plans/1/price", value: 49 },
			{ op: "replace", path: "/sections/1/props/plans/1/price", value: 59 },
		]);

		const invalid = await tool("cms_memory", { action: "update_fact", payload: { key: "support_email", value: "not-an-email" } });
		expect(invalid).toMatchObject({ ok: false, code: "FACT_INVALID" });

		const applied = await tool("cms_patch", { mode: "patch", slug: bundle.slug, expectedRev: bundle.expectedRev, ops: bundle.ops, reason: remember("Apply pro price cascade") });
		expect(applied.ok).toBe(true);
		const replay = await tool("cms_patch", { mode: "patch", slug: bundle.slug, expectedRev: applied.newRev, ops: bundle.ops, reason: remember("Replaying a cascade must fail its test guard") });
		expect(replay).toMatchObject({ ok: false, code: "PATCH_FAILED", patchCode: "PATCH_TEST_FAILED" });

		const read = await tool("cms_read", { target: "section", slug: "pricing", sectionId: "pricing_price02", depth: "L3" });
		const section = read.section as { props: { plans: Array<{ price: number }> } };
		expect(section.props.plans[1]?.price).toBe(59);
		expect((read.resolvedProps as { plans: Array<{ price: number }> }).plans[1]?.price).toBe(59);
		expect((read.facts as Json).pro_price_monthly).toBe(59);
	});

	it("Test 6 — lazy schema upcasting + cron sweeper persists v2", async () => {
		const before = host.storedDraft("pages", "about") as { sections: Array<{ version: number; props: Json }> };
		expect(before.sections[0]?.version).toBe(1);
		expect(before.sections[0]?.props.ctaText).toBe("Read the docs");

		const read = await tool("cms_read", { target: "section", slug: "about", sectionId: "hero_about01", depth: "L2" });
		expect(read.ok).toBe(true);
		const section = read.section as { version: number; props: Json };
		expect(read.upcastFrom).toBe(1);
		expect(section.version).toBe(2);
		expect(section.props.primaryCta).toEqual({ label: "Read the docs", href: "/pricing" });
		expect(section.props).not.toHaveProperty("ctaText");
		expect((host.storedDraft("pages", "about") as { sections: Array<{ version: number }> }).sections[0]?.version).toBe(1);

		const cron = plugin.hooks.cron;
		if (!cron) throw new Error("cron hook not registered");
		await cron.handler({ name: "sektor-maintenance", scheduledAt: host.now() }, host.context());
		const after = host.storedDraft("pages", "about") as { sections: Array<{ version: number; props: Json; meta: { source: string } }> };
		expect(after.sections[0]?.version).toBe(2);
		expect(after.sections[0]?.props.primaryCta).toEqual({ label: "Read the docs", href: "/pricing" });
		expect(after.sections[0]?.props).not.toHaveProperty("ctaText");
		expect(after.sections[0]?.meta.source).toBe("plugin");
		const media = await tool("cms_read", { target: "media", mediaFilter: { aspectRatio: "16:9", tone: "dark", tags: ["launch"] } });
		expect(media.media).toEqual([expect.objectContaining({ id: "med_hero", ar: "16:9", tone: "dark" })]);
	});

	it("Test 7 — dual-surface edge negotiation (Markdown, JSON, llms.txt)", async () => {
		const repo = new SektorRepository(sqlite.driver);
		const config = assertSiteConfig(site);
		const deps: EdgeDeps = {
			site: config,
			listPublishedPages: async () => host.publishedEntries("pages").map((item) => ({ collection: "pages", document: toPageDocument(item, item.data, "sections") })),
			loadFacts: async () => ({ ...config.seedFacts, ...(await repo.getFacts()) }),
		};
		const markdown = await handleEdgeRequest(new Request("https://site.test/pricing", { headers: { accept: "text/markdown" } }), deps);
		if (!markdown) throw new Error("markdown not negotiated");
		expect(markdown.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
		expect(markdown.headers.get("vary")).toBe("Accept");
		const body = await markdown.text();
		expect(body).toMatch(/^# Pricing — Sektor/);
		expect(body).toContain("**Pro** — $59/month");
		expect(body).toContain("**Starter** — $19/month");
		expect(body).toContain("99.9% uptime SLA");
		expect(body).toContain("[Talk to us](/)");
		expect(body).not.toContain("{{facts.");
		expect(body).not.toMatch(/<\/?[a-z][^>]*>/i);

		const json = await handleEdgeRequest(new Request("https://site.test/", { headers: { accept: "application/json" } }), deps);
		if (!json) throw new Error("json not negotiated");
		const payload = (await json.json()) as { sections: Array<{ type: string }>; facts: Json };
		expect(payload.sections.map((entry) => entry.type)).toEqual(["hero", "features", "interactive-calculator", "cta-banner"]);
		expect(payload.facts.pro_price_monthly).toBe(59);

		const browser = await handleEdgeRequest(new Request("https://site.test/pricing", { headers: { accept: "text/html,application/xhtml+xml,*/*;q=0.8" } }), deps);
		expect(browser).toBeNull();

		const llms = await handleEdgeRequest(new Request("https://site.test/llms.txt"), deps);
		if (!llms) throw new Error("llms.txt not served");
		const index = await llms.text();
		expect(index.startsWith("# Sektor\n\n> ")).toBe(true);
		for (const path of ["https://site.test/", "https://site.test/pricing", "https://site.test/about", "https://site.test/launch"]) {
			expect(index).toMatch(new RegExp(`^- \\[[^\\]]+\\]\\(${path.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\\)`, "m"));
		}
		const full = await handleEdgeRequest(new Request("https://site.test/llms-full.txt"), deps);
		expect(await full?.text()).toContain("## Sektor 0.1 is live");
	});

	it("Test 8 — offline brain round-trip + key-only audit log", async () => {
		expect(existsSync(cliBin)).toBe(true);
		const run = (args: string[]) => {
			const result = spawnSync(process.execPath, [cliBin, "brain", "sync", "--root", starterRoot, "--json", ...args], { encoding: "utf8" });
			const report = JSON.parse(result.stdout) as { ok: boolean; filesWritten: string[]; changes: { toDb: number; toFile: number }; conflicts: unknown[]; errors: string[] };
			return { status: result.status, report };
		};
		const dirA = join(workDir, "brain-a");
		const dirB = join(workDir, "brain-b");
		const dbPath = join(workDir, "site.db");

		const first = run(["--direction", "pull", "--db", dbPath, "--dir", dirA]);
		expect(first.status).toBe(0);
		expect(first.report.ok).toBe(true);
		expect(first.report.filesWritten.sort()).toEqual(["blueprints.json", "decisions.json", "facts.snapshot.json", "playbooks.json", "sync-state.json"]);
		const files = ["decisions.json", "playbooks.json", "blueprints.json", "facts.snapshot.json"];
		const snapshotA = Object.fromEntries(files.map((file) => [file, readFileSync(join(dirA, file), "utf8")]));
		expect(JSON.parse(snapshotA["facts.snapshot.json"] ?? "{}").pro_price_monthly).toBe(59);
		expect(snapshotA["decisions.json"]).toContain("pricing.annual-toggle");
		expect(snapshotA["playbooks.json"]).toContain("seasonal-promo");

		const second = run(["--direction", "pull", "--db", dbPath, "--dir", dirA]);
		expect(second.status).toBe(0);
		expect(second.report.filesWritten).toEqual([]);
		for (const file of files) expect(readFileSync(join(dirA, file), "utf8")).toBe(snapshotA[file]);

		const freshDb = join(workDir, "fresh.db");
		const push = run(["--direction", "push", "--db", freshDb, "--dir", dirA]);
		expect(push.status).toBe(0);
		expect(push.report.changes.toDb).toBeGreaterThan(0);
		const pullBack = run(["--direction", "pull", "--db", freshDb, "--dir", dirB]);
		expect(pullBack.status).toBe(0);
		for (const file of files) expect(readFileSync(join(dirB, file), "utf8")).toBe(snapshotA[file]);

		// Conflict safety: change the same decision on both sides; sync must refuse without --force.
		const repo = new SektorRepository(sqlite.driver);
		await repo.upsertDecision({ scopeSlug: "pricing", ruleKey: "pricing.annual-toggle", content: "Database-side edit", source: "human", updatedAt: "2027-01-01T00:00:00.000Z" });
		const decisions = JSON.parse(snapshotA["decisions.json"] ?? "[]") as Array<{ ruleKey: string; content: string; updatedAt: string }>;
		for (const decision of decisions) if (decision.ruleKey === "pricing.annual-toggle") Object.assign(decision, { content: "File-side edit", updatedAt: "2027-01-02T00:00:00.000Z" });
		const { writeFileSync } = await import("node:fs");
		writeFileSync(join(dirA, "decisions.json"), `${JSON.stringify(decisions, null, 2)}\n`);
		const conflict = run(["--direction", "both", "--db", dbPath, "--dir", dirA]);
		expect(conflict.status).toBe(1);
		expect(conflict.report.conflicts).toEqual([expect.objectContaining({ kind: "decision", key: "pricing::pricing.annual-toggle" })]);
		expect((await repo.listDecisions("pricing")).find((row) => row.ruleKey === "pricing.annual-toggle")?.content).toBe("Database-side edit");

		// Audit: one row per MCP call, origin + tool + arg keys, and zero free-text values.
		const rows = sqlite.database.prepare(`SELECT * FROM sektor_audit_log`).all() as Array<{ origin: string; tool_name: string; arg_keys_json: string; principal_id: string }>;
		expect(rows).toHaveLength(mcpCalls);
		for (const row of rows) {
			expect(row.origin).toBe("mcp");
			expect(TOOL_DEFINITIONS.map((definition) => definition.name)).toContain(row.tool_name);
			expect(Array.isArray(JSON.parse(row.arg_keys_json))).toBe(true);
			expect(row.principal_id).toBe("agent-1");
		}
		const patchRow = rows.find((row) => row.tool_name === "cms_patch");
		expect(JSON.parse(patchRow?.arg_keys_json ?? "[]")).toEqual(expect.arrayContaining(["mode", "slug", "expectedRev", "reason", "ops"]));
		const dump = JSON.stringify(rows);
		expect(FREE_TEXT.length).toBeGreaterThan(10);
		for (const text of FREE_TEXT) expect(dump).not.toContain(text);
		console.info(`[gate] audited MCP calls: ${rows.length}`);
	});
});
