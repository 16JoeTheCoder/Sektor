/**
 * Resolve EmDash local SQLite DB path and local upload directory from `astro.config.*`
 * (falling back to `.data/sektor.db` and `.data/uploads`), stripping JS comments safely
 * and supporting both EmDash's canonical `local({ directory })` and `localStorage({ directory })`.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** Strip JS line/block comments while preserving string/template literals verbatim. */
function stripJsCommentsPreservingStrings(src: string): string {
	let out = "";
	let i = 0;
	while (i < src.length) {
		const ch = src[i] ?? "";
		const next = src[i + 1] ?? "";
		if (ch === '"' || ch === "'" || ch === "`") {
			const quote = ch;
			out += ch;
			i++;
			while (i < src.length) {
				const c = src[i] ?? "";
				out += c;
				i++;
				if (c === "\\" && i < src.length) {
					out += src[i] ?? "";
					i++;
					continue;
				}
				if (c === quote) break;
			}
			continue;
		}
		if (ch === "/" && next === "/") {
			i += 2;
			while (i < src.length && src[i] !== "\n") i++;
			continue;
		}
		if (ch === "/" && next === "*") {
			i += 2;
			while (i + 1 < src.length && !(src[i] === "*" && src[i + 1] === "/")) i++;
			i += 2;
			continue;
		}
		out += ch;
		i++;
	}
	return out;
}

function readAstroConfig(root: string): string | null {
	for (const name of ["astro.config.mjs", "astro.config.ts", "astro.config.js"]) {
		const path = join(root, name);
		if (existsSync(path)) return stripJsCommentsPreservingStrings(readFileSync(path, "utf8"));
	}
	return null;
}

/** Resolve local SQLite DB path from `sqlite({ url: "file:..." })` in astro.config.*, else `.data/sektor.db`. */
export function resolveDefaultSqlitePath(root: string): string {
	const config = readAstroConfig(root);
	if (config) {
		const match = /\bsqlite\s*\(\s*\{[^}]*?url\s*:\s*["']file:([^"']+)["']/.exec(config);
		if (match?.[1]) return resolve(root, match[1]);
	}
	return resolve(root, ".data/sektor.db");
}

/** Resolve local media uploads dir from `local({ directory })` or `localStorage({ directory })` in astro.config.*, else `.data/uploads`. */
export function resolveLocalUploadsDir(root: string): string {
	const config = readAstroConfig(root);
	if (config) {
		const match = /\b(?:localStorage|local)\s*\(\s*\{[^}]*?directory\s*:\s*["']([^"']+)["']/.exec(config);
		if (match?.[1]) return resolve(root, match[1]);
	}
	return resolve(root, ".data/uploads");
}
