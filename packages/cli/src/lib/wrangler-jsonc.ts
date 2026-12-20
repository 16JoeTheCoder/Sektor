/**
 * Pure, string-safe JSONC reader & Cloudflare `wrangler.jsonc` validator.
 * Safely strips `//` and `/* ... *\/` comments and trailing commas without corrupting URLs inside strings.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface WranglerConfig {
	name?: string;
	vars?: Record<string, unknown>;
	routes?: Array<string | { pattern?: string; custom_domain?: boolean; zone_name?: string }>;
	d1_databases?: Array<{ binding?: string; database_name?: string; database_id?: string }>;
	kv_namespaces?: Array<{ binding?: string; id?: string; preview_id?: string }>;
	r2_buckets?: Array<{ binding?: string; bucket_name?: string }>;
}

/** Strip JSONC comments and trailing commas while preserving quoted string literals verbatim. */
export function stripJsoncComments(raw: string): string {
	let out = "";
	let inString = false;
	let escaped = false;
	let i = 0;

	while (i < raw.length) {
		const ch = raw[i] ?? "";
		const next = raw[i + 1] ?? "";

		if (inString) {
			out += ch;
			if (escaped) {
				escaped = false;
			} else if (ch === "\\") {
				escaped = true;
			} else if (ch === '"') {
				inString = false;
			}
			i++;
			continue;
		}

		if (ch === '"') {
			inString = true;
			out += ch;
			i++;
			continue;
		}
		if (ch === "/" && next === "/") {
			i += 2;
			while (i < raw.length && raw[i] !== "\n") i++;
			continue;
		}
		if (ch === "/" && next === "*") {
			i += 2;
			while (i + 1 < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
			i += 2;
			continue;
		}
		out += ch;
		i++;
	}

	// Remove trailing commas before `}` or `]` outside strings.
	let cleaned = "";
	inString = false;
	escaped = false;
	for (let j = 0; j < out.length; j++) {
		const ch = out[j] ?? "";
		if (inString) {
			cleaned += ch;
			if (escaped) escaped = false;
			else if (ch === "\\") escaped = true;
			else if (ch === '"') inString = false;
			continue;
		}
		if (ch === '"') {
			inString = true;
			cleaned += ch;
			continue;
		}
		if (ch === ",") {
			let k = j + 1;
			while (k < out.length && /\s/.test(out[k] ?? "")) k++;
			if (out[k] === "}" || out[k] === "]") continue;
		}
		cleaned += ch;
	}
	return cleaned;
}

export function readWranglerConfig(root: string): { path: string; config: WranglerConfig } | null {
	const path = join(root, "wrangler.jsonc");
	if (!existsSync(path)) return null;
	const parsed = JSON.parse(stripJsoncComments(readFileSync(path, "utf8"))) as WranglerConfig;
	return { path, config: parsed };
}

function normalizeHost(pattern: string): string | null {
	const trimmed = pattern.trim().replace(/^https?:\/\//i, "").split("/", 1)[0] ?? "";
	const wildcard = trimmed.startsWith("*.");
	const base = (wildcard ? trimmed.slice(2) : trimmed).replace(/\*$/, "").toLowerCase();
	if (!base || !base.includes(".")) return null;
	return wildcard ? `*.${base}` : base;
}

/** Check whether a URL hostname matches any configured custom domain (including `*.example.com` wildcards). */
export function hostnameMatchesDomain(host: string, domains: readonly string[]): boolean {
	const lower = host.toLowerCase();
	for (const domain of domains) {
		if (domain.startsWith("*.")) {
			const suffix = domain.slice(1); // `.example.com`
			if (lower.endsWith(suffix) && lower.length > suffix.length) return true;
		} else if (lower === domain) {
			return true;
		}
	}
	return false;
}

/** Extract custom domain hostnames configured in `wrangler.jsonc` `routes`. */
export function extractCustomDomains(config: WranglerConfig): string[] {
	const domains: string[] = [];
	for (const route of config.routes ?? []) {
		if (typeof route === "string") {
			const host = normalizeHost(route);
			if (host && !host.endsWith(".workers.dev")) domains.push(host);
			continue;
		}
		if (route && typeof route === "object" && typeof route.pattern === "string") {
			const host = normalizeHost(route.pattern);
			if (host && (route.custom_domain === true || !host.endsWith(".workers.dev"))) {
				domains.push(host);
			}
		}
	}
	return [...new Set(domains)];
}

const PLACEHOLDER_RE = /^(?:0{8}-0{4}-0{4}-0{4}-0{12}|0{32}|<[^>]+>|placeholder|todo|change[_-]?me|replace[_-]?me|your[_-].*)$/i;

export function isPlaceholderId(value: unknown): boolean {
	if (typeof value !== "string") return true;
	const trimmed = value.trim();
	if (trimmed.length === 0) return true;
	return PLACEHOLDER_RE.test(trimmed);
}

export interface PlaceholderBinding {
	kind: "d1" | "kv";
	binding: string;
	field: "database_id" | "id";
	value: string;
}

/** Return any placeholder or empty D1 `database_id` or KV `id` entries in `wrangler.jsonc`. */
export function findPlaceholderBindings(config: WranglerConfig): PlaceholderBinding[] {
	const issues: PlaceholderBinding[] = [];
	for (const db of config.d1_databases ?? []) {
		if (isPlaceholderId(db.database_id)) {
			issues.push({
				kind: "d1",
				binding: db.binding ?? db.database_name ?? "DB",
				field: "database_id",
				value: String(db.database_id ?? ""),
			});
		}
	}
	for (const kv of config.kv_namespaces ?? []) {
		if (isPlaceholderId(kv.id)) {
			issues.push({
				kind: "kv",
				binding: kv.binding ?? "KV",
				field: "id",
				value: String(kv.id ?? ""),
			});
		}
	}
	return issues;
}
