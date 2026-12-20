/**
 * SQLite-backed EmDash contract host (`@sektor/plugin/testing`) for integration tests
 * and the benchmark. Node-only (node:sqlite); never imported by the Worker bundle.
 *
 * Implements the public plugin surface Sektor consumes (`PluginContext.content` with
 * drafts/revisions/`_rev`/publish, `kv`, `media`, `log`, `site`) on a real `node:sqlite`
 * database, and runs the plugin's REAL `content:beforePublish` hook on publish exactly
 * like EmDash's pipeline (`{ cancel, reason }` -> PUBLISH_REJECTED). No Sektor logic is
 * mocked: every assertion goes through the plugin's own routes and hooks.
 */
import type { DatabaseSync } from "node:sqlite";

import type { PaginatedResult, PluginContentItem, PluginContext, ResolvedPlugin, RouteContext, VersionedContentItem } from "emdash";

import { createId } from "@sektor/core";

export interface HostLogEntry {
	level: "debug" | "info" | "warn" | "error";
	message: string;
	data?: unknown;
}

export class PublishRejectedError extends Error {
	readonly code = "PUBLISH_REJECTED";
	constructor(readonly reason: string) {
		super(`PUBLISH_REJECTED: ${reason}`);
	}
}

interface Row {
	id: string;
	collection: string;
	slug: string | null;
	status: string;
	data_json: string;
	seo_json: string;
	live_revision_id: string | null;
	draft_revision_id: string | null;
	version: number;
	created_at: string;
	updated_at: string;
	published_at: string | null;
}

const SEO_KEYS = ["title", "description", "image", "canonical"] as const;

export class ContractHost {
	readonly logs: HostLogEntry[] = [];
	private plugin: ResolvedPlugin | undefined;
	private clock = Date.parse("2026-12-17T10:00:00.000Z");

	constructor(readonly db: DatabaseSync) {
		db.exec(`
			CREATE TABLE IF NOT EXISTS _host_content (
				id TEXT PRIMARY KEY, collection TEXT NOT NULL, slug TEXT, status TEXT NOT NULL,
				data_json TEXT NOT NULL, seo_json TEXT NOT NULL, live_revision_id TEXT, draft_revision_id TEXT,
				version INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, published_at TEXT);
			CREATE TABLE IF NOT EXISTS _host_revisions (id TEXT PRIMARY KEY, collection TEXT NOT NULL, entry_id TEXT NOT NULL, data_json TEXT NOT NULL, created_at TEXT NOT NULL);
			CREATE TABLE IF NOT EXISTS _host_kv (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, revision INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS _host_media (id TEXT PRIMARY KEY, item_json TEXT NOT NULL);
		`);
	}

	attach(plugin: ResolvedPlugin): void {
		this.plugin = plugin;
	}

	now(): string {
		this.clock += 1000;
		return new Date(this.clock).toISOString();
	}

	private row(collection: string, id: string): Row | undefined {
		return this.db.prepare(`SELECT * FROM _host_content WHERE collection = ? AND id = ?`).get(collection, id) as Row | undefined;
	}

	private toItem(row: Row): PluginContentItem {
		const seo = JSON.parse(row.seo_json) as Record<string, string | null>;
		return {
			id: row.id,
			type: row.collection,
			slug: row.slug,
			status: row.status,
			locale: "en",
			data: JSON.parse(row.data_json) as Record<string, unknown>,
			seo: {
				title: seo.title ?? null,
				description: seo.description ?? null,
				image: seo.image ?? null,
				canonical: seo.canonical ?? null,
				noIndex: false,
			},
			createdAt: row.created_at,
			updatedAt: row.updated_at,
			publishedAt: row.published_at,
			liveRevisionId: row.live_revision_id,
			draftRevisionId: row.draft_revision_id,
			version: row.version,
		};
	}

	private rev(row: Row): string {
		return `${row.id}@${row.version}`;
	}

	private addRevision(collection: string, entryId: string, data: Record<string, unknown>): string {
		const id = createId("rev");
		this.db.prepare(`INSERT INTO _host_revisions (id, collection, entry_id, data_json, created_at) VALUES (?, ?, ?, ?, ?)`).run(id, collection, entryId, JSON.stringify(data), this.now());
		return id;
	}

	/** Fixture insert (no hooks), mirroring EmDash seed application. */
	seed(collection: string, entry: { slug: string; status: "published" | "draft"; data: Record<string, unknown>; seo?: Record<string, string> }): string {
		const id = createId("ent");
		const at = this.now();
		const live = entry.status === "published" ? this.addRevision(collection, id, entry.data) : null;
		this.db
			.prepare(`INSERT INTO _host_content VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`)
			.run(id, collection, entry.slug, entry.status, JSON.stringify(entry.data), JSON.stringify(entry.seo ?? {}), live, null, at, at, entry.status === "published" ? at : null);
		return id;
	}

	/** Raw effective-draft data as persisted (for storage assertions). */
	storedDraft(collection: string, slug: string): Record<string, unknown> {
		const row = this.db.prepare(`SELECT * FROM _host_content WHERE collection = ? AND slug = ?`).get(collection, slug) as Row | undefined;
		if (!row) throw new Error(`no ${collection}/${slug}`);
		if (row.draft_revision_id) {
			const revision = this.db.prepare(`SELECT data_json FROM _host_revisions WHERE id = ?`).get(row.draft_revision_id) as { data_json: string };
			return JSON.parse(revision.data_json) as Record<string, unknown>;
		}
		return JSON.parse(row.data_json) as Record<string, unknown>;
	}

	publishedEntries(collection: string): PluginContentItem[] {
		const rows = this.db.prepare(`SELECT * FROM _host_content WHERE collection = ? AND status = 'published' ORDER BY slug`).all(collection) as unknown as Row[];
		return rows.map((row) => this.toItem(row));
	}

	addMedia(item: Record<string, unknown> & { id: string }): void {
		this.db.prepare(`INSERT OR REPLACE INTO _host_media (id, item_json) VALUES (?, ?)`).run(item.id, JSON.stringify(item));
	}

	readonly content = {
		get: async (collection: string, id: string): Promise<PluginContentItem | null> => {
			const row = this.row(collection, id);
			return row ? this.toItem(row) : null;
		},
		list: async (collection: string, options?: { limit?: number; cursor?: string }): Promise<PaginatedResult<PluginContentItem>> => {
			const limit = options?.limit ?? 50;
			const offset = options?.cursor ? Number(options.cursor) : 0;
			const rows = this.db.prepare(`SELECT * FROM _host_content WHERE collection = ? ORDER BY created_at, id LIMIT ? OFFSET ?`).all(collection, limit + 1, offset) as unknown as Row[];
			const hasMore = rows.length > limit;
			return { items: rows.slice(0, limit).map((row) => this.toItem(row)), hasMore, ...(hasMore ? { cursor: String(offset + limit) } : {}) };
		},
		getVersioned: async (collection: string, id: string): Promise<VersionedContentItem | null> => {
			const row = this.row(collection, id);
			return row ? { item: this.toItem(row), _rev: this.rev(row) } : null;
		},
		getRevision: async (collection: string, id: string, revisionId: string) => {
			const revision = this.db.prepare(`SELECT * FROM _host_revisions WHERE id = ? AND entry_id = ?`).get(revisionId, id) as { id: string; collection: string; entry_id: string; data_json: string; created_at: string } | undefined;
			if (!revision || revision.collection !== collection) return null;
			return { id: revision.id, collection, entryId: id, data: JSON.parse(revision.data_json) as Record<string, unknown>, createdAt: revision.created_at };
		},
		listRevisions: async () => [],
		create: async (collection: string, input: Record<string, unknown>): Promise<PluginContentItem> => {
			const { seo, slug, ...data } = input;
			const id = this.seed(collection, { slug: typeof slug === "string" ? slug : createId("page"), status: "draft", data });
			if (seo && typeof seo === "object") this.db.prepare(`UPDATE _host_content SET seo_json = ? WHERE id = ?`).run(JSON.stringify(seo), id);
			const row = this.row(collection, id);
			if (!row) throw new Error("create failed");
			return this.toItem(row);
		},
		update: async (collection: string, id: string, input: Record<string, unknown>): Promise<PluginContentItem> => {
			const row = this.row(collection, id);
			if (!row) throw Object.assign(new Error(`Content item not found: ${id}`), { code: "NOT_FOUND" });
			const { seo, slug, ...fields } = input;
			const nextSlug = typeof slug === "string" ? slug : row.slug;
			const base = row.draft_revision_id ? this.storedDraft(collection, row.slug ?? id) : (JSON.parse(row.data_json) as Record<string, unknown>);
			const data = { ...base, ...fields };
			const at = this.now();
			const seoNext = { ...(JSON.parse(row.seo_json) as Record<string, unknown>) };
			if (seo && typeof seo === "object") {
				for (const key of SEO_KEYS) if (Object.hasOwn(seo, key)) seoNext[key] = (seo as Record<string, unknown>)[key];
			}
			if (row.live_revision_id) {
				const draft = this.addRevision(collection, id, data);
				this.db
					.prepare(`UPDATE _host_content SET slug = ?, draft_revision_id = ?, seo_json = ?, version = version + 1, updated_at = ? WHERE id = ?`)
					.run(nextSlug, draft, JSON.stringify(seoNext), at, id);
			} else {
				this.db
					.prepare(`UPDATE _host_content SET slug = ?, data_json = ?, seo_json = ?, version = version + 1, updated_at = ? WHERE id = ?`)
					.run(nextSlug, JSON.stringify(data), JSON.stringify(seoNext), at, id);
			}
			const next = this.row(collection, id);
			if (!next) throw new Error("update failed");
			return this.toItem(next);
		},
		delete: async () => false,
		publish: async (collection: string, id: string, options: { _rev: string }): Promise<VersionedContentItem> => {
			const row = this.row(collection, id);
			if (!row) throw Object.assign(new Error(`Content item not found: ${id}`), { code: "NOT_FOUND" });
			if (this.rev(row) !== options._rev) throw Object.assign(new Error("_rev mismatch"), { code: "CONFLICT" });
			const draft = this.storedDraft(collection, row.slug ?? id);
			const hook = this.plugin?.hooks["content:beforePublish"];
			if (hook) {
				const decision = await hook.handler(
					{ content: { ...this.toItem(row), data: draft }, collection, origin: { source: "mcp" }, actor: { id: "agent-1", role: 40, source: "mcp" } },
					this.context(),
				);
				if (decision && decision.cancel) {
					if (decision.reason.length < 1 || decision.reason.length > 500) throw new Error("invalid policy decision");
					throw new PublishRejectedError(decision.reason);
				}
			}
			const live = this.addRevision(collection, id, draft);
			const at = this.now();
			this.db
				.prepare(`UPDATE _host_content SET data_json = ?, live_revision_id = ?, draft_revision_id = NULL, status = 'published', version = version + 1, updated_at = ?, published_at = ? WHERE id = ?`)
				.run(JSON.stringify(draft), live, at, at, id);
			const next = this.row(collection, id);
			if (!next) throw new Error("publish failed");
			return { item: this.toItem(next), _rev: this.rev(next) };
		},
		unpublish: async (): Promise<VersionedContentItem> => {
			throw new Error("not used");
		},
		schedule: async (): Promise<VersionedContentItem> => {
			throw new Error("not used");
		},
		unschedule: async (): Promise<VersionedContentItem> => {
			throw new Error("not used");
		},
	};

	private readonly kv = {
		get: async <T,>(key: string): Promise<T | null> => {
			const row = this.db.prepare(`SELECT value_json FROM _host_kv WHERE key = ?`).get(key) as { value_json: string } | undefined;
			return row ? (JSON.parse(row.value_json) as T) : null;
		},
		getVersioned: async <T,>(key: string) => {
			const row = this.db.prepare(`SELECT value_json, revision FROM _host_kv WHERE key = ?`).get(key) as { value_json: string; revision: number } | undefined;
			return row ? { value: JSON.parse(row.value_json) as T, revision: String(row.revision) } : null;
		},
		compareAndSet: async (key: string, expected: string | null, value: unknown) => {
			const row = this.db.prepare(`SELECT revision FROM _host_kv WHERE key = ?`).get(key) as { revision: number } | undefined;
			if ((row ? String(row.revision) : null) !== expected) return { applied: false as const };
			const revision = (row?.revision ?? 0) + 1;
			this.db.prepare(`INSERT OR REPLACE INTO _host_kv (key, value_json, revision) VALUES (?, ?, ?)`).run(key, JSON.stringify(value), revision);
			return { applied: true as const, revision: String(revision) };
		},
		compareAndDelete: async () => ({ applied: false }),
		set: async (key: string, value: unknown) => {
			this.db
				.prepare(`INSERT INTO _host_kv (key, value_json, revision) VALUES (?, ?, 1) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, revision = revision + 1`)
				.run(key, JSON.stringify(value));
		},
		delete: async (key: string) => this.db.prepare(`DELETE FROM _host_kv WHERE key = ?`).run(key).changes > 0,
		list: async (prefix = "") => (this.db.prepare(`SELECT key, value_json FROM _host_kv WHERE key LIKE ?`).all(`${prefix}%`) as Array<{ key: string; value_json: string }>).map((row) => ({ key: row.key, value: JSON.parse(row.value_json) as unknown })),
	};

	context(): PluginContext {
		const log = (level: HostLogEntry["level"]) => (message: string, data?: unknown) => {
			this.logs.push({ level, message, ...(data === undefined ? {} : { data }) });
		};
		return {
			plugin: { id: "sektor", version: "0.4.0" },
			storage: {},
			kv: this.kv,
			settings: this.kv,
			content: this.content,
			media: {
				get: async (id: string) => {
					const row = this.db.prepare(`SELECT item_json FROM _host_media WHERE id = ?`).get(id) as { item_json: string } | undefined;
					return row ? JSON.parse(row.item_json) : null;
				},
				list: async () => ({
					items: (this.db.prepare(`SELECT item_json FROM _host_media ORDER BY id`).all() as Array<{ item_json: string }>).map((row) => JSON.parse(row.item_json)),
					hasMore: false,
				}),
			},
			log: { debug: log("debug"), info: log("info"), warn: log("warn"), error: log("error") },
			site: { name: "Sektor", url: "https://site.test", locale: "en" },
			url: (path: string) => `https://site.test${path}`,
		};
	}

	/** Build the RouteContext EmDash passes to a private plugin route. */
	routeContext(input: unknown, options: { via?: "mcp" | "admin"; role?: number } = {}): RouteContext {
		const url = options.via === "admin" ? "https://site.test/_emdash/api/plugins/sektor/x" : "https://site.test/_emdash/api/mcp";
		return {
			...this.context(),
			input,
			request: new Request(url, { method: "POST", headers: options.via === "admin" ? { "x-sektor-origin": "admin" } : {} }),
			requestMeta: { ip: null, userAgent: "vitest", referer: null, geo: null },
			user: { id: "agent-1", email: "agent@site.test", name: "Agent", role: options.role ?? 40, createdAt: "2026-01-01T00:00:00.000Z" },
		};
	}
}
