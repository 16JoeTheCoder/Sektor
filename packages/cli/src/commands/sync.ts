/**
 * `sektor sync <push|pull> [--db <sqlitePath>] [--url <siteUrl>] [--token <bearer>]
 *   [--dry-run] [--force] [--json]`
 *
 * Reconciles D1/SQLite pages and `sektor_theme_state` (plus standalone facts when `.cms-brain/`
 * is absent) against local `seed/seed.json` (+ `.sektor/theme.json`).
 * When `.cms-brain/` exists, `runBrainSync()` is the single authoritative owner of `.cms-brain/`
 * (including `facts.snapshot.json`, tombstones, and `src/facts.schema.ts` validation), pre-checked
 * BEFORE any writes so failures are atomic and `--dry-run` reports planned brain changes/conflicts too.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import {
	buildFactDependencyIndex,
	canonicalJson,
	computeSyncPlan,
	createId,
	errorMessage,
	sortKeysDeep,
	type FactValue,
	type Pass4SyncConflict,
	type Pass4SyncDirection,
	type Section,
	type SyncAction,
	type SyncBaseHashes,
	type SyncPageRecord,
	type SyncThemeRecord,
} from "@sektor/core";
import { SektorRepository } from "@sektor/plugin";
import { BrainSnapshotSchema, exportBrain, planBrainSync } from "@sektor/plugin/brain";

import { resolveDefaultSqlitePath } from "../lib/astro-paths.js";
import { readBrainDir, runBrainSync, validateFactsRecord, type BrainSyncReport } from "./brain.js";

export interface SyncCommandOptions {
	root: string;
	direction: Pass4SyncDirection;
	db?: string;
	url?: string;
	token?: string;
	dryRun?: boolean;
	force?: boolean;
}

export interface SyncCommandReport {
	ok: boolean;
	direction: Pass4SyncDirection;
	mode: "local" | "remote";
	target: string;
	dryRun: boolean;
	actions: SyncAction[];
	conflicts: Pass4SyncConflict[];
	summary: {
		create: number;
		update: number;
		unchanged: number;
		conflicts: number;
	};
	brain: BrainSyncReport | null;
	filesWritten: string[];
	warnings: string[];
	errors: string[];
}

interface RawSeedPage {
	id?: string;
	slug: string;
	status?: string;
	data?: Record<string, unknown>;
}

interface RawSeedFile {
	$schema?: string;
	version?: string;
	meta?: Record<string, unknown>;
	settings?: Record<string, unknown>;
	collections?: unknown[];
	menus?: unknown;
	media?: unknown;
	content?: {
		pages?: RawSeedPage[];
		[key: string]: unknown;
	};
	[key: string]: unknown;
}

interface RemoteSnapshot {
	pages: SyncPageRecord[];
	facts: Record<string, FactValue>;
	theme: SyncThemeRecord | null;
}

interface RemoteApplyResponse {
	ok: boolean;
	pagesCreated?: number;
	pagesUpdated?: number;
	pagesPublished?: number;
	factsUpdated?: number;
	themeUpdated?: boolean;
	publishBlockedSlugs?: string[];
	warnings?: string[];
}

const SYNC_STATE_REL = ".sektor/sync-state.json";
const THEME_FILE_REL = ".sektor/theme.json";
const STANDALONE_FACTS_REL = ".sektor/facts.json";
const SEED_FILE_REL = "seed/seed.json";

function readJsonIfExists<T>(path: string, fallback: T): T {
	if (!existsSync(path)) return fallback;
	return JSON.parse(readFileSync(path, "utf8")) as T;
}

function readLocalPages(seedPath: string): { rawSeed: RawSeedFile; pages: SyncPageRecord[]; rawPageBySlug: Map<string, RawSeedPage> } {
	const rawSeed = readJsonIfExists<RawSeedFile>(seedPath, {
		$schema: "https://emdashcms.com/seed.schema.json",
		version: "1",
		content: { pages: [] },
	});
	const rawPages = Array.isArray(rawSeed.content?.pages) ? rawSeed.content.pages : [];
	const rawPageBySlug = new Map<string, RawSeedPage>();
	const pages: SyncPageRecord[] = rawPages.map((entry) => {
		rawPageBySlug.set(entry.slug, entry);
		const data = entry.data ?? {};
		const excerpt = typeof data.excerpt === "string" ? data.excerpt : undefined;
		const ogImage = typeof data.og_image === "string" ? data.og_image : undefined;
		const extra: Record<string, unknown> = {};
		for (const [key, val] of Object.entries(data)) {
			if (key !== "title" && key !== "excerpt" && key !== "og_image" && key !== "sections") {
				extra[key] = val;
			}
		}
		return {
			...(entry.id ? { id: entry.id } : {}),
			slug: entry.slug,
			status: entry.status ?? "draft",
			title: typeof data.title === "string" ? data.title : "",
			...(excerpt !== undefined ? { excerpt } : {}),
			...(ogImage !== undefined ? { ogImage } : {}),
			sections: Array.isArray(data.sections) ? (data.sections as Section[]) : [],
			...(Object.keys(extra).length > 0 ? { extra } : {}),
		};
	});
	return { rawSeed, pages, rawPageBySlug };
}

/**
 * Serializes `seed/seed.json` preserving EmDash's exact top-level key order and
 * leaving untouched pages' raw structure verbatim so Git diffs remain minimal.
 */
function serializeSeedFile(
	rawSeed: RawSeedFile,
	pages: readonly SyncPageRecord[],
	mutatedSlugs: ReadonlySet<string>,
	rawPageBySlug: ReadonlyMap<string, RawSeedPage>,
): string {
	const topOrder = ["$schema", "version", "meta", "settings", "collections", "menus", "media", "content"];
	const ordered: Record<string, unknown> = {};

	const sortedPages = [...pages].sort((a, b) => a.slug.localeCompare(b.slug));
	const formattedPages: RawSeedPage[] = sortedPages.map((page) => {
		const original = rawPageBySlug.get(page.slug);
		if (original && !mutatedSlugs.has(page.slug)) {
			return original;
		}
		const data: Record<string, unknown> = {
			title: page.title,
			...(page.excerpt !== undefined ? { excerpt: page.excerpt } : {}),
			...(page.ogImage !== undefined ? { og_image: page.ogImage } : {}),
			...(page.extra ? (sortKeysDeep(page.extra) as Record<string, unknown>) : {}),
			sections: page.sections.map((section) => sortKeysDeep(section)),
		};
		return {
			id: original?.id ?? page.id ?? page.slug,
			slug: page.slug,
			status: page.status,
			data,
		};
	});

	const nextContent: Record<string, unknown> = {
		...(rawSeed.content ?? {}),
		pages: formattedPages,
	};

	for (const key of topOrder) {
		if (key === "content") {
			ordered.content = nextContent;
		} else if (Object.hasOwn(rawSeed, key) && rawSeed[key] !== undefined) {
			ordered[key] = rawSeed[key];
		}
	}
	for (const key of Object.keys(rawSeed).sort()) {
		if (!Object.hasOwn(ordered, key) && rawSeed[key] !== undefined) {
			ordered[key] = rawSeed[key];
		}
	}
	return `${JSON.stringify(ordered, null, 2)}\n`;
}

function ensureLocalPagesTable(database: { exec(sql: string): void }): void {
	database.exec(`
		CREATE TABLE IF NOT EXISTS ec_pages (
			id TEXT PRIMARY KEY,
			slug TEXT UNIQUE NOT NULL,
			status TEXT NOT NULL DEFAULT 'draft',
			title TEXT NOT NULL DEFAULT '',
			excerpt TEXT,
			og_image TEXT,
			sections TEXT NOT NULL DEFAULT '[]',
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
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
		// Optional outside ContractHost
	}
}

function tableColumns(database: { prepare(sql: string): { all(): unknown[] } }, table: string): Set<string> {
	const rows = database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
	return new Set(rows.map((r) => r.name));
}

async function readLocalDbSnapshot(dbPath: string): Promise<RemoteSnapshot> {
	const { openNodeSqlite } = await import("@sektor/plugin/sql/node");
	const handle = openNodeSqlite(dbPath);
	try {
		const repo = new SektorRepository(handle.driver);
		await repo.init();

		const pages: SyncPageRecord[] = [];
		const hasEcPages = handle.database
			.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ec_pages'`)
			.get();
		const hasRevisions = handle.database
			.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'revisions'`)
			.get();

		if (hasEcPages) {
			const cols = tableColumns(handle.database, "ec_pages");
			const selectCols = ["id", "slug", "status", "title", "sections"];
			if (cols.has("excerpt")) selectCols.push("excerpt");
			if (cols.has("og_image")) selectCols.push("og_image");
			if (cols.has("draft_revision_id")) selectCols.push("draft_revision_id");
			const whereClause = cols.has("deleted_at") ? "WHERE deleted_at IS NULL" : "";

			const rows = handle.database
				.prepare(`SELECT ${selectCols.join(", ")} FROM ec_pages ${whereClause} ORDER BY slug ASC`)
				.all() as Array<{
				id: string;
				slug: string;
				status: string;
				title: string;
				excerpt?: string | null;
				og_image?: string | null;
				draft_revision_id?: string | null;
				sections: string;
			}>;

			for (const row of rows) {
				let title = row.title ?? "";
				let excerpt = row.excerpt ?? undefined;
				let ogImage = row.og_image ?? undefined;
				let rawSections: unknown = row.sections;

				if (row.draft_revision_id && hasRevisions) {
					const revRow = handle.database
						.prepare(`SELECT data FROM revisions WHERE id = ? LIMIT 1`)
						.get(row.draft_revision_id) as { data?: string } | undefined;
					if (revRow?.data) {
						try {
							const revData = JSON.parse(revRow.data) as Record<string, unknown>;
							if (typeof revData.title === "string") title = revData.title;
							if (typeof revData.excerpt === "string") excerpt = revData.excerpt;
							if (typeof revData.og_image === "string") ogImage = revData.og_image;
							if (revData.sections !== undefined) rawSections = revData.sections;
						} catch {
							// Keep row fields if revision JSON malformed
						}
					}
				}

				let sections: Section[] = [];
				if (Array.isArray(rawSections)) {
					sections = rawSections as Section[];
				} else if (typeof rawSections === "string") {
					try {
						const parsed = JSON.parse(rawSections || "[]") as unknown;
						if (Array.isArray(parsed)) sections = parsed as Section[];
					} catch {
						sections = [];
					}
				}

				pages.push({
					id: row.id,
					slug: row.slug,
					status: row.status,
					title,
					...(excerpt !== undefined && excerpt !== null ? { excerpt } : {}),
					...(ogImage !== undefined && ogImage !== null ? { ogImage } : {}),
					sections,
				});
			}
		}

		const facts = await repo.getFacts();
		const themeRow = handle.database
			.prepare(`SELECT preset_id, tokens_json FROM sektor_theme_state WHERE id = 'active' LIMIT 1`)
			.get() as { preset_id?: string; tokens_json?: string } | undefined;
		let theme: SyncThemeRecord | null = null;
		if (themeRow?.preset_id) {
			let tokens: Record<string, string> = {};
			try {
				tokens = JSON.parse(themeRow.tokens_json ?? "{}") as Record<string, string>;
			} catch {
				tokens = {};
			}
			theme = { presetId: themeRow.preset_id, tokens };
		}
		return { pages, facts, theme };
	} finally {
		handle.close();
	}
}

async function applyLocalDbPush(
	dbPath: string,
	pagesToWrite: readonly SyncPageRecord[],
	factsToWrite: Readonly<Record<string, FactValue>>,
	themeToWrite: SyncThemeRecord | null,
): Promise<void> {
	mkdirSync(resolve(dbPath, ".."), { recursive: true });
	const { openNodeSqlite } = await import("@sektor/plugin/sql/node");
	const handle = openNodeSqlite(dbPath);
	try {
		const repo = new SektorRepository(handle.driver);
		await repo.init();
		ensureLocalPagesTable(handle.database);
		const cols = tableColumns(handle.database, "ec_pages");
		const nowIso = new Date().toISOString();

		for (const page of pagesToWrite) {
			const whereAlive = cols.has("deleted_at") ? " AND deleted_at IS NULL" : "";
			const existing = handle.database
				.prepare(`SELECT id FROM ec_pages WHERE slug = ?${whereAlive} LIMIT 1`)
				.get(page.slug) as { id?: string } | undefined;
			const entryId = existing?.id ?? page.id ?? createId("page");

			if (existing?.id) {
				const setClauses = ["status = ?", "title = ?", "sections = ?", "updated_at = ?"];
				const params: Array<string | number | null> = [
					page.status,
					page.title,
					JSON.stringify(page.sections),
					nowIso,
				];
				if (cols.has("excerpt")) {
					setClauses.push("excerpt = ?");
					params.push(page.excerpt ?? null);
				}
				if (cols.has("og_image")) {
					setClauses.push("og_image = ?");
					params.push(page.ogImage ?? null);
				}
				if (cols.has("version")) {
					setClauses.push("version = COALESCE(version, 1) + 1");
				}
				if (cols.has("published_at") && page.status === "published") {
					setClauses.push("published_at = COALESCE(published_at, ?)");
					params.push(nowIso);
				}
				// Clear both draft_revision_id AND live_revision_id so EmDash liveData()/draftData() read fresh ec_pages columns
				if (cols.has("draft_revision_id")) {
					setClauses.push("draft_revision_id = NULL");
				}
				if (cols.has("live_revision_id")) {
					setClauses.push("live_revision_id = NULL");
				}
				params.push(entryId);
				handle.database.prepare(`UPDATE ec_pages SET ${setClauses.join(", ")} WHERE id = ?`).run(...params);
			} else {
				const insertCols = ["id", "slug", "status", "title", "sections", "created_at", "updated_at"];
				const params: Array<string | number | null> = [
					entryId,
					page.slug,
					page.status,
					page.title,
					JSON.stringify(page.sections),
					nowIso,
					nowIso,
				];
				if (cols.has("excerpt")) {
					insertCols.push("excerpt");
					params.push(page.excerpt ?? null);
				}
				if (cols.has("og_image")) {
					insertCols.push("og_image");
					params.push(page.ogImage ?? null);
				}
				if (cols.has("version")) {
					insertCols.push("version");
					params.push(1);
				}
				if (cols.has("locale")) {
					insertCols.push("locale");
					params.push("en");
				}
				if (cols.has("translation_group")) {
					insertCols.push("translation_group");
					params.push(entryId);
				}
				if (cols.has("published_at") && page.status === "published") {
					insertCols.push("published_at");
					params.push(nowIso);
				}
				const placeholders = insertCols.map(() => "?").join(", ");
				handle.database
					.prepare(`INSERT INTO ec_pages (${insertCols.join(", ")}) VALUES (${placeholders})`)
					.run(...params);
			}

			// Explicitly refresh sektor_slug_index & sektor_facts_refs on every SQL write
			await repo.upsertSlugIndex({
				collection: "pages",
				slug: page.slug,
				entryId,
				status: page.status,
				title: page.title,
				description: page.excerpt ?? null,
				updatedAt: nowIso,
			});
			const factRefs = buildFactDependencyIndex([
				{ collection: "pages", entryId, slug: page.slug, sections: page.sections },
			]);
			await repo.replaceFactRefs("pages", entryId, factRefs);
		}

		for (const [key, value] of Object.entries(factsToWrite)) {
			await repo.setFact(key, value, "sektor-sync", nowIso);
		}

		if (themeToWrite) {
			handle.database
				.prepare(
					`INSERT INTO sektor_theme_state (id, preset_id, tokens_json, updated_by, updated_at)
					 VALUES ('active', ?, ?, 'sektor-sync', ?)
					 ON CONFLICT(id) DO UPDATE SET preset_id = excluded.preset_id, tokens_json = excluded.tokens_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
				)
				.run(themeToWrite.presetId, JSON.stringify(themeToWrite.tokens), nowIso);
		}

		await repo.setMeta("slug_index_built", nowIso);
		await repo.setMeta("fact_refs_indexed", nowIso);
		await repo.setMeta("last_sync_push", nowIso);
		bumpLocalKvGeneration(handle.database);
	} finally {
		handle.close();
	}
}

async function callRemotePluginRoute<T>(url: string, token: string, route: string, body: unknown): Promise<T> {
	const response = await fetch(new URL(`/_emdash/api/plugins/sektor/${route}`, url), {
		method: "POST",
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
			"x-emdash-request": "1",
		},
		body: JSON.stringify(body),
	});
	const rawText = await response.text();
	let raw: Record<string, unknown>;
	try {
		const parsed = JSON.parse(rawText) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			throw new Error(`HTTP ${response.status} non-object JSON`);
		}
		raw = parsed as Record<string, unknown>;
	} catch {
		throw new Error(`${route} failed: HTTP ${response.status} ${rawText.slice(0, 160)}`);
	}
	if (!response.ok || raw.success === false) {
		const errObj = raw.error as { code?: string; message?: string } | undefined;
		const code = errObj?.code ? `[${errObj.code}] ` : "";
		const scopeHint = errObj?.code === "INSUFFICIENT_SCOPE" ? " (remote plugin routes require an API token with `admin` scope)" : "";
		throw new Error(`${route} failed: ${code}${errObj?.message ?? `HTTP ${response.status}`}${scopeHint}`);
	}
	const payload = (raw.success === true && raw.data !== undefined ? raw.data : raw) as Record<string, unknown>;
	if (payload && typeof payload === "object" && payload.ok === false) {
		throw new Error(`${route} rejected: [${String(payload.code ?? "ERROR")}] ${String(payload.message ?? "operation failed")}`);
	}
	return payload as T;
}

async function precheckBrainPlan(
	root: string,
	direction: Pass4SyncDirection,
	mode: "local" | "remote",
	dbPath: string,
	url: string | undefined,
	token: string | undefined,
	force: boolean,
): Promise<{ preview: BrainSyncReport; errors: string[] }> {
	const brainDir = join(root, ".cms-brain");
	const targetLabel = mode === "remote" ? url! : `sqlite:${dbPath}`;
	const { snapshot: fileSnapshot, state } = readBrainDir(brainDir);
	let dbSnapshot;
	if (mode === "remote") {
		const res = await callRemotePluginRoute<{ ok: boolean; snapshot: unknown }>(url!, token!, "brain_export", {});
		dbSnapshot = BrainSnapshotSchema.parse(res.snapshot);
	} else if (existsSync(dbPath)) {
		const { openNodeSqlite } = await import("@sektor/plugin/sql/node");
		const handle = openNodeSqlite(dbPath);
		try {
			const repo = new SektorRepository(handle.driver);
			dbSnapshot = await exportBrain(repo);
		} finally {
			handle.close();
		}
	} else {
		dbSnapshot = BrainSnapshotSchema.parse({ decisions: [], playbooks: [], blueprints: [], facts: {}, tombstones: [] });
	}
	const brainPlan = planBrainSync(direction, fileSnapshot, dbSnapshot, state, force);
	const errors: string[] = [];
	for (const conflict of brainPlan.conflicts) {
		errors.push(`brain conflict (${conflict.kind}:${conflict.key}): ${conflict.reason}`);
	}
	// Validate facts against `src/facts.schema.ts` BEFORE any page/theme writes occur
	const factErrors = await validateFactsRecord(root, brainPlan.toDb.facts);
	for (const err of factErrors) errors.push(`brain ${err}`);

	const preview: BrainSyncReport = {
		ok: errors.length === 0,
		direction,
		target: targetLabel,
		changes: brainPlan.changes,
		filesWritten: [],
		conflicts: brainPlan.conflicts,
		errors,
	};
	return { preview, errors };
}

export async function runSync(options: SyncCommandOptions): Promise<SyncCommandReport> {
	const root = resolve(options.root);
	const dryRun = options.dryRun === true;
	const force = options.force === true;
	const mode: "local" | "remote" = options.url ? "remote" : "local";

	const report: SyncCommandReport = {
		ok: false,
		direction: options.direction,
		mode,
		target: "",
		dryRun,
		actions: [],
		conflicts: [],
		summary: { create: 0, update: 0, unchanged: 0, conflicts: 0 },
		brain: null,
		filesWritten: [],
		warnings: [],
		errors: [],
	};

	if (options.db && options.url) {
		report.errors.push("Pass either --db or --url, not both");
		return report;
	}

	const token = options.token ?? process.env.SEKTOR_TOKEN;
	if (mode === "remote" && !token) {
		report.errors.push("Remote sync requires --token or SEKTOR_TOKEN (with `admin` scope)");
		return report;
	}

	const dbPath = options.db ? resolve(root, options.db) : resolveDefaultSqlitePath(root);
	report.target = mode === "remote" ? options.url! : `sqlite:${dbPath}`;

	// Snapshot `.cms-brain/` existence once up front so pull never accidentally materializes `.cms-brain/`.
	const hasBrainDir = existsSync(join(root, ".cms-brain"));
	const seedPath = join(root, SEED_FILE_REL);
	const themePath = join(root, THEME_FILE_REL);
	const statePath = join(root, SYNC_STATE_REL);
	const standaloneFactsPath = join(root, STANDALONE_FACTS_REL);

	try {
		const { rawSeed, pages: localPages, rawPageBySlug } = readLocalPages(seedPath);
		const localFacts = hasBrainDir ? {} : readJsonIfExists<Record<string, FactValue>>(standaloneFactsPath, {});
		const localTheme = readJsonIfExists<SyncThemeRecord | null>(themePath, null);
		const base = readJsonIfExists<SyncBaseHashes | undefined>(statePath, undefined);

		const remote: RemoteSnapshot =
			mode === "remote"
				? (await callRemotePluginRoute<{ ok: boolean; snapshot: RemoteSnapshot }>(options.url!, token!, "sync_snapshot", {})).snapshot
				: existsSync(dbPath)
					? await readLocalDbSnapshot(dbPath)
					: { pages: [], facts: {}, theme: null };

		// When `.cms-brain/` exists, `runBrainSync` is the single authoritative owner of facts (no split-brain state).
		const plan = computeSyncPlan({
			localPages,
			remotePages: remote.pages,
			localFacts: hasBrainDir ? {} : localFacts,
			remoteFacts: hasBrainDir ? {} : remote.facts,
			localTheme,
			remoteTheme: remote.theme,
			direction: options.direction,
			...(base ? { base } : {}),
			force,
		});

		report.actions = plan.actions;
		report.conflicts = plan.conflicts;
		report.summary = plan.summary;

		// Pre-check `.cms-brain/` conflicts & `src/facts.schema.ts` validation BEFORE any writes (and during --dry-run).
		let brainErrors: string[] = [];
		if (hasBrainDir) {
			const brainPre = await precheckBrainPlan(root, options.direction, mode, dbPath, options.url, token, force);
			report.brain = brainPre.preview;
			brainErrors = brainPre.errors;
		} else if (options.direction === "push") {
			const standaloneToPush: Record<string, FactValue> = {};
			for (const action of plan.actions) {
				if (action.kind === "fact" && action.target === "remote" && Object.hasOwn(localFacts, action.key)) {
					standaloneToPush[action.key] = localFacts[action.key]!;
				}
			}
			const factErrs = await validateFactsRecord(root, standaloneToPush);
			brainErrors.push(...factErrs);
		}

		if (plan.conflicts.length > 0 || brainErrors.length > 0) {
			if (plan.conflicts.length > 0) {
				report.errors.push(
					`${plan.conflicts.length} sync conflict(s) detected; nothing was written. Re-run with --force to resolve in favor of ${options.direction === "push" ? "local" : "remote"}.`,
				);
			}
			report.errors.push(...brainErrors);
			return report;
		}

		if (dryRun) {
			report.ok = true;
			return report;
		}

		const nextBasePages: Record<string, string> = { ...plan.nextBase.pages };

		if (options.direction === "push") {
			const localPageBySlug = new Map(localPages.map((p) => [p.slug, p]));
			const pagesToWrite: SyncPageRecord[] = [];
			const factsToWrite: Record<string, FactValue> = {};
			let themeToWrite: SyncThemeRecord | null = null;

			for (const action of plan.actions) {
				if (action.target !== "remote") continue;
				if (action.kind === "page") {
					const page = localPageBySlug.get(action.key);
					if (page) pagesToWrite.push(page);
				} else if (!hasBrainDir && action.kind === "fact" && Object.hasOwn(localFacts, action.key)) {
					factsToWrite[action.key] = localFacts[action.key]!;
				} else if (action.kind === "theme" && localTheme) {
					themeToWrite = localTheme;
				}
			}

			if (pagesToWrite.length > 0 || Object.keys(factsToWrite).length > 0 || themeToWrite !== null) {
				if (mode === "remote") {
					const applyRes = await callRemotePluginRoute<RemoteApplyResponse>(options.url!, token!, "sync_apply", {
						pages: pagesToWrite,
						facts: factsToWrite,
						...(themeToWrite ? { theme: themeToWrite } : {}),
					});
					if (Array.isArray(applyRes.warnings) && applyRes.warnings.length > 0) {
						report.warnings.push(...applyRes.warnings);
					}
					// Do not record a blocked-publish slug as published in sync-state base hashes
					for (const blockedSlug of applyRes.publishBlockedSlugs ?? []) {
						if (base?.pages && Object.hasOwn(base.pages, blockedSlug)) {
							nextBasePages[blockedSlug] = base.pages[blockedSlug]!;
						} else {
							delete nextBasePages[blockedSlug];
						}
					}
				} else {
					await applyLocalDbPush(dbPath, pagesToWrite, factsToWrite, themeToWrite);
				}
			}
		} else {
			// direction === "pull"
			const mergedPages = new Map(localPages.map((p) => [p.slug, p]));
			const remotePageBySlug = new Map(remote.pages.map((p) => [p.slug, p]));
			const mutatedSlugs = new Set<string>();
			let seedChanged = false;
			let themeChanged = false;
			let nextTheme = localTheme;
			const nextFacts: Record<string, FactValue> = { ...localFacts };
			let factsChanged = false;

			for (const action of plan.actions) {
				if (action.target !== "local") continue;
				if (action.kind === "page") {
					const remotePage = remotePageBySlug.get(action.key);
					if (remotePage) {
						const existing = mergedPages.get(action.key);
						mergedPages.set(action.key, {
							...remotePage,
							...(existing?.id ? { id: existing.id } : {}),
							...(existing?.extra ? { extra: existing.extra } : {}),
						});
						mutatedSlugs.add(action.key);
						seedChanged = true;
					}
				} else if (!hasBrainDir && action.kind === "fact" && Object.hasOwn(remote.facts, action.key)) {
					nextFacts[action.key] = remote.facts[action.key]!;
					factsChanged = true;
				} else if (action.kind === "theme" && remote.theme) {
					nextTheme = remote.theme;
					themeChanged = true;
				}
			}

			if (seedChanged) {
				mkdirSync(resolve(seedPath, ".."), { recursive: true });
				const body = serializeSeedFile(rawSeed, [...mergedPages.values()], mutatedSlugs, rawPageBySlug);
				if (!existsSync(seedPath) || readFileSync(seedPath, "utf8") !== body) {
					writeFileSync(seedPath, body);
					report.filesWritten.push(SEED_FILE_REL);
				}
			}
			if (themeChanged && nextTheme) {
				mkdirSync(resolve(themePath, ".."), { recursive: true });
				const body = `${canonicalJson(nextTheme, 2)}\n`;
				if (!existsSync(themePath) || readFileSync(themePath, "utf8") !== body) {
					writeFileSync(themePath, body);
					report.filesWritten.push(THEME_FILE_REL);
				}
			}
			if (!hasBrainDir && factsChanged) {
				mkdirSync(resolve(standaloneFactsPath, ".."), { recursive: true });
				const body = `${canonicalJson(nextFacts, 2)}\n`;
				if (!existsSync(standaloneFactsPath) || readFileSync(standaloneFactsPath, "utf8") !== body) {
					writeFileSync(standaloneFactsPath, body);
					report.filesWritten.push(STANDALONE_FACTS_REL);
				}
			}
		}

		// Delegate `.cms-brain/` reconciliation directly to existing `runBrainSync` (only when `.cms-brain/` existed up front).
		if (hasBrainDir) {
			if (mode === "local") mkdirSync(resolve(dbPath, ".."), { recursive: true });
			const brainReport = await runBrainSync({
				root,
				direction: options.direction,
				force,
				...(mode === "local" ? { db: dbPath } : { url: options.url!, token: token! }),
			});
			report.brain = brainReport;
			if (!brainReport.ok) {
				report.errors.push(...brainReport.errors.map((err) => `brain sync: ${err}`));
				return report;
			}
			for (const file of brainReport.filesWritten) {
				report.filesWritten.push(`.cms-brain/${file}`);
			}
		}

		// Persist sync base hashes for future 3-way conflict detection
		mkdirSync(resolve(statePath, ".."), { recursive: true });
		const stateBody = `${canonicalJson({ ...plan.nextBase, pages: nextBasePages }, 2)}\n`;
		if (!existsSync(statePath) || readFileSync(statePath, "utf8") !== stateBody) {
			writeFileSync(statePath, stateBody);
			report.filesWritten.push(SYNC_STATE_REL);
		}

		report.ok = true;
		return report;
	} catch (error) {
		report.errors.push(errorMessage(error));
		return report;
	}
}

export function formatSyncReport(report: SyncCommandReport): string {
	const lines = [
		`sektor sync ${report.direction} (${report.mode}${report.dryRun ? ", dry-run" : ""}) ⇄ ${report.target || "?"}`,
		`plan: ${report.summary.create} create · ${report.summary.update} update · ${report.summary.unchanged} unchanged · ${report.summary.conflicts} conflict(s)`,
	];
	for (const action of report.actions) {
		if (action.op !== "unchanged") {
			lines.push(`  [${action.op} -> ${action.target}] ${action.kind}:${action.key} (${action.reason})`);
		}
	}
	for (const conflict of report.conflicts) {
		lines.push(`  CONFLICT ${conflict.kind}:${conflict.key} — ${conflict.reason}`);
	}
	for (const warning of report.warnings) {
		lines.push(`  warning: ${warning}`);
	}
	if (report.filesWritten.length > 0) {
		lines.push(`wrote: ${report.filesWritten.join(", ")}`);
	}
	if (report.brain) {
		lines.push(`brain: ${report.brain.changes.toDb} -> db, ${report.brain.changes.toFile} -> files (${report.brain.ok ? "ok" : "failed"})`);
	}
	for (const err of report.errors) lines.push(`error: ${err}`);
	lines.push(report.ok ? "sektor sync: OK" : "sektor sync: FAILED");
	return lines.join("\n");
}
