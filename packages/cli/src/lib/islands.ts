/**
 * Client-island budget analysis on the built `_astro` chunk graph.
 * Island cost = gzip(island chunk + its static-import closure) minus chunks shared with
 * the framework renderer runtime (React DOM), which is reported separately.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import ts from "typescript";

export interface IslandReport {
	name: string;
	kind: "react" | "script";
	section: string | null;
	chunk: string;
	gzipKb: number;
	budgetKb: number;
	ok: boolean;
}

export interface IslandAnalysis {
	assetsDir: string | null;
	islands: IslandReport[];
	sharedRuntimeKb: number;
	/** Public = island + renderer closures. `adminChunks` proves the marker scan is non-vacuous. */
	adminIsolation: { ok: boolean; scannedChunks: number; leaks: string[]; adminChunks: string[] };
	missing: string[];
}

const STATIC_IMPORT = /(?:from|import)\s*["']\.\/([\w.\-]+\.js)["']/g;
const ADMIN_MARKERS = [
	"sektor-composer",
	"SectionComposer",
	"sektor-health",
	"sektor-mission",
	"Mission Control",
	"virtual:sektor/admin",
	"Copy Self-Heal Agent Prompt",
	"Rollback to Snapshot",
	"ReviewInbox",
	"VisualDiffViewer",
	"ThemeStudio",
	"ConnectAgent",
	"sektor-inbox",
	"sektor-theme-studio",
	"SyncDriftCard",
	"sektor-sync-drift",
];

function kb(bytes: number): number {
	return Math.round((bytes / 1024) * 100) / 100;
}

export function findAssetsDir(root: string): string | null {
	for (const candidate of ["dist/client/_astro", "dist/_astro"]) {
		const dir = join(root, candidate);
		if (existsSync(dir)) return dir;
	}
	return null;
}

export function analyseIslands(root: string, expected: ReadonlyArray<{ name: string; section: string; budgetKb: number }>): IslandAnalysis {
	const assetsDir = findAssetsDir(root);
	if (!assetsDir) return { assetsDir: null, islands: [], sharedRuntimeKb: 0, adminIsolation: { ok: false, scannedChunks: 0, leaks: ["no build output"], adminChunks: [] }, missing: expected.map((entry) => entry.name) };
	const files = readdirSync(assetsDir).filter((file) => file.endsWith(".js"));
	const source = new Map(files.map((file) => [file, readFileSync(join(assetsDir, file), "utf8")]));
	const gz = new Map(files.map((file) => [file, gzipSync(source.get(file) ?? "").byteLength]));
	const closure = (entry: string, seen: Set<string> = new Set()): Set<string> => {
		if (seen.has(entry) || !source.has(entry)) return seen;
		seen.add(entry);
		for (const match of (source.get(entry) ?? "").matchAll(STATIC_IMPORT)) {
			if (match[1]) closure(match[1], seen);
		}
		return seen;
	};
	const rendererEntries = files.filter((file) => /^client\.[\w-]+\.js$/.test(file));
	const shared = new Set<string>();
	for (const entry of rendererEntries) for (const file of closure(entry)) shared.add(file);
	const sharedRuntimeKb = kb([...shared].reduce((sum, file) => sum + (gz.get(file) ?? 0), 0));
	const cost = (entry: string) => kb([...closure(entry)].filter((file) => !shared.has(file)).reduce((sum, file) => sum + (gz.get(file) ?? 0), 0));

	const islands: IslandReport[] = [];
	const missing: string[] = [];
	const publicChunks = new Set(shared);
	for (const island of expected) {
		const chunks = files.filter((file) => file.startsWith(`${island.name}.`));
		if (chunks.length === 0) {
			missing.push(island.name);
			continue;
		}
		let worst = { chunk: chunks[0] ?? "", gzipKb: 0 };
		for (const chunk of chunks) {
			for (const file of closure(chunk)) publicChunks.add(file);
			const gzipKb = cost(chunk);
			if (gzipKb >= worst.gzipKb) worst = { chunk, gzipKb };
		}
		islands.push({ name: island.name, kind: "react", section: island.section, chunk: worst.chunk, gzipKb: worst.gzipKb, budgetKb: island.budgetKb, ok: worst.gzipKb <= island.budgetKb });
	}
	const leaks: string[] = [];
	const adminChunks: string[] = [];
	for (const file of files) {
		const text = source.get(file) ?? "";
		const marker = ADMIN_MARKERS.find((candidate) => text.includes(candidate));
		if (!marker) continue;
		if (publicChunks.has(file)) leaks.push(`${file} contains "${marker}"`);
		else adminChunks.push(file);
	}
	if (adminChunks.length === 0) leaks.push("Sektor admin bundle not found in build output (isolation scan would be vacuous)");
	return { assetsDir, islands, sharedRuntimeKb, adminIsolation: { ok: leaks.length === 0, scannedChunks: publicChunks.size, leaks, adminChunks }, missing };
}

/**
 * Vanilla `<script>` islands in section Component.astro files. Astro may inline small
 * hoisted scripts into the SSR output, so they are measured from source: TypeScript is
 * stripped with `transpileModule`, then gzipped (an upper bound of the shipped bytes).
 */
export function measureScriptIslands(
	root: string,
	sectionTypes: readonly string[],
	definitions: ReadonlyMap<string, { islandBudgetKb: number | undefined }>,
): IslandReport[] {
	const reports: IslandReport[] = [];
	for (const type of sectionTypes) {
		const path = join(root, "src", "sections", type, "Component.astro");
		if (!existsSync(path)) continue;
		const text = readFileSync(path, "utf8");
		let index = 0;
		for (const match of text.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/g)) {
			const attrs = match[1] ?? "";
			if (/is:inline/.test(attrs)) continue;
			const js = ts.transpileModule(match[2] ?? "", { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: true } }).outputText;
			const gzipKb = kb(gzipSync(js).byteLength);
			const budgetKb = definitions.get(type)?.islandBudgetKb ?? 45;
			reports.push({ name: `${type}#script${index}`, kind: "script", section: type, chunk: "inline (source-measured)", gzipKb, budgetKb, ok: gzipKb <= budgetKb });
			index++;
		}
	}
	return reports;
}
