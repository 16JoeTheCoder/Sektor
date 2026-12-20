/**
 * Smart static-page bypass detector shared by `sektor doctor` and `sektor adopt`.
 * Distinguishes legitimate structural routes & DB-backed explicit routes (calling
 * `loadPage`, `getEmDashEntry`, or `getEmDashCollection` in executable Astro frontmatter)
 * from hardcoded static `.astro` pages. Comments and string/template literals are lexically
 * stripped so neither comments nor strings can spoof or break detection.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

export interface StaticPageScanResult {
	/** Relative POSIX path from project root (e.g. `src/pages/rogue-landing.astro`). */
	relPath: string;
	absPath: string;
	kind: "allowlisted" | "db-backed" | "hardcoded";
}

const STRUCTURAL_ALLOWLIST = new Set([
	"index.astro",
	"[slug].astro",
	"[...slug].astro",
	"404.astro",
	"500.astro",
]);

const DB_LOADER_CALL_RE = /\b(?:loadPage|getEmDashEntry|getEmDashCollection)\s*\(/;

/** Single-pass lexical scanner: strips `//` & `/* *\/` comments and blanks out `'...'`, `"..."`, `` `...` `` contents. */
function stripCommentsAndLiterals(code: string): string {
	let out = "";
	let i = 0;
	while (i < code.length) {
		const ch = code[i] ?? "";
		const next = code[i + 1] ?? "";

		if (ch === "/" && next === "/") {
			i += 2;
			while (i < code.length && code[i] !== "\n") i++;
			out += " ";
			continue;
		}
		if (ch === "/" && next === "*") {
			i += 2;
			while (i + 1 < code.length && !(code[i] === "*" && code[i + 1] === "/")) i++;
			i += 2;
			out += " ";
			continue;
		}
		if (ch === '"' || ch === "'" || ch === "`") {
			const quote = ch;
			i++;
			while (i < code.length) {
				const c = code[i] ?? "";
				i++;
				if (c === "\\" && i < code.length) {
					i++;
					continue;
				}
				if (c === quote) break;
			}
			out += " ";
			continue;
		}
		out += ch;
		i++;
	}
	return out;
}

function hasExecutableDbLoader(source: string): boolean {
	const fmMatch = /^\s*---(?:\r?\n([\s\S]*?))?\r?\n---/.exec(source);
	if (!fmMatch?.[1]) return false;
	const executable = stripCommentsAndLiterals(fmMatch[1]);
	return DB_LOADER_CALL_RE.test(executable);
}

function walkAstroFiles(dir: string, out: string[]): void {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) {
			if (entry.name === "api" || entry.name === "node_modules" || entry.name.startsWith(".")) continue;
			walkAstroFiles(full, out);
		} else if (entry.isFile() && entry.name.endsWith(".astro")) {
			out.push(full);
		}
	}
}

export function scanAstroPages(root: string): StaticPageScanResult[] {
	const pagesDir = join(root, "src", "pages");
	if (!existsSync(pagesDir)) return [];
	const files: string[] = [];
	walkAstroFiles(pagesDir, files);
	files.sort();

	const results: StaticPageScanResult[] = [];
	for (const absPath of files) {
		const relToPages = relative(pagesDir, absPath).replace(/\\/g, "/");
		const relPath = `src/pages/${relToPages}`;
		if (STRUCTURAL_ALLOWLIST.has(relToPages) || relToPages.startsWith("api/")) {
			results.push({ relPath, absPath, kind: "allowlisted" });
			continue;
		}
		const source = readFileSync(absPath, "utf8");
		if (hasExecutableDbLoader(source)) {
			results.push({ relPath, absPath, kind: "db-backed" });
		} else {
			results.push({ relPath, absPath, kind: "hardcoded" });
		}
	}
	return results;
}
