/**
 * `sektor validate [--json] [--skip-build]` — the Code-lane gate.
 *  1. every src/sections/<type>/ has schema.ts, Component.astro, Preview.tsx, defaults.ts, migrate.ts
 *  2. defaults validate against schema (Zod)
 *  3. every migration step runs against synthetic v1..v(N-1) fixtures and yields valid vN
 *  4. Preview.tsx props are assignable from z.infer<typeof schema> (TypeScript)
 *  5. src/styles/theme.css passes APCA contrast + type-scale audit
 *  6. astro build; each client island <= 45 KB gzip (or meta.islandBudgetKb); admin code absent from public chunks
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import {
	DEFAULT_CONTRAST_PAIRS,
	GLOBAL_ISLAND_BUDGET_KB,
	MigrationChainError,
	auditTheme,
	errorMessage,
	parseThemeCss,
	upcastSection,
	type ContrastPair,
	type ContrastRole,
} from "@sektor/core";
import { SECTION_FILES, createSectionRegistry, type RegistryDriftAlert } from "@sektor/plugin";

import { analyseIslands, measureScriptIslands, type IslandAnalysis } from "../lib/islands.js";
import { importTs } from "../lib/load.js";
import { checkPreviewParity, type ParityResult } from "../lib/parity.js";

export interface ValidateOptions {
	root: string;
	skipBuild?: boolean;
}

export interface SectionReport {
	type: string;
	version: number | null;
	files: Record<string, boolean>;
	defaults: "ok" | string;
	migrations: Array<{ from: number; to: number; ok: boolean; error?: string }>;
	parity: ParityResult | null;
	islands: string[];
}

export interface ValidateReport {
	ok: boolean;
	root: string;
	sections: SectionReport[];
	drift: RegistryDriftAlert[];
	theme: { file: string; contrast: Array<{ fg: string; bg: string; role: string; lc: number | null }>; violations: string[] } | null;
	build: { ran: boolean; ok: boolean; durationMs: number; output?: string };
	islands: IslandAnalysis | null;
	errors: string[];
}

const ANNOTATION = /@sektor-contrast\s+(--[a-z0-9-]+)\s+on\s+(--[a-z0-9-]+)\s+(body|display)/g;

function contrastPairs(css: string): ContrastPair[] {
	const extra: ContrastPair[] = [];
	for (const match of css.matchAll(ANNOTATION)) {
		extra.push({ fg: match[1] ?? "", bg: match[2] ?? "", role: (match[3] ?? "body") as ContrastRole });
	}
	return [...DEFAULT_CONTRAST_PAIRS, ...extra];
}

function sectionFolders(root: string): string[] {
	const dir = join(root, "src", "sections");
	if (!existsSync(dir)) return [];
	return readdirSync(dir, { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name)
		.sort();
}

export async function runValidate(options: ValidateOptions): Promise<ValidateReport> {
	const root = resolve(options.root);
	const errors: string[] = [];
	const folders = sectionFolders(root);
	if (folders.length === 0) errors.push("No sections found under src/sections/");

	// --- 1+2: files and module loading -------------------------------------------------
	const schemas: Record<string, unknown> = {};
	const defaults: Record<string, unknown> = {};
	const migrations: Record<string, unknown> = {};
	const components: Record<string, unknown> = {};
	const previews: Record<string, unknown> = {};
	const fixturesByType = new Map<string, unknown>();
	const islandsByType = new Map<string, string[]>();
	for (const type of folders) {
		const dir = join(root, "src", "sections", type);
		const rel = (file: string) => `./sections/${type}/${file}`;
		const load = async (file: string, target: Record<string, unknown>) => {
			const path = join(dir, file);
			if (!existsSync(path)) return undefined;
			try {
				const module = await importTs(path);
				target[rel(file)] = module;
				return module;
			} catch (error) {
				errors.push(`${type}/${file} failed to load: ${errorMessage(error)}`);
				return undefined;
			}
		};
		await load(SECTION_FILES.schema, schemas);
		await load(SECTION_FILES.defaults, defaults);
		const migrate = await load(SECTION_FILES.migrate, migrations);
		if (migrate) fixturesByType.set(type, migrate.fixtures);
		if (existsSync(join(dir, SECTION_FILES.component))) components[rel(SECTION_FILES.component)] = true;
		if (existsSync(join(dir, SECTION_FILES.preview))) previews[rel(SECTION_FILES.preview)] = true;
		islandsByType.set(
			type,
			readdirSync(dir)
				.filter((file) => file.endsWith(".tsx") && file !== SECTION_FILES.preview)
				.map((file) => file.replace(/\.tsx$/, "")),
		);
	}
	const registry = createSectionRegistry({ schemas, defaults, migrations, components, previews });
	for (const alert of registry.drift) {
		// Every missing file is a hard failure in the Code lane (all five files are mandatory).
		errors.push(`[${alert.code}] ${alert.filePath}: ${alert.message}`);
	}

	// --- 3: migration chains against synthetic fixtures ----------------------------------
	const sectionReports: SectionReport[] = folders.map((type) => {
		const definition = registry.definitions.get(type);
		const files = registry.files[type] ?? { schema: false, component: false, preview: false, defaults: false, migrate: false };
		const drift = registry.drift.find((alert) => alert.sectionType === type && (alert.code === "INVALID_DEFAULTS" || alert.code === "INVALID_SCHEMA_MODULE"));
		const report: SectionReport = {
			type,
			version: definition?.version ?? null,
			files: { ...files },
			defaults: definition ? "ok" : (drift?.message ?? "not loaded"),
			migrations: [],
			parity: null,
			islands: islandsByType.get(type) ?? [],
		};
		if (!definition) return report;
		const fixtures = fixturesByType.get(type);
		for (let from = 1; from < definition.version; from++) {
			const fixture = fixtures !== null && typeof fixtures === "object" ? (fixtures as Record<number, unknown>)[from] : undefined;
			if (fixture === null || typeof fixture !== "object") {
				const message = `migrate.ts must export fixtures[${from}] (a v${from} props sample)`;
				report.migrations.push({ from, to: definition.version, ok: false, error: message });
				errors.push(`${type}: ${message}`);
				continue;
			}
			try {
				upcastSection(
					{ id: `fixture_${type}_${from}`, type, version: from, props: fixture as Record<string, unknown>, meta: { source: "plugin", updatedAt: new Date(0).toISOString() } },
					definition,
				);
				report.migrations.push({ from, to: definition.version, ok: true });
			} catch (error) {
				const message = error instanceof MigrationChainError ? error.message : errorMessage(error);
				report.migrations.push({ from, to: definition.version, ok: false, error: message });
				errors.push(`${type}: v${from}->v${definition.version} ${message}`);
			}
		}
		return report;
	});

	// --- 4: Preview.tsx prop parity ---------------------------------------------------------
	const parityTargets = sectionReports.filter((report) => report.files.schema && report.files.preview).map((report) => report.type);
	try {
		for (const result of checkPreviewParity(root, parityTargets)) {
			const report = sectionReports.find((candidate) => candidate.type === result.sectionType);
			if (report) report.parity = result;
			if (!result.ok) errors.push(`${result.sectionType}: Preview.tsx drifted from schema: ${result.diagnostics.join(" | ")}`);
		}
	} catch (error) {
		errors.push(`Preview parity check failed to run: ${errorMessage(error)}`);
	}

	// --- 5: theme APCA audit ------------------------------------------------------------------
	const themePath = join(root, "src", "styles", "theme.css");
	let theme: ValidateReport["theme"] = null;
	if (!existsSync(themePath)) {
		errors.push("src/styles/theme.css is missing");
	} else {
		const css = readFileSync(themePath, "utf8");
		const audit = auditTheme(parseThemeCss(css), contrastPairs(css));
		theme = {
			file: "src/styles/theme.css",
			contrast: audit.contrast.map((pair) => ({ fg: pair.fg, bg: pair.bg, role: pair.role, lc: pair.lc })),
			violations: audit.violations.map((violation) => `${violation.code} ${violation.token}: ${violation.message}`),
		};
		for (const violation of theme.violations) errors.push(`theme: ${violation}`);
	}

	// --- 6: build + island budgets ---------------------------------------------------------
	const build: ValidateReport["build"] = { ran: false, ok: true, durationMs: 0 };
	let islands: IslandAnalysis | null = null;
	if (!options.skipBuild) {
		const started = Date.now();
		const astroBin = join(root, "node_modules", ".bin", "astro");
		const result = spawnSync(existsSync(astroBin) ? astroBin : "astro", ["build"], { cwd: root, encoding: "utf8", env: { ...process.env, ASTRO_TELEMETRY_DISABLED: "1" } });
		build.ran = true;
		build.durationMs = Date.now() - started;
		build.ok = result.status === 0;
		if (!build.ok) {
			build.output = `${result.stdout ?? ""}${result.stderr ?? ""}`.split("\n").slice(-40).join("\n");
			errors.push(`astro build failed (exit ${result.status ?? "signal"})${result.error ? `: ${result.error.message}` : ""}`);
		}
	}
	if (build.ok && (build.ran || options.skipBuild)) {
		const expected = sectionReports.flatMap((report) => {
			const definition = registry.definitions.get(report.type);
			return report.islands.map((name) => ({ name, section: report.type, budgetKb: definition?.islandBudgetKb ?? GLOBAL_ISLAND_BUDGET_KB }));
		});
		const analysis = analyseIslands(root, expected);
		analysis.islands.push(...measureScriptIslands(root, sectionReports.map((report) => report.type), registry.definitions));
		if (analysis.assetsDir === null) {
			if (build.ran) errors.push("Build produced no _astro assets directory");
		} else {
			islands = analysis;
			for (const island of islands.islands) {
				if (!island.ok) errors.push(`island ${island.name} is ${island.gzipKb} KB gzip (budget ${island.budgetKb} KB)`);
			}
			for (const name of islands.missing) errors.push(`island ${name} produced no client chunk (is it hydrated with client:*?)`);
			if (!islands.adminIsolation.ok) errors.push(`admin code leaked into public chunks: ${islands.adminIsolation.leaks.join("; ")}`);
		}
	}

	return { ok: errors.length === 0, root, sections: sectionReports, drift: [...registry.drift], theme, build, islands, errors };
}

export function formatValidateReport(report: ValidateReport): string {
	const lines: string[] = [];
	for (const section of report.sections) {
		const parity = section.parity ? (section.parity.ok ? "parity ✓" : "parity ✕") : "parity –";
		const migrations = section.migrations.length === 0 ? "no migrations" : section.migrations.map((m) => `v${m.from}->v${m.to} ${m.ok ? "✓" : "✕"}`).join(", ");
		lines.push(`${section.defaults === "ok" && section.parity?.ok !== false ? "✓" : "✕"} ${section.type} v${section.version ?? "?"} · defaults ${section.defaults === "ok" ? "✓" : "✕"} · ${migrations} · ${parity}`);
	}
	if (report.theme) {
		lines.push(`theme: ${report.theme.contrast.map((pair) => `${pair.fg}/${pair.bg} Lc ${pair.lc === null ? "?" : Math.abs(pair.lc)}`).join(", ")}`);
	}
	if (report.build.ran) lines.push(`build: ${report.build.ok ? "ok" : "FAILED"} (${Math.round(report.build.durationMs / 1000)}s)`);
	if (report.islands) {
		for (const island of report.islands.islands) lines.push(`island ${island.name} [${island.kind}] ${island.gzipKb} KB gz / ${island.budgetKb} KB ${island.ok ? "✓" : "✕"}`);
		lines.push(`shared renderer runtime: ${report.islands.sharedRuntimeKb} KB gz · admin isolation: ${report.islands.adminIsolation.ok ? "clean" : "LEAK"} (${report.islands.adminIsolation.scannedChunks} public chunks)`);
	}
	if (report.build.output) lines.push(report.build.output);
	lines.push(report.ok ? "sektor validate: PASS" : `sektor validate: FAIL (${report.errors.length})\n- ${report.errors.join("\n- ")}`);
	return lines.join("\n");
}
