/**
 * `sektor media ingest <dir> [--url <siteUrl>] [--token <bearer>] [--db <sqlitePath>]
 *   [--rewrite-public] [--max-mb <10>] [--include-meta] [--dry-run] [--json]`
 *
 * Scans local image assets (with symlink cycle + escape protection), parses dimensions via
 * pure-TS headers (zero native C++ deps), deduplicates by SHA-256 + EmDash `sha1:<hex>` hash,
 * registers them in EmDash Media + `sektor_media_index` (remote REST API or local SQLite
 * offline mode using the configured upload dir), and optionally rewrites local image
 * references in `seed/seed.json` (and local SQLite `ec_pages`).
 */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";

import {
	buildFactDependencyIndex,
	computeAssetHash,
	createId,
	errorMessage,
	parseImageDimensions,
	rewriteMediaPathsInSections,
	type ImageDimensions,
	type MediaPathRewrite,
	type MediaPathTarget,
	type Section,
} from "@sektor/core";
import { SektorRepository, mediaIndexRow } from "@sektor/plugin";

import { resolveDefaultSqlitePath, resolveLocalUploadsDir } from "../lib/astro-paths.js";

export interface MediaIngestOptions {
	root: string;
	dir: string;
	url?: string;
	token?: string;
	db?: string;
	rewritePublic?: boolean;
	maxMb?: number;
	includeMeta?: boolean;
	dryRun?: boolean;
}

export interface MediaIngestItem {
	file: string;
	publicPath: string;
	status: "uploaded" | "deduplicated";
	mediaId: string;
	url: string;
	sha256: string;
	bytes: number;
	dimensions: ImageDimensions | null;
}

export interface MediaSkippedItem {
	file: string;
	reason: "exceeds_max_mb" | "meta_file" | "symlink_cycle" | "symlink_escape" | "unsupported_remote_mime" | "unreadable";
	detail: string;
}

export interface MediaIngestReport {
	ok: boolean;
	mode: "remote" | "local";
	dir: string;
	dryRun: boolean;
	uploaded: number;
	deduplicated: number;
	skipped: MediaSkippedItem[];
	rewrittenRefs: Array<MediaPathRewrite & { target: string; slug: string }>;
	items: MediaIngestItem[];
	errors: string[];
}

const SUPPORTED_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".avif", ".gif", ".svg"]);
const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", ".wrangler"]);
const META_FILE_RE = /^(?:favicon\.[^/]+|og-[^/]+\.png|apple-touch-icon[^/]*\.png)$/i;

const MIME_BY_EXT: Readonly<Record<string, string>> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".avif": "image/avif",
	".gif": "image/gif",
	".svg": "image/svg+xml",
};

interface ScannedFile {
	absPath: string;
	relFile: string;
	publicPath: string;
	ext: string;
	size: number;
}

function isWithinDir(baseReal: string, targetReal: string): boolean {
	const rel = relative(baseReal, targetReal);
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function scanDirectory(
	root: string,
	scanDir: string,
	maxBytes: number,
	includeMeta: boolean,
): { files: ScannedFile[]; skipped: MediaSkippedItem[] } {
	const files: ScannedFile[] = [];
	const skipped: MediaSkippedItem[] = [];
	const visitedDirs = new Set<string>();
	const publicRoot = resolve(root, "public");
	const realScanDir = realpathSync(scanDir);

	const walk = (dir: string) => {
		let real: string;
		try {
			real = realpathSync(dir);
		} catch (error) {
			skipped.push({ file: relative(root, dir), reason: "unreadable", detail: errorMessage(error) });
			return;
		}
		if (!isWithinDir(realScanDir, real)) {
			skipped.push({ file: relative(root, dir), reason: "symlink_escape", detail: "Symlink points outside target scan directory" });
			return;
		}
		if (visitedDirs.has(real)) {
			skipped.push({ file: relative(root, dir), reason: "symlink_cycle", detail: "Directory symlink cycle skipped" });
			return;
		}
		visitedDirs.add(real);

		const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
		for (const entry of entries) {
			const full = join(dir, entry.name);
			const relFile = relative(root, full).replace(/\\/g, "/");
			let isDir = entry.isDirectory();

			if (entry.isSymbolicLink()) {
				try {
					const realTarget = realpathSync(full);
					if (!isWithinDir(realScanDir, realTarget)) {
						skipped.push({ file: relFile, reason: "symlink_escape", detail: "Symlink target lies outside scan directory" });
						continue;
					}
					const lstat = lstatSync(full);
					if (lstat.isSymbolicLink()) {
						isDir = statSync(full).isDirectory();
					}
				} catch (error) {
					skipped.push({ file: relFile, reason: "unreadable", detail: errorMessage(error) });
					continue;
				}
			}

			if (isDir) {
				if (IGNORED_DIRS.has(entry.name)) continue;
				walk(full);
				continue;
			}

			const ext = extname(entry.name).toLowerCase();
			if (!SUPPORTED_EXTS.has(ext)) continue;

			if (!includeMeta && META_FILE_RE.test(entry.name)) {
				skipped.push({ file: relFile, reason: "meta_file", detail: "System/meta asset skipped (pass --include-meta to ingest)" });
				continue;
			}

			let size = 0;
			try {
				size = statSync(full).size;
			} catch (error) {
				skipped.push({ file: relFile, reason: "unreadable", detail: errorMessage(error) });
				continue;
			}
			if (size > maxBytes) {
				skipped.push({
					file: relFile,
					reason: "exceeds_max_mb",
					detail: `${(size / (1024 * 1024)).toFixed(2)} MB exceeds ${(maxBytes / (1024 * 1024)).toFixed(2)} MB limit`,
				});
				continue;
			}

			const relFromPublic = relative(publicRoot, full).replace(/\\/g, "/");
			const publicPath =
				!relFromPublic.startsWith("..") && !isAbsolute(relFromPublic)
					? `/${relFromPublic}`
					: `/${relative(scanDir, full).replace(/\\/g, "/")}`;

			files.push({ absPath: full, relFile, publicPath, ext, size });
		}
	};

	walk(scanDir);
	return { files, skipped };
}

function ensureLocalMediaTable(database: { exec(sql: string): void }): void {
	database.exec(`
		CREATE TABLE IF NOT EXISTS media (
			id TEXT PRIMARY KEY,
			filename TEXT NOT NULL,
			mime_type TEXT NOT NULL,
			size INTEGER,
			width INTEGER,
			height INTEGER,
			focal_x REAL,
			focal_y REAL,
			alt TEXT,
			caption TEXT,
			storage_key TEXT NOT NULL,
			status TEXT NOT NULL DEFAULT 'ready',
			content_hash TEXT,
			blurhash TEXT,
			dominant_color TEXT,
			created_at TEXT NOT NULL,
			author_id TEXT,
			folder_id TEXT
		)
	`);
}

function bumpLocalKvGeneration(database: { prepare(sql: string): { get(...args: unknown[]): unknown; run(...args: unknown[]): unknown } }): void {
	try {
		const exists = database
			.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = '_host_kv'`)
			.get();
		if (!exists) return;
		const row = database
			.prepare(`SELECT value_json FROM _host_kv WHERE key = 'cache:sektor:brief:generation'`)
			.get() as { value_json?: string } | undefined;
		const next = (row?.value_json ? Number(JSON.parse(row.value_json)) : 0) + 1;
		database
			.prepare(`INSERT INTO _host_kv (key, value_json) VALUES ('cache:sektor:brief:generation', ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`)
			.run(JSON.stringify(String(next)));
	} catch {
		// _host_kv is optional outside ContractHost; sektor_meta still tracks freshness.
	}
}

function parseJsonResponse(text: string): Record<string, unknown> | null {
	try {
		const parsed = JSON.parse(text) as unknown;
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

async function uploadRemoteFile(
	siteUrl: string,
	token: string,
	file: ScannedFile,
	bytes: Uint8Array,
	dims: ImageDimensions | null,
): Promise<{ kind: "ok"; id: string; url: string; deduplicated: boolean; storageKey: string } | { kind: "skip_mime"; detail: string }> {
	const mimeType = MIME_BY_EXT[file.ext] ?? "application/octet-stream";
	const form = new FormData();
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	form.append("file", new Blob([copy.buffer], { type: mimeType }), basename(file.absPath));
	form.append("deduplicate", "true");
	if (dims) {
		form.append("width", String(dims.width));
		form.append("height", String(dims.height));
	}

	const response = await fetch(new URL("/_emdash/api/media", siteUrl), {
		method: "POST",
		headers: {
			authorization: `Bearer ${token}`,
			"x-emdash-request": "1",
		},
		body: form,
	});

	const rawText = await response.text();
	const raw = parseJsonResponse(rawText) as {
		success?: boolean;
		data?: { item?: { id: string; url?: string; storageKey?: string }; deduplicated?: boolean };
		error?: { code?: string; message?: string };
	} | null;

	// EmDash 1.8.0 GLOBAL_UPLOAD_ALLOWLIST excludes image/svg+xml — skip gracefully instead of aborting raster ingest.
	if (!response.ok && raw?.error?.code === "INVALID_TYPE" && file.ext === ".svg") {
		return {
			kind: "skip_mime",
			detail: `Remote EmDash Media allowlist rejected ${mimeType} (${raw.error.message ?? "File type not allowed"})`,
		};
	}

	if (!response.ok || !raw || raw.success === false || !raw.data?.item) {
		const code = raw?.error?.code ? `[${raw.error.code}] ` : "";
		const scopeHint = raw?.error?.code === "INSUFFICIENT_SCOPE" ? " (ensure token includes `admin` / media write scope)" : "";
		const msg = raw?.error?.message ?? `HTTP ${response.status} ${rawText.slice(0, 120)}`;
		throw new Error(`Upload failed for ${file.relFile}: ${code}${msg}${scopeHint}`);
	}
	const item = raw.data.item;
	const storageKey = item.storageKey ?? basename(item.url ?? item.id);
	const url = item.url ?? `/_emdash/api/media/file/${storageKey}`;
	const deduplicated = raw.data.deduplicated === true || response.status === 200;

	// Refresh sektor_media_index (ensures deduped items are indexed too); requires `admin` token scope.
	const idxRes = await fetch(new URL("/_emdash/api/plugins/sektor/sync_media_index", siteUrl), {
		method: "POST",
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
			"x-emdash-request": "1",
		},
		body: JSON.stringify({
			id: item.id,
			filename: basename(file.absPath),
			mimeType,
			url,
			width: dims?.width ?? null,
			height: dims?.height ?? null,
			r2Key: storageKey,
		}),
	});
	if (idxRes.status !== 404) {
		const idxText = await idxRes.text();
		const idxJson = parseJsonResponse(idxText);
		const inner = (idxJson?.success === true && idxJson.data && typeof idxJson.data === "object"
			? (idxJson.data as Record<string, unknown>)
			: idxJson) as Record<string, unknown> | null;
		if (!idxRes.ok || idxJson?.success === false || inner?.ok === false) {
			const errCode = String((idxJson?.error as { code?: string } | undefined)?.code ?? inner?.code ?? `HTTP_${idxRes.status}`);
			const errMsg = String((idxJson?.error as { message?: string } | undefined)?.message ?? inner?.message ?? idxText.slice(0, 120));
			const scopeHint = errCode === "INSUFFICIENT_SCOPE" ? " (remote plugin routes require an API token with `admin` scope)" : "";
			throw new Error(`sync_media_index failed for ${file.relFile}: [${errCode}] ${errMsg}${scopeHint}`);
		}
	}

	return { kind: "ok", id: item.id, url, deduplicated, storageKey };
}

interface SeedPageEntry {
	id?: string;
	slug: string;
	status?: string;
	data?: Record<string, unknown>;
}

interface SeedDocument {
	content?: {
		pages?: SeedPageEntry[];
		[key: string]: unknown;
	};
	[key: string]: unknown;
}

function rewriteSeedFile(
	root: string,
	pathToMediaMap: Record<string, MediaPathTarget>,
	dryRun: boolean,
): Array<MediaPathRewrite & { target: string; slug: string }> {
	const seedPath = join(root, "seed", "seed.json");
	if (!existsSync(seedPath)) return [];
	const seedDoc = JSON.parse(readFileSync(seedPath, "utf8")) as SeedDocument;
	const pages = seedDoc.content?.pages;
	if (!Array.isArray(pages)) return [];

	const rewritten: Array<MediaPathRewrite & { target: string; slug: string }> = [];
	let changed = false;

	for (const page of pages) {
		const sections = page.data?.sections;
		if (!Array.isArray(sections)) continue;
		const res = rewriteMediaPathsInSections(sections as Section[], pathToMediaMap);
		if (res.rewrittenRefs.length > 0) {
			changed = true;
			page.data = { ...page.data, sections: res.sections };
			for (const ref of res.rewrittenRefs) {
				rewritten.push({ ...ref, target: "seed/seed.json", slug: page.slug });
			}
		}
	}

	if (changed && !dryRun) {
		writeFileSync(seedPath, `${JSON.stringify(seedDoc, null, 2)}\n`);
	}
	return rewritten;
}

export async function runMediaIngest(options: MediaIngestOptions): Promise<MediaIngestReport> {
	const root = resolve(options.root);
	const scanDir = resolve(root, options.dir);
	const maxMb = options.maxMb ?? 10;
	const dryRun = options.dryRun === true;
	const mode: "remote" | "local" = options.url ? "remote" : "local";

	const report: MediaIngestReport = {
		ok: false,
		mode,
		dir: scanDir,
		dryRun,
		uploaded: 0,
		deduplicated: 0,
		skipped: [],
		rewrittenRefs: [],
		items: [],
		errors: [],
	};

	if (!Number.isFinite(maxMb) || maxMb <= 0) {
		report.errors.push("--max-mb must be a positive number");
		return report;
	}
	if (!existsSync(scanDir)) {
		report.errors.push(`Directory does not exist: ${scanDir}`);
		return report;
	}
	try {
		if (!statSync(scanDir).isDirectory()) {
			report.errors.push(`Path is not a directory: ${scanDir}`);
			return report;
		}
	} catch (error) {
		report.errors.push(`Cannot inspect directory ${scanDir}: ${errorMessage(error)}`);
		return report;
	}

	let files: ScannedFile[];
	let skipped: MediaSkippedItem[];
	try {
		const scanned = scanDirectory(root, scanDir, maxMb * 1024 * 1024, options.includeMeta === true);
		files = scanned.files;
		skipped = scanned.skipped;
	} catch (error) {
		report.errors.push(`Failed to scan directory ${scanDir}: ${errorMessage(error)}`);
		return report;
	}
	report.skipped = skipped;

	const token = options.token ?? process.env.SEKTOR_TOKEN;
	if (mode === "remote" && !token) {
		report.errors.push("Remote media ingest requires --token or SEKTOR_TOKEN (with `admin` scope for plugin index sync)");
		return report;
	}

	const pathToMediaMap: Record<string, MediaPathTarget> = {};
	const hashSeenInRun = new Map<string, { id: string; url: string }>();

	if (mode === "remote") {
		try {
			for (const file of files) {
				const bytes = new Uint8Array(readFileSync(file.absPath));
				const sha256 = await computeAssetHash(bytes);
				const dims = parseImageDimensions(bytes, file.ext);

				const prior = hashSeenInRun.get(sha256);
				if (prior) {
					report.deduplicated++;
					report.items.push({
						file: file.relFile,
						publicPath: file.publicPath,
						status: "deduplicated",
						mediaId: prior.id,
						url: prior.url,
						sha256,
						bytes: bytes.byteLength,
						dimensions: dims,
					});
					pathToMediaMap[file.publicPath] = { id: prior.id, url: prior.url };
					continue;
				}

				if (dryRun) {
					if (file.ext === ".svg") {
						report.skipped.push({
							file: file.relFile,
							reason: "unsupported_remote_mime",
							detail: "EmDash 1.8.0 remote upload allowlist excludes image/svg+xml",
						});
						continue;
					}
					const previewId = `dry_${sha256.slice(0, 12)}`;
					const previewUrl = `/_emdash/api/media/file/${sha256.slice(0, 16)}${file.ext}`;
					hashSeenInRun.set(sha256, { id: previewId, url: previewUrl });
					report.uploaded++;
					report.items.push({
						file: file.relFile,
						publicPath: file.publicPath,
						status: "uploaded",
						mediaId: previewId,
						url: previewUrl,
						sha256,
						bytes: bytes.byteLength,
						dimensions: dims,
					});
					pathToMediaMap[file.publicPath] = { id: previewId, url: previewUrl };
					continue;
				}

				const uploaded = await uploadRemoteFile(options.url!, token!, file, bytes, dims);
				if (uploaded.kind === "skip_mime") {
					report.skipped.push({ file: file.relFile, reason: "unsupported_remote_mime", detail: uploaded.detail });
					continue;
				}
				hashSeenInRun.set(sha256, { id: uploaded.id, url: uploaded.url });
				if (uploaded.deduplicated) report.deduplicated++;
				else report.uploaded++;
				report.items.push({
					file: file.relFile,
					publicPath: file.publicPath,
					status: uploaded.deduplicated ? "deduplicated" : "uploaded",
					mediaId: uploaded.id,
					url: uploaded.url,
					sha256,
					bytes: bytes.byteLength,
					dimensions: dims,
				});
				pathToMediaMap[file.publicPath] = { id: uploaded.id, url: uploaded.url };
			}
		} catch (error) {
			report.errors.push(errorMessage(error));
			return report;
		}
	} else {
		const dbPath = options.db ? resolve(root, options.db) : resolveDefaultSqlitePath(root);
		const mediaStoreDir = resolveLocalUploadsDir(root);
		if (!dryRun) mkdirSync(resolve(dbPath, ".."), { recursive: true });
		const shouldOpenDb = !dryRun || existsSync(dbPath);
		const { openNodeSqlite } = await import("@sektor/plugin/sql/node");
		const handle = shouldOpenDb ? openNodeSqlite(dbPath) : null;

		try {
			const repo = handle ? new SektorRepository(handle.driver) : null;
			if (handle && repo) {
				await repo.init();
				if (!dryRun) ensureLocalMediaTable(handle.database);
			}

			const nowIso = new Date().toISOString();
			let dbMutated = false;

			for (const file of files) {
				const bytes = new Uint8Array(readFileSync(file.absPath));
				const sha256 = await computeAssetHash(bytes);
				// EmDash 1.8.0 computes `media.content_hash` as `sha1:<40-hex>`
				const emdashSha1 = `sha1:${createHash("sha1").update(bytes).digest("hex")}`;
				const dims = parseImageDimensions(bytes, file.ext);
				const mimeType = MIME_BY_EXT[file.ext] ?? "application/octet-stream";

				let existing = hashSeenInRun.get(sha256);

				if (!existing && handle) {
					const byIdx = handle.database
						.prepare(`SELECT media_id, url FROM sektor_media_index WHERE r2_key = ? LIMIT 1`)
						.get(`sha256:${sha256}`) as { media_id?: string; url?: string } | undefined;
					if (byIdx?.media_id && byIdx.url) {
						existing = { id: byIdx.media_id, url: byIdx.url };
					} else {
						const hasMediaTable = handle.database
							.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'media'`)
							.get();
						if (hasMediaTable) {
							const byMedia = handle.database
								.prepare(`SELECT id, storage_key FROM media WHERE content_hash IN (?, ?) LIMIT 1`)
								.get(emdashSha1, sha256) as { id?: string; storage_key?: string } | undefined;
							if (byMedia?.id && byMedia.storage_key) {
								existing = { id: byMedia.id, url: `/_emdash/api/media/file/${byMedia.storage_key}` };
								// Backfill sektor_media_index if EmDash uploaded it earlier without Sektor indexing it
								if (!dryRun && repo) {
									const row = mediaIndexRow(
										{
											id: byMedia.id,
											filename: basename(file.absPath),
											mimeType,
											url: existing.url,
											width: dims?.width ?? null,
											height: dims?.height ?? null,
										},
										nowIso,
									);
									row.r2Key = `sha256:${sha256}`;
									await repo.upsertMedia(row);
									dbMutated = true;
								}
							}
						}
					}
				}

				if (existing) {
					hashSeenInRun.set(sha256, existing);
					report.deduplicated++;
					report.items.push({
						file: file.relFile,
						publicPath: file.publicPath,
						status: "deduplicated",
						mediaId: existing.id,
						url: existing.url,
						sha256,
						bytes: bytes.byteLength,
						dimensions: dims,
					});
					pathToMediaMap[file.publicPath] = { id: existing.id, url: existing.url };
					continue;
				}

				const mediaId = createId("med");
				const storageKey = `${sha256.slice(0, 16)}-${basename(file.absPath).replace(/[^a-zA-Z0-9._-]/g, "_")}`;
				const mediaUrl = `/_emdash/api/media/file/${storageKey}`;
				hashSeenInRun.set(sha256, { id: mediaId, url: mediaUrl });

				if (!dryRun && handle && repo) {
					mkdirSync(mediaStoreDir, { recursive: true });
					copyFileSync(file.absPath, join(mediaStoreDir, storageKey));
					handle.database
						.prepare(
							`INSERT INTO media (id, filename, mime_type, size, width, height, alt, caption, storage_key, status, content_hash, created_at)
							 VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, 'ready', ?, ?)`,
						)
						.run(
							mediaId,
							basename(file.absPath),
							mimeType,
							bytes.byteLength,
							dims?.width ?? null,
							dims?.height ?? null,
							storageKey,
							emdashSha1,
							nowIso,
						);

					const row = mediaIndexRow(
						{
							id: mediaId,
							filename: basename(file.absPath),
							mimeType,
							url: mediaUrl,
							width: dims?.width ?? null,
							height: dims?.height ?? null,
						},
						nowIso,
					);
					row.r2Key = `sha256:${sha256}`;
					await repo.upsertMedia(row);
					dbMutated = true;
				}

				report.uploaded++;
				report.items.push({
					file: file.relFile,
					publicPath: file.publicPath,
					status: "uploaded",
					mediaId,
					url: mediaUrl,
					sha256,
					bytes: bytes.byteLength,
					dimensions: dims,
				});
				pathToMediaMap[file.publicPath] = { id: mediaId, url: mediaUrl };
			}

			// Optional --rewrite-public against local SQLite ec_pages (schema-aware, skips soft-deleted rows)
			if (options.rewritePublic && handle && repo && Object.keys(pathToMediaMap).length > 0) {
				const hasEcPages = handle.database
					.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ec_pages'`)
					.get();
				if (hasEcPages) {
					const hasRevisions = Boolean(
						handle.database
							.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'revisions'`)
							.get(),
					);
					const cols = new Set(
						(handle.database.prepare(`PRAGMA table_info(ec_pages)`).all() as Array<{ name: string }>).map((c) => c.name),
					);
					if (cols.has("sections")) {
						const selectCols = ["id", "slug", "status", "title", "sections"];
						if (cols.has("excerpt")) selectCols.push("excerpt");
						if (cols.has("live_revision_id")) selectCols.push("live_revision_id");
						if (cols.has("draft_revision_id")) selectCols.push("draft_revision_id");
						const whereClause = cols.has("deleted_at") ? "WHERE deleted_at IS NULL" : "";
						const rows = handle.database
							.prepare(`SELECT ${selectCols.join(", ")} FROM ec_pages ${whereClause}`)
							.all() as Array<{
							id: string;
							slug: string;
							status: string;
							title: string;
							excerpt?: string | null;
							live_revision_id?: string | null;
							draft_revision_id?: string | null;
							sections: string;
						}>;
						for (const row of rows) {
							let latestSections: Section[] | null = null;
							let parsedSections: Section[] = [];
							try {
								const rawParsed = JSON.parse(row.sections || "[]") as unknown;
								if (Array.isArray(rawParsed)) parsedSections = rawParsed as Section[];
							} catch {
								parsedSections = [];
							}

							const rewritten = rewriteMediaPathsInSections(parsedSections, pathToMediaMap);
							if (rewritten.rewrittenRefs.length > 0) {
								latestSections = rewritten.sections;
								for (const ref of rewritten.rewrittenRefs) {
									report.rewrittenRefs.push({ ...ref, target: "sqlite:ec_pages", slug: row.slug });
								}
								if (!dryRun) {
									const updateParts = ["sections = ?", "updated_at = ?"];
									if (cols.has("version")) updateParts.push("version = COALESCE(version, 1) + 1");
									// Clear live_revision_id only if revisions table isn't available to rewrite in place
									if (cols.has("live_revision_id") && !hasRevisions) updateParts.push("live_revision_id = NULL");
									handle.database
										.prepare(`UPDATE ec_pages SET ${updateParts.join(", ")} WHERE id = ?`)
										.run(JSON.stringify(rewritten.sections), nowIso, row.id);
									dbMutated = true;
								}
							}

							// Also rewrite any referenced live/draft revisions so EmDash liveData()/draftData() serve updated media URLs
							if (hasRevisions) {
								const revIds = [...new Set([row.live_revision_id, row.draft_revision_id].filter((id): id is string => Boolean(id)))];
								for (const revId of revIds) {
									const revRow = handle.database
										.prepare(`SELECT data FROM revisions WHERE id = ? LIMIT 1`)
										.get(revId) as { data?: string } | undefined;
									if (!revRow?.data) continue;
									try {
										const revData = JSON.parse(revRow.data) as Record<string, unknown>;
										if (!Array.isArray(revData.sections)) continue;
										const revRewritten = rewriteMediaPathsInSections(revData.sections as Section[], pathToMediaMap);
										if (revRewritten.rewrittenRefs.length > 0) {
											latestSections = revRewritten.sections;
											for (const ref of revRewritten.rewrittenRefs) {
												report.rewrittenRefs.push({ ...ref, target: `sqlite:revisions:${revId}`, slug: row.slug });
											}
											if (!dryRun) {
												revData.sections = revRewritten.sections;
												handle.database
													.prepare(`UPDATE revisions SET data = ? WHERE id = ?`)
													.run(JSON.stringify(revData), revId);
												dbMutated = true;
											}
										}
									} catch {
										// Skip malformed revision JSON
									}
								}
							}

							if (latestSections && !dryRun) {
								await repo.upsertSlugIndex({
									collection: "pages",
									slug: row.slug,
									entryId: row.id,
									status: row.status,
									title: row.title ?? "",
									description: row.excerpt ?? null,
									updatedAt: nowIso,
								});
								const factRefs = buildFactDependencyIndex([
									{ collection: "pages", entryId: row.id, slug: row.slug, sections: latestSections },
								]);
								await repo.replaceFactRefs("pages", row.id, factRefs);
							}
						}
					}
				}
			}

			if (dbMutated && handle && repo) {
				await repo.setMeta("media_ingested_at", nowIso);
				bumpLocalKvGeneration(handle.database);
			}
		} catch (error) {
			report.errors.push(errorMessage(error));
			return report;
		} finally {
			handle?.close();
		}
	}

	if (options.rewritePublic && Object.keys(pathToMediaMap).length > 0) {
		try {
			const seedRewrites = rewriteSeedFile(root, pathToMediaMap, dryRun);
			report.rewrittenRefs.push(...seedRewrites);
		} catch (error) {
			report.errors.push(`seed.json rewrite failed: ${errorMessage(error)}`);
			return report;
		}
	}

	report.ok = report.errors.length === 0;
	return report;
}

export function formatMediaIngestReport(report: MediaIngestReport): string {
	const lines = [
		`media ingest (${report.mode}${report.dryRun ? ", dry-run" : ""}) — ${report.dir}`,
		`uploaded: ${report.uploaded} · deduplicated: ${report.deduplicated} · skipped: ${report.skipped.length} · rewrittenRefs: ${report.rewrittenRefs.length}`,
	];
	for (const item of report.items) {
		const dimText = item.dimensions ? `${item.dimensions.width}x${item.dimensions.height} (${item.dimensions.aspectRatio})` : "dim?";
		lines.push(`  [${item.status}] ${item.publicPath} -> ${item.url} (${dimText})`);
	}
	for (const skip of report.skipped) {
		lines.push(`  [skipped:${skip.reason}] ${skip.file} — ${skip.detail}`);
	}
	for (const ref of report.rewrittenRefs) {
		lines.push(`  [rewrite] ${ref.target}#${ref.slug}:${ref.sectionId}${ref.propPath} ${ref.from} -> ${ref.to}`);
	}
	for (const err of report.errors) lines.push(`error: ${err}`);
	lines.push(report.ok ? "sektor media ingest: OK" : "sektor media ingest: FAILED");
	return lines.join("\n");
}
