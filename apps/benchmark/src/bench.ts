/**
 * `pnpm --filter @sektor/benchmark run bench`
 * Baseline A (naive 26-tool CRUD MCP) vs. Subject B (the REAL @sektor/plugin 5-tool
 * gateway, invoked through its private routes) on the same 5-step website iteration over
 * the starter's real seeded pages. Every JSON-RPC payload and the per-turn `tools/list`
 * definitions are tokenized with js-tiktoken `o200k_base`. Writes results/latest.json +
 * results/REPORT.md. Exit 1 if either side fails to complete the scenario.
 */
import { execSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { evaluatePolicy, mulberry32, type PolicyViolation } from "@sektor/core";

// Deterministic ids (createId = time + random chars) so payloads, and therefore token counts, are reproducible.
const CLOCK_START = Date.parse("2026-12-18T00:00:00.000Z");
let clock = CLOCK_START;
Date.now = () => ++clock;
/** Reset right before each scenario so module loading (which may read the clock) cannot shift ids. */
const resetClock = () => {
	clock = CLOCK_START;
};
const prng = mulberry32(0x5e470e);
Object.defineProperty(globalThis.crypto, "getRandomValues", {
	configurable: true,
	value: <T extends ArrayBufferView | null>(array: T): T => {
		if (array) {
			const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
			for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(prng() * 256);
		}
		return array;
	},
});

const { SEKTOR_VERSION, TOOL_DEFINITIONS } = await import("@sektor/plugin");
const { createSektorPlugin } = await import("@sektor/plugin/plugin");
const { openNodeSqlite } = await import("@sektor/plugin/sql/node");
const { ContractHost } = await import("@sektor/plugin/testing");
const { toJSONSchema } = await import("zod");
const { loadStarterSite, scenarioPages } = await import("./site.js");
const { NAIVE_TOOLS, NaiveCrudServer } = await import("./naive.js");
const { TOKENIZER, WireSession } = await import("./wire.js");

type Json = Record<string, unknown>;
const here = dirname(fileURLToPath(import.meta.url));
const resultsDir = resolve(here, "../results");
const site = await loadStarterSite();
const work = mkdtempSync(join(tmpdir(), "sektor-bench-"));

function newHost(file: string) {
	const handle = openNodeSqlite(join(work, file));
	const host = new ContractHost(handle.database);
	for (const page of scenarioPages()) host.seed("pages", page);
	return { handle, host };
}

const STEPS = [
	"Cold-start orient + add a cta-banner section",
	"Targeted nested edit: hero headline + CTA href",
	"Restyle + adversarial low-contrast guard",
	"Canonical fact cascade (pro price) + pre-publish SEO hygiene",
	"Pre-publish verification + publish",
] as const;

const NEW_SECTION = {
	id: "cta_bench01",
	type: "cta-banner",
	version: 1,
	props: { heading: "Ready to let agents ship safely?", body: "Start on Workers Free and upgrade when your edit volume grows.", cta: { label: "See pricing", href: "/pricing" }, tone: "accent" },
	meta: { source: "agent", updatedAt: "2026-12-18T00:00:00.000Z" },
};
const HEADLINE = "Agent edits that ship safely, every time.";
const CTA_HREF = "/pricing#pricing_price02";
const LOW_CONTRAST = { "--token-fg": "var(--color-sand)" };
const VALID_OVERRIDE = { "--token-accent": "var(--color-night)" };
const LAUNCH_DESCRIPTION = "Sektor 0.2 adds D1 branches, edge bandits, Sentinel repair packets and time-travel rollback, all on Workers Free.";

function expect(condition: boolean, message: string): void {
	if (!condition) throw new Error(`scenario check failed: ${message}`);
}

// ------------------------------------------------------------------ Baseline A --
async function runNaive() {
	const { handle, host } = newHost("naive.db");
	const server = new NaiveCrudServer(host, site);
	const session = new WireSession(NAIVE_TOOLS);
	const call = (name: string, args: Json = {}) => session.call(name, args, () => server.call(name, args));
	const marks: number[] = [];
	try {
		// Step 1: orient (settings, routes, every schema, tokens, the full page), then rewrite it.
		marks.push(session.mark());
		await call("site_settings_get");
		const list = (await call("pages_list")).pages as Array<{ id: string; slug: string }>;
		await call("schemas_list");
		await call("tokens_get");
		const homeId = list.find((page) => page.slug === "home")?.id ?? "";
		const home = (await call("pages_get", { id: homeId })) as { title: string; sections: Json[] };
		const sections = structuredClone(home.sections);
		sections.splice(2, 0, NEW_SECTION);
		await call("pages_update", { id: homeId, page: { title: home.title, sections } });

		// Read-modify-write: without rev guards the agent re-reads the full page before every rewrite.
		const rewriteHome = async (mutate: (sections: Json[]) => void) => {
			const current = (await call("pages_get", { id: homeId })) as { title: string; sections: Json[] };
			const next = structuredClone(current.sections);
			mutate(next);
			await call("pages_update", { id: homeId, page: { title: current.title, sections: next } });
		};
		type Hero = { props: { headline: string; primaryCta: { href: string } }; styles?: Json };

		// Step 2: no delta API: read + rewrite the whole page for two nested props.
		marks.push(session.mark());
		await rewriteHome((next) => {
			const hero = next[0] as Hero;
			hero.props.headline = HEADLINE;
			hero.props.primaryCta.href = CTA_HREF;
		});

		// Step 3: the unreadable override is accepted silently; the valid override is another read + rewrite.
		marks.push(session.mark());
		await rewriteHome((next) => {
			(next[0] as Hero).styles = { tokens: { ...LOW_CONTRAST } };
		});
		await rewriteHome((next) => {
			(next[0] as Hero).styles = { tokens: { ...LOW_CONTRAST, ...VALID_OVERRIDE } };
		});

		// Step 4: set the fact, then cascade by hand (read + rewrite pricing); read the launch draft before publishing.
		marks.push(session.mark());
		await call("facts_update", { key: "pro_price_monthly", value: 59 });
		const pricingId = list.find((page) => page.slug === "pricing")?.id ?? "";
		const pricing = (await call("pages_get", { id: pricingId })) as { title: string; sections: Array<{ props: { plans?: Array<{ price: number }> } }> };
		const plan = pricing.sections[1]?.props.plans?.[1];
		if (plan) plan.price = 59;
		await call("pages_update", { id: pricingId, page: { title: pricing.title, sections: pricing.sections } });
		const launchId = list.find((page) => page.slug === "launch")?.id ?? "";
		await call("pages_get", { id: launchId });

		// Step 5: publish (no validation tool exists to call).
		marks.push(session.mark());
		await call("pages_publish", { id: launchId });
		await call("pages_publish", { id: homeId });
		marks.push(session.mark());

		const draftHome = host.storedDraft("pages", "home") as { sections: Array<{ id: string; props: Json }> };
		expect(draftHome.sections[2]?.id === "cta_bench01" && draftHome.sections[0]?.props.headline === HEADLINE, "naive: home edits persisted");
		expect(((host.storedDraft("pages", "pricing") as { sections: Array<{ props: { plans: Array<{ price: number }> } }> }).sections[1]?.props.plans[1]?.price ?? 0) === 59, "naive: price cascaded by hand");
		return { session, marks, shipped: shippedDefects(host), caught: 0 };
	} finally {
		handle.close();
	}
}

// ------------------------------------------------------------------- Subject B --
async function runSektor() {
	const { handle, host } = newHost("sektor.db");
	const plugin = createSektorPlugin({ site, sql: () => handle.driver, now: () => new Date(host.now()), env: {} });
	host.attach(plugin);
	// Exactly what EmDash's MCP server advertises: the SDK converts zod with { target: "draft-7", io: "input" }.
	const wireTools = TOOL_DEFINITIONS.map((tool) => ({ name: `sektor__${tool.name}`, description: tool.description, inputSchema: toJSONSchema(tool.input, { target: "draft-7", io: "input", unrepresentable: "any" }), annotations: { destructiveHint: tool.destructive } }));
	const session = new WireSession(wireTools);
	const call = (name: (typeof TOOL_DEFINITIONS)[number]["name"], args: Json) =>
		session.call(`sektor__${name}`, args, async () => {
			const definition = TOOL_DEFINITIONS.find((tool) => tool.name === name);
			const route = definition ? plugin.routes[definition.route] : undefined;
			if (!route) throw new Error(`route for ${name} missing`);
			return (await route.handler(host.routeContext(args, { via: "mcp" }))) as Json;
		});
	const marks: number[] = [];
	let caught = 0;
	try {
		// Step 1: L0 brief, the page outline with the one schema needed attached, one delta write.
		marks.push(session.mark());
		const brief = await call("site_brief", {});
		expect(brief.ok === true, "sektor: site_brief");
		const outline = await call("cms_read", { target: "page", slug: "home", depth: "L1", schemas: ["cta-banner"] });
		expect(typeof (outline.schemas as Json | undefined)?.["cta-banner"] === "object", "sektor: L1 carries the cta-banner schema");
		const added = await call("cms_patch", { mode: "patch", slug: "home", expectedRev: outline._rev, ops: [{ op: "add", path: "/sections/2", value: NEW_SECTION }], reason: "Add a mid-page CTA banner" });
		expect(added.ok === true, `sektor: add section ${JSON.stringify(added).slice(0, 200)}`);

		// Step 2: two pointer-level replaces against the rev returned by the last write.
		marks.push(session.mark());
		const edited = await call("cms_patch", {
			mode: "patch",
			slug: "home",
			expectedRev: added.newRev,
			ops: [
				{ op: "replace", path: "/sections/0/props/headline", value: HEADLINE },
				{ op: "replace", path: "/sections/0/props/primaryCta/href", value: CTA_HREF },
			],
			reason: "Sharpen hero headline and deep-link the CTA",
		});
		expect(edited.ok === true, "sektor: nested edit");

		// Step 3: the shadow dry-run rejects the unreadable override; the valid override commits.
		marks.push(session.mark());
		const dry = await call("cms_patch", { mode: "restyle", slug: "home", expectedRev: edited.newRev, sectionId: "hero_home01", tokens: LOW_CONTRAST, dryRun: true, reason: "Try a softer headline color" });
		expect(dry.valid === false && JSON.stringify(dry.violations).includes("CONTRAST_TOO_LOW"), "sektor: contrast caught by shadow dry-run");
		caught++;
		const restyled = await call("cms_patch", { mode: "restyle", slug: "home", expectedRev: edited.newRev, sectionId: "hero_home01", tokens: VALID_OVERRIDE, reason: "Night accent on the hero CTA" });
		expect(restyled.ok === true, "sektor: valid restyle");

		// Step 4: one fact update cascades through sektor_facts_refs; audit finds the missing SEO description.
		marks.push(session.mark());
		const fact = await call("cms_memory", { action: "update_fact", payload: { key: "pro_price_monthly", value: 59, applyCascade: true } });
		expect(fact.ok === true && Array.isArray(fact.applied) && (fact.applied as Json[]).every((entry) => entry.ok === true), "sektor: fact cascade applied");
		const audit = await call("cms_verify", { slug: "launch", action: "audit" });
		const missing = (audit.errors as PolicyViolation[]).some((error) => error.code === "SEO_DESCRIPTION_MISSING");
		expect(missing, "sektor: audit reports the missing SEO description");
		caught++;
		const seo = await call("cms_patch", { mode: "patch", slug: "launch", expectedRev: audit._rev, ops: [{ op: "add", path: "/seo/description", value: LAUNCH_DESCRIPTION }], reason: "Add the launch SEO description" });
		expect(seo.ok === true, "sektor: SEO fix");

		// Step 5: publish (the policy gate runs again inside publish).
		marks.push(session.mark());
		const launch = await call("cms_verify", { slug: "launch", action: "publish", expectedRev: seo.newRev });
		const home = await call("cms_verify", { slug: "home", action: "publish", expectedRev: restyled.newRev });
		expect(launch.ok === true && home.ok === true, `sektor: publish ${JSON.stringify({ launch, home }).slice(0, 300)}`);
		marks.push(session.mark());
		return { session, marks, shipped: shippedDefects(host), caught };
	} finally {
		handle.close();
	}
}

/** Run the real policy gate over what actually went live: design + SEO errors = shipped defects. */
function shippedDefects(host: InstanceType<typeof ContractHost>): Array<{ slug: string; code: string }> {
	const published = host.publishedEntries("pages");
	const paths = ["/", "/llms.txt", "/llms-full.txt", ...published.map((item) => (item.slug === "home" ? "/" : `/${item.slug ?? item.id}`))];
	const defects: Array<{ slug: string; code: string }> = [];
	for (const item of published) {
		const data = item.data as { title?: string; sections?: unknown; excerpt?: string };
		const seo = { ...(item.seo?.title ? { title: item.seo.title } : {}), ...(item.seo?.description ? { description: item.seo.description } : data.excerpt ? { description: data.excerpt } : {}) };
		const result = evaluatePolicy({
			page: { slug: item.slug ?? item.id, title: String(data.title ?? ""), seo, sections: (data.sections ?? []) as never },
			routes: { paths },
			themeTokens: site.themeTokens,
			registry: site.registry.definitions,
			facts: { ...(site.seedFacts ?? {}), pro_price_monthly: 59 },
			pagePath: item.slug === "home" ? "/" : `/${item.slug ?? item.id}`,
		});
		for (const error of result.errors) if (error.check === "design" || error.check === "seo") defects.push({ slug: item.slug ?? item.id, code: error.code });
	}
	return defects;
}

function summarize(run: Awaited<ReturnType<typeof runNaive>>) {
	const total = run.session.slice(0);
	const coldStart = run.session.slice(run.marks[0] ?? 0, run.marks[1]);
	return {
		toolCount: run.session.tools.length,
		toolSchemaTokensPerTurn: run.session.schemaTokensPerTurn,
		coldStartInputTokens: coldStart.inputTokens,
		totalRoundTrips: total.roundTrips,
		totalInputTokens: total.inputTokens,
		totalOutputTokens: total.outputTokens,
		totalSessionTokens: total.inputTokens + total.outputTokens,
		defectsCaughtBeforePublish: run.caught,
		/** Distinct injected defects that reached production (one override can fail several APCA pairs). */
		injectedDefectsShipped: new Set(run.shipped.map((defect) => `${defect.slug}:${defect.code}`)).size,
		defectsShipped: run.shipped,
	};
}

const pct = (baseline: number, subject: number) => Math.round((1 - subject / baseline) * 1000) / 10;

try {
	resetClock();
	const naive = await runNaive();
	resetClock();
	const sektor = await runSektor();
	const baseline = summarize(naive);
	const subject = summarize(sektor);
	let commit = "uncommitted";
	try {
		commit = execSync("git rev-parse --short HEAD", { cwd: here, stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || commit;
	} catch {
		// repository without commits
	}
	const steps = STEPS.map((title, index) => {
		const side = (run: typeof naive) => {
			const slice = run.session.slice(run.marks[index] ?? 0, run.marks[index + 1]);
			return { roundTrips: slice.roundTrips, inputTokens: slice.inputTokens, outputTokens: slice.outputTokens, calls: slice.calls.map((call) => ({ tool: call.tool, requestTokens: call.requestTokens, responseTokens: call.responseTokens, ok: call.ok })) };
		};
		return { step: index + 1, title, baseline: side(naive), sektor: side(sektor) };
	});
	const result = {
		tokenizer: TOKENIZER,
		generatedAt: new Date().toISOString(),
		commit,
		versions: { sektor: SEKTOR_VERSION, node: process.versions.node },
		accounting: "per round trip: input = tools/list definitions (re-injected every turn) + JSON-RPC response; output = JSON-RPC request. No transcript accumulation (conservative: accumulation would penalise the larger baseline payloads further).",
		toolSchemaTokensPerTurn: { baseline: baseline.toolSchemaTokensPerTurn, sektor: subject.toolSchemaTokensPerTurn },
		baseline,
		sektor: subject,
		coldStartReductionPct: pct(baseline.coldStartInputTokens, subject.coldStartInputTokens),
		totalSessionReductionPct: pct(baseline.totalSessionTokens, subject.totalSessionTokens),
		targets: { coldStartReductionPct: 60, totalSessionReductionPct: 50 },
		steps,
	};
	const pass =
		result.coldStartReductionPct >= result.targets.coldStartReductionPct &&
		result.totalSessionReductionPct >= result.targets.totalSessionReductionPct &&
		subject.defectsCaughtBeforePublish === 2 &&
		subject.defectsShipped.length === 0 &&
		baseline.injectedDefectsShipped === 2;
	mkdirSync(resultsDir, { recursive: true });
	writeFileSync(join(resultsDir, "latest.json"), `${JSON.stringify({ ...result, pass }, null, 2)}\n`);
	const row = (label: string, a: number | string, b: number | string, delta = "") => `| ${label} | ${a} | ${b} | ${delta} |`;
	const report = [
		"# Sektor token benchmark",
		"",
		`Tokenizer \`${TOKENIZER}\` (js-tiktoken) · generated ${result.generatedAt} · commit \`${commit}\` · Sektor ${SEKTOR_VERSION}`,
		"",
		"Baseline A: a fair naive 26-tool CRUD MCP. Subject B: the real `@sektor/plugin` 5-tool gateway, invoked through its private routes. Both run the same 5-step iteration on the starter's real seeded pages.",
		"",
		"| Metric | Naive CRUD (26 tools) | Sektor (5 tools) | Δ |",
		"| --- | ---: | ---: | ---: |",
		row("tools/list tokens per turn", baseline.toolSchemaTokensPerTurn, subject.toolSchemaTokensPerTurn, `${pct(baseline.toolSchemaTokensPerTurn, subject.toolSchemaTokensPerTurn)}%`),
		row("Cold-start input tokens (step 1)", baseline.coldStartInputTokens, subject.coldStartInputTokens, `**${result.coldStartReductionPct}%**`),
		row("Round trips", baseline.totalRoundTrips, subject.totalRoundTrips),
		row("Input tokens", baseline.totalInputTokens, subject.totalInputTokens),
		row("Output tokens", baseline.totalOutputTokens, subject.totalOutputTokens),
		row("Total session tokens", baseline.totalSessionTokens, subject.totalSessionTokens, `**${result.totalSessionReductionPct}%**`),
		row("Injected defects caught before publish", `${baseline.defectsCaughtBeforePublish} / 2`, `${subject.defectsCaughtBeforePublish} / 2`),
		row("Injected defects shipped", baseline.injectedDefectsShipped, subject.injectedDefectsShipped),
		row("Policy errors on live pages", baseline.defectsShipped.map((defect) => `${defect.code}@${defect.slug}`).join(", ") || "0", subject.defectsShipped.length || "0"),
		"",
		"## Steps",
		"",
		"| # | Step | Naive trips / tokens | Sektor trips / tokens |",
		"| --- | --- | ---: | ---: |",
		...steps.map((step) => `| ${step.step} | ${step.title} | ${step.baseline.roundTrips} / ${step.baseline.inputTokens + step.baseline.outputTokens} | ${step.sektor.roundTrips} / ${step.sektor.inputTokens + step.sektor.outputTokens} |`),
		"",
		"## Method",
		"",
		`- ${result.accounting}`,
		"- Injected defects: (1) a low-contrast `--token-fg` override (APCA |Lc| < 45) in step 3; (2) the launch draft ships without an SEO description. Sektor's shadow dry-run and audit flag both; the naive API has no validation tool, so its agent never sees them.",
		"- The naive agent does read-modify-write (it re-reads the full page before each rewrite, since there are no rev guards). Its writes get minimal `{ok,id}` replies, and its 26 tool definitions are terse (~48 tokens each), which favours the baseline. Sektor's definitions are serialized exactly as the MCP SDK sends them (`draft-7`, `io: input`).",
		"- Shipped defects come from running the real policy gate over each side's published pages after step 5.",
		"- IDs come from a fixed-seed PRNG, so repeated runs produce identical payloads and token counts.",
		"",
	].join("\n");
	writeFileSync(join(resultsDir, "REPORT.md"), report);
	if (process.env.SEKTOR_BENCH_DUMP) writeFileSync(process.env.SEKTOR_BENCH_DUMP, [...naive.session.wire, ...sektor.session.wire].join("\n"));
	process.stdout.write(`${JSON.stringify({ pass, coldStartReductionPct: result.coldStartReductionPct, totalSessionReductionPct: result.totalSessionReductionPct, toolSchemaTokensPerTurn: result.toolSchemaTokensPerTurn, baseline: { session: baseline.totalSessionTokens, trips: baseline.totalRoundTrips, shipped: baseline.defectsShipped.length }, sektor: { session: subject.totalSessionTokens, trips: subject.totalRoundTrips, caught: subject.defectsCaughtBeforePublish } }, null, 2)}\n`);
	process.exitCode = pass ? 0 : 1;
} finally {
	rmSync(work, { recursive: true, force: true });
}
