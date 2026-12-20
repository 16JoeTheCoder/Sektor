/**
 * `sektor doctor [--url <http://...>] [--token <bearer>] [--db <path>] [--prod] [--remote] [--json]`
 * Static repo checks (no network):
 *  1. @astrojs/cloudflare pinned to 14.x (15.x rejects wrangler.jsonc)
 *  2. wrangler.jsonc present with no conflicting wrangler.toml
 *  3. `imageService: "passthrough"`
 *  4. Every section has all five files
 *  5. Preview.tsx parity
 *  6. `.cms-brain/` JSON valid
 *  7. Sentinel beacon <= 1,024 B gz
 *  8. Node.js >= 22
 *  9. Smart static-page bypass check (executable frontmatter DB loader detection)
 * 10. Unindexed `public/` media check (supports both SHA-256 and EmDash `sha1:<hex>` content_hash)
 * 11. Passkey hostname-lock guard (`EMDASH_SITE_URL` matches custom domain including wildcards)
 * 12. Production secret readiness (`EMDASH_ENCRYPTION_KEY`, validated against EmDash `emdash_enc_v1_<43>` format)
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { gzipSync } from "node:zlib";

import {
	BlueprintDefinitionSchema,
	PASS2_BUDGETS,
	detectStaticPublicImageRefs,
	errorMessage,
	estimateTokens,
	type Section,
} from "@sektor/core";
import { SECTION_FILES, SEKTOR_BEACON_SOURCE } from "@sektor/plugin";
import {
	BRAIN_FILES,
	BrainDecisionSchema,
	BrainPlaybookSchema,
	BrainSyncStateSchema,
	BrainTombstoneSchema,
} from "@sektor/plugin/brain";
import { z } from "zod";

import { resolveDefaultSqlitePath } from "../lib/astro-paths.js";
import { checkPreviewParity } from "../lib/parity.js";
import { scanAstroPages } from "../lib/static-pages.js";
import { extractCustomDomains, hostnameMatchesDomain, readWranglerConfig } from "../lib/wrangler-jsonc.js";

export interface DoctorCheck {
	name: string;
	ok: boolean;
	fatal?: boolean;
	detail: string;
}

export interface DoctorReport {
	ok: boolean;
	root: string;
	checks: DoctorCheck[];
}

export interface DoctorOptions {
	root: string;
	url?: string;
	token?: string;
	db?: string;
	prod?: boolean;
	remote?: boolean;
}

const RASTER_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".avif", ".gif"]);
const META_IMAGE_RE = /^(?:favicon\.[^/]+|og-[^/]+\.png|apple-touch-icon[^/]*\.png)$/i;
// Exact EmDash 1.8.0 key format (`emdash/src/config/secrets.ts:47-61`)
const EMDASH_ENC_KEY_RE = /^emdash_enc_v1_[A-Za-z0-9_-]{43}$/;

function readJson(path: string): unknown {
	return JSON.parse(readFileSync(path, "utf8"));
}

function majorOf(spec: string): number | null {
	const match = /(\d+)(?:\.\d+)?/.exec(spec.replace(/^workspace:/, ""));
	return match ? Number(match[1]) : null;
}

function walkPublicRasters(root: string): Array<{ absPath: string; publicPath: string }> {
	const publicDir = join(root, "public");
	if (!existsSync(publicDir)) return [];
	const out: Array<{ absPath: string; publicPath: string }> = [];
	const visit = (dir: string) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) {
				if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
				visit(full);
			} else if (entry.isFile()) {
				const ext = extname(entry.name).toLowerCase();
				if (!RASTER_EXTS.has(ext) || META_IMAGE_RE.test(entry.name)) continue;
				const publicPath = `/${relative(publicDir, full).replace(/\\/g, "/")}`;
				out.push({ absPath: full, publicPath });
			}
		}
	};
	visit(publicDir);
	out.sort((a, b) => a.publicPath.localeCompare(b.publicPath));
	return out;
}

async function loadIndexedMediaKeys(dbPath: string): Promise<{ urls: Set<string>; hashes: Set<string> }> {
	const urls = new Set<string>();
	const hashes = new Set<string>();
	if (!existsSync(dbPath)) return { urls, hashes };
	const { openNodeSqlite } = await import("@sektor/plugin/sql/node");
	const handle = openNodeSqlite(dbPath);
	try {
		const hasTable = handle.database
			.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sektor_media_index'`)
			.get();
		if (hasTable) {
			const rows = handle.database
				.prepare(`SELECT url, r2_key FROM sektor_media_index`)
				.all() as Array<{ url?: string; r2_key?: string | null }>;
			for (const row of rows) {
				if (row.url) urls.add(row.url);
				if (row.r2_key?.startsWith("sha256:")) hashes.add(row.r2_key.slice("sha256:".length));
				if (row.r2_key?.startsWith("sha1:")) hashes.add(row.r2_key);
			}
		}
		const hasMedia = handle.database
			.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'media'`)
			.get();
		if (hasMedia) {
			const rows = handle.database
				.prepare(`SELECT content_hash FROM media WHERE content_hash IS NOT NULL`)
				.all() as Array<{ content_hash?: string | null }>;
			for (const row of rows) {
				if (row.content_hash) hashes.add(row.content_hash);
			}
		}
	} finally {
		handle.close();
	}
	return { urls, hashes };
}

function parseDotEnvValue(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed) return "";
	if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
		const quote = trimmed[0]!;
		const end = trimmed.indexOf(quote, 1);
		if (end > 0) return trimmed.slice(1, end).trim();
		return trimmed.slice(1).trim();
	}
	// Strip inline `# comment` on unquoted values
	const commentIdx = trimmed.indexOf("#");
	return (commentIdx >= 0 ? trimmed.slice(0, commentIdx) : trimmed).trim();
}

function validateEncryptionKeyValue(rawValue: string): { ok: boolean; reason?: string } {
	const keys = rawValue
		.split(",")
		.map((k) => k.trim())
		.filter(Boolean);
	if (keys.length === 0) return { ok: false, reason: "value is empty" };
	for (const key of keys) {
		if (!EMDASH_ENC_KEY_RE.test(key)) {
			return {
				ok: false,
				reason: "malformed key (expected `emdash_enc_v1_<43 base64url chars>`; run `npx emdash secrets generate`)",
			};
		}
	}
	return { ok: true };
}

function checkLocalEncryptionKey(root: string): { ok: boolean; detail: string } {
	const fromEnv = process.env.EMDASH_ENCRYPTION_KEY;
	if (typeof fromEnv === "string" && fromEnv.trim().length > 0) {
		const valid = validateEncryptionKeyValue(fromEnv);
		return valid.ok
			? { ok: true, detail: "EMDASH_ENCRYPTION_KEY valid (process.env)" }
			: { ok: false, detail: `EMDASH_ENCRYPTION_KEY in process.env is invalid: ${valid.reason}` };
	}
	const devVars = join(root, ".dev.vars");
	if (existsSync(devVars)) {
		const raw = readFileSync(devVars, "utf8");
		for (const line of raw.split(/\r?\n/)) {
			const trimmed = line.trim();
			if (!trimmed || trimmed.startsWith("#")) continue;
			const match = /^EMDASH_ENCRYPTION_KEY\s*=\s*(.*)$/.exec(trimmed);
			if (match) {
				const parsed = parseDotEnvValue(match[1] ?? "");
				const valid = validateEncryptionKeyValue(parsed);
				return valid.ok
					? { ok: true, detail: "EMDASH_ENCRYPTION_KEY valid (.dev.vars)" }
					: { ok: false, detail: `EMDASH_ENCRYPTION_KEY in .dev.vars is invalid: ${valid.reason}` };
			}
		}
	}
	return { ok: false, detail: "EMDASH_ENCRYPTION_KEY missing from env/.dev.vars (run `npx emdash secrets generate`)" };
}

/**
 * Runs the project's wrangler through Node. The `.bin/wrangler` shim is a POSIX
 * script that `spawnSync` cannot execute on Windows.
 */
export function runWrangler(root: string, args: string[]) {
	const entry = join(root, "node_modules", "wrangler", "bin", "wrangler.js");
	return existsSync(entry)
		? spawnSync(process.execPath, [entry, ...args], { cwd: root, encoding: "utf8" })
		: spawnSync("npx", ["wrangler", ...args], { cwd: root, encoding: "utf8", shell: process.platform === "win32" });
}

export function checkRemoteWranglerSecret(root: string, secretName: string): { ok: boolean; detail: string } {
	const res = runWrangler(root, ["secret", "list", "--format", "json"]);
	if (res.status !== 0) {
		const msg = `${res.stderr ?? ""}${res.stdout ?? ""}`.trim().split("\n").slice(-3).join(" ");
		return { ok: false, detail: `wrangler secret list failed (${msg || `exit ${res.status ?? "signal"}`})` };
	}
	try {
		const list = JSON.parse(res.stdout || "[]") as Array<{ name?: string }>;
		const found = Array.isArray(list) && list.some((entry) => entry.name === secretName);
		return found
			? { ok: true, detail: `${secretName} present in Cloudflare Worker secrets` }
			: { ok: false, detail: `${secretName} missing — run \`npx emdash secrets generate\` then \`npx wrangler secret put ${secretName}\`` };
	} catch {
		const found = (res.stdout ?? "").includes(secretName);
		return found
			? { ok: true, detail: `${secretName} present in Cloudflare Worker secrets` }
			: { ok: false, detail: `${secretName} not found in wrangler secret list output` };
	}
}

async function staticChecks(options: DoctorOptions): Promise<DoctorCheck[]> {
	const root = options.root;
	const checks: DoctorCheck[] = [];
	const add = (name: string, ok: boolean, detail: string, fatal = false) =>
		checks.push({ name, ok, detail, ...(fatal && !ok ? { fatal: true } : {}) });

	// 1. Adapter pin.
	const pkgPath = join(root, "package.json");
	if (!existsSync(pkgPath)) add("package.json", false, "missing", true);
	else {
		const pkg = readJson(pkgPath) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
		const spec = pkg.dependencies?.["@astrojs/cloudflare"] ?? pkg.devDependencies?.["@astrojs/cloudflare"];
		const installedPath = join(root, "node_modules", "@astrojs", "cloudflare", "package.json");
		const installed = existsSync(installedPath) ? String((readJson(installedPath) as { version?: string }).version ?? "") : null;
		const specMajor = spec ? majorOf(spec) : null;
		const installedMajor = installed ? majorOf(installed) : null;
		add(
			"@astrojs/cloudflare pinned to 14.x",
			specMajor === 14 && (installedMajor === null || installedMajor === 14),
			`declared ${spec ?? "none"}, installed ${installed ?? "not installed"}${specMajor === 15 || installedMajor === 15 ? " — 15.x rejects wrangler.jsonc" : ""}`,
			true,
		);
	}

	// 2. Wrangler config.
	const jsonc = existsSync(join(root, "wrangler.jsonc"));
	const toml = existsSync(join(root, "wrangler.toml"));
	add(
		"wrangler.jsonc is the single config",
		jsonc && !toml,
		`${jsonc ? "wrangler.jsonc ✓" : "wrangler.jsonc missing"}${toml ? ", conflicting wrangler.toml present" : ""}`,
		true,
	);

	// 3. Images passthrough (Workers Free, no Images binding).
	const astroConfig = ["astro.config.mjs", "astro.config.ts", "astro.config.js"].map((file) => join(root, file)).find((file) => existsSync(file));
	const passthrough = astroConfig ? /imageService\s*:\s*["']passthrough["']/.test(readFileSync(astroConfig, "utf8")) : false;
	add("images: passthrough", passthrough, astroConfig ? (passthrough ? "imageService: passthrough" : "imageService is not passthrough") : "astro.config missing");

	// 4. Section files + preview parity.
	const sectionsDir = join(root, "src", "sections");
	const types = existsSync(sectionsDir) ? readdirSync(sectionsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort() : [];
	const missing = types.flatMap((type) => Object.values(SECTION_FILES).filter((file) => !existsSync(join(sectionsDir, type, file))).map((file) => `${type}/${file}`));
	add("section files complete", types.length > 0 && missing.length === 0, types.length === 0 ? "no sections" : missing.length === 0 ? `${types.length} sections × 5 files` : `missing ${missing.join(", ")}`);
	try {
		const parity = checkPreviewParity(root, types);
		const drifted = parity.filter((result) => !result.ok).map((result) => result.sectionType);
		add("Preview.tsx parity", drifted.length === 0, drifted.length === 0 ? `${parity.length}/${types.length} sections in parity` : `drifted: ${drifted.join(", ")}`);
	} catch (error) {
		add("Preview.tsx parity", false, errorMessage(error));
	}

	// 5. .cms-brain/ JSON.
	const brain = join(root, ".cms-brain");
	const schemas: Array<[string, z.ZodType, boolean]> = [
		[BRAIN_FILES.decisions, z.array(BrainDecisionSchema), true],
		[BRAIN_FILES.playbooks, z.array(BrainPlaybookSchema), true],
		[BRAIN_FILES.blueprints, z.array(BlueprintDefinitionSchema), true],
		[BRAIN_FILES.facts, z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])), true],
		[BRAIN_FILES.tombstones, z.array(BrainTombstoneSchema), false],
		[BRAIN_FILES.state, BrainSyncStateSchema, false],
	];
	const problems: string[] = [];
	for (const [file, schema, required] of schemas) {
		const path = join(brain, file);
		if (!existsSync(path)) {
			if (required) problems.push(`${file} missing`);
			continue;
		}
		try {
			const parsed = schema.safeParse(readJson(path));
			if (!parsed.success) problems.push(`${file}: ${parsed.error.issues[0]?.message ?? "invalid"}`);
		} catch (error) {
			problems.push(`${file}: ${errorMessage(error)}`);
		}
	}
	add(".cms-brain/ JSON valid", problems.length === 0, problems.length === 0 ? "decisions, playbooks, blueprints, facts valid" : problems.join("; "));

	// 6. Beacon budget + runtime.
	const beaconBytes = gzipSync(SEKTOR_BEACON_SOURCE).byteLength;
	add("Sentinel beacon <= 1,024 B gzip", beaconBytes <= PASS2_BUDGETS.beaconGzipBytes, `${beaconBytes} B gzip`);
	const nodeMajor = Number(process.versions.node.split(".")[0]);
	add("Node.js >= 22", nodeMajor >= 22, `node ${process.versions.node}`);

	// 7. Pass 4: Smart static-page bypass check (allows structural + executable DB-backed routes).
	const scannedPages = scanAstroPages(root);
	const hardcodedPages = scannedPages.filter((page) => page.kind === "hardcoded").map((page) => page.relPath);
	const dbBackedCount = scannedPages.filter((page) => page.kind === "db-backed").length;
	add(
		"no hardcoded static page bypasses",
		hardcodedPages.length === 0,
		hardcodedPages.length === 0
			? `${scannedPages.length} route(s) clean (${dbBackedCount} DB-backed)`
			: `hardcoded static route(s) bypass EmDash DB: ${hardcodedPages.join(", ")} (run \`sektor adopt\` or load via loadPage/getEmDashEntry)`,
	);

	// 8. Pass 4: Unindexed public/ media check (supports both SHA-256 and EmDash `sha1:<hex>` content_hash).
	const dbPath = options.db ? resolve(root, options.db) : resolveDefaultSqlitePath(root);
	const indexed = await loadIndexedMediaKeys(dbPath);
	const unindexedMedia: string[] = [];
	for (const file of walkPublicRasters(root)) {
		const bytes = readFileSync(file.absPath);
		const sha256 = createHash("sha256").update(bytes).digest("hex");
		const emdashSha1 = `sha1:${createHash("sha1").update(bytes).digest("hex")}`;
		if (!indexed.urls.has(file.publicPath) && !indexed.hashes.has(sha256) && !indexed.hashes.has(emdashSha1)) {
			unindexedMedia.push(`public${file.publicPath}`);
		}
	}
	const seedPath = join(root, "seed", "seed.json");
	if (existsSync(seedPath)) {
		try {
			const seedDoc = readJson(seedPath) as { content?: { pages?: Array<{ slug?: string; data?: { sections?: Section[] } }> } };
			for (const page of seedDoc.content?.pages ?? []) {
				if (!Array.isArray(page.data?.sections)) continue;
				for (const ref of detectStaticPublicImageRefs(page.data.sections)) {
					if (!indexed.urls.has(ref.path)) {
						unindexedMedia.push(`seed:${page.slug ?? "?"}${ref.propPath} (${ref.path})`);
					}
				}
			}
		} catch {
			// Malformed seed.json is caught separately by sync/validate
		}
	}
	const uniqueUnindexed = [...new Set(unindexedMedia)];
	add(
		"no unindexed public/ media",
		uniqueUnindexed.length === 0,
		uniqueUnindexed.length === 0
			? "no unregistered raster images in public/ or seed sections"
			: `unindexed media: ${uniqueUnindexed.slice(0, 8).join(", ")}${uniqueUnindexed.length > 8 ? ` (+${uniqueUnindexed.length - 8} more)` : ""} — run \`sektor media ingest ./public --rewrite-public\``,
	);

	// 9. Pass 4: Passkey hostname-lock guard (EMDASH_SITE_URL vs custom domain routes, wildcard-safe).
	try {
		const wrangler = readWranglerConfig(root);
		if (wrangler) {
			const customDomains = extractCustomDomains(wrangler.config);
			const siteUrlRaw = wrangler.config.vars?.EMDASH_SITE_URL;
			const siteUrl = typeof siteUrlRaw === "string" ? siteUrlRaw.trim() : "";
			if (customDomains.length > 0) {
				let ok = false;
				let detail = "";
				if (!siteUrl) {
					detail = `vars.EMDASH_SITE_URL missing in wrangler.jsonc while custom domain(s) [${customDomains.join(", ")}] are configured (causes EmDash SITE_URL_REQUIRED / passkey lockout)`;
				} else {
					try {
						const parsed = new URL(siteUrl);
						const host = parsed.hostname.toLowerCase();
						if (host.endsWith(".workers.dev")) {
							detail = `vars.EMDASH_SITE_URL (${siteUrl}) points to workers.dev while custom domain(s) [${customDomains.join(", ")}] are configured (passkey hostname-lock mismatch)`;
						} else if (!hostnameMatchesDomain(host, customDomains)) {
							detail = `vars.EMDASH_SITE_URL host "${host}" does not match configured custom domain(s) [${customDomains.join(", ")}]`;
						} else if (parsed.protocol !== "https:") {
							detail = `vars.EMDASH_SITE_URL (${siteUrl}) must use https:// for production custom domain passkeys`;
						} else {
							ok = true;
							detail = `EMDASH_SITE_URL=${siteUrl} matches custom domain`;
						}
					} catch {
						detail = `vars.EMDASH_SITE_URL ("${siteUrl}") is not a valid URL`;
					}
				}
				add("EMDASH_SITE_URL matches custom domain", ok, detail, true);
			} else if (siteUrl) {
				let valid = false;
				try {
					const parsed = new URL(siteUrl);
					valid = parsed.protocol === "https:" || parsed.protocol === "http:";
				} catch {
					valid = false;
				}
				add("EMDASH_SITE_URL matches custom domain", valid, valid ? `EMDASH_SITE_URL=${siteUrl}` : `vars.EMDASH_SITE_URL ("${siteUrl}") is not a valid URL`);
			} else {
				add("EMDASH_SITE_URL matches custom domain", true, "no custom domain route configured (set vars.EMDASH_SITE_URL before custom-domain cutover)");
			}
		}
	} catch (error) {
		add("EMDASH_SITE_URL matches custom domain", false, `failed to parse wrangler.jsonc: ${errorMessage(error)}`);
	}

	// 10. Pass 4: Production secret readiness (explicit --prod or --remote).
	if (options.remote) {
		const remoteSecret = checkRemoteWranglerSecret(root, "EMDASH_ENCRYPTION_KEY");
		add("EMDASH_ENCRYPTION_KEY configured", remoteSecret.ok, remoteSecret.detail, true);
	} else if (options.prod) {
		const localSecret = checkLocalEncryptionKey(root);
		add("EMDASH_ENCRYPTION_KEY configured", localSecret.ok, localSecret.detail, true);
	}

	return checks;
}

async function parseMcpResponse(response: Response): Promise<Record<string, unknown>> {
	const text = await response.text();
	const contentType = response.headers.get("content-type") ?? "";
	if (contentType.includes("text/event-stream")) {
		const data = text
			.split("\n")
			.filter((line) => line.startsWith("data:"))
			.map((line) => line.slice(5).trim())
			.filter(Boolean)
			.pop();
		return data ? (JSON.parse(data) as Record<string, unknown>) : {};
	}
	return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

async function liveChecks(url: string, token: string | undefined): Promise<DoctorCheck[]> {
	const checks: DoctorCheck[] = [];
	const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });
	const at = (path: string) => new URL(path, url).toString();
	const guard = async (name: string, run: () => Promise<void>) => {
		try {
			await run();
		} catch (error) {
			add(name, false, errorMessage(error));
		}
	};
	await guard("/llms.txt 200", async () => {
		const response = await fetch(at("/llms.txt"));
		const body = await response.text();
		add("/llms.txt 200", response.status === 200 && body.startsWith("# "), `HTTP ${response.status}`);
	});
	await guard("Accept: text/markdown", async () => {
		const response = await fetch(at("/"), { headers: { accept: "text/markdown" } });
		const body = await response.text();
		const ok =
			response.status === 200 &&
			(response.headers.get("content-type") ?? "").startsWith("text/markdown") &&
			!/<\/?[a-z][^>]*>/i.test(body) &&
			!body.includes("{{facts.");
		add("Accept: text/markdown", ok, `HTTP ${response.status} ${response.headers.get("content-type") ?? ""}`);
	});
	await guard("/_sektor/telemetry accepts pings", async () => {
		const response = await fetch(at("/_sektor/telemetry"), { method: "POST", body: JSON.stringify({ r: "/", s: [{ k: "l", v: 900 }] }) });
		add("/_sektor/telemetry accepts pings", response.status === 202, `HTTP ${response.status}`);
	});
	if (token) {
		await guard("sektor__site_brief over MCP", async () => {
			const headers = { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" };
			const rpc = async (id: number, method: string, params: Record<string, unknown>) =>
				parseMcpResponse(await fetch(at("/_emdash/api/mcp"), { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) }));
			await rpc(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "sektor-doctor", version: "0.4.0" } });
			const list = await rpc(2, "tools/list", {});
			const tools = ((list.result as { tools?: Array<{ name: string }> } | undefined)?.tools ?? []).map((tool) => tool.name).filter((name) => name.startsWith("sektor__"));
			add("exactly 5 sektor__ MCP tools", tools.length === 5, tools.join(", ") || "none visible (enable plugin MCP tools + mcp:tools:sektor scope)");
			const called = await rpc(3, "tools/call", { name: "sektor__site_brief", arguments: {} });
			const content = (called.result as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text;
			const payload = content ? (JSON.parse(content) as { brief?: unknown }) : undefined;
			const tokens = payload?.brief ? estimateTokens(payload.brief) : null;
			add(
				"sektor__site_brief L0 <= 420 tokens",
				tokens !== null && tokens <= PASS2_BUDGETS.l0BriefTokens,
				tokens === null ? `no brief (${JSON.stringify(called.error ?? called).slice(0, 160)})` : `${tokens} tokens`,
			);
		});
	}
	return checks;
}

export async function runDoctor(options: DoctorOptions): Promise<DoctorReport> {
	const root = resolve(options.root);
	const checks = await staticChecks({ ...options, root });
	if (options.url) checks.push(...(await liveChecks(options.url, options.token)));
	return { ok: checks.every((check) => check.ok), root, checks };
}

export function formatDoctorReport(report: DoctorReport): string {
	const lines = report.checks.map((check) => `${check.ok ? "✓" : check.fatal ? "✕ FATAL" : "✕"} ${check.name} — ${check.detail}`);
	lines.push(report.ok ? "sektor doctor: OK" : "sektor doctor: PROBLEMS FOUND");
	return lines.join("\n");
}
