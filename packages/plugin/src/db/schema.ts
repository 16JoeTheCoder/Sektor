/**
 * Idempotent bootstrap migrations, portable across Cloudflare D1 and SQLite.
 * Each statement is executed individually (triggers contain `;` inside BEGIN..END).
 */
import { errorMessage } from "@sektor/core";

import type { SqlDriver } from "./driver.js";

export const SEKTOR_SCHEMA_VERSION = 3;

export const SEKTOR_TABLES = [
	"sektor_meta",
	"sektor_memory_decisions",
	"sektor_memory_episodes",
	"sektor_memory_playbooks",
	"sektor_memory_fts",
	"sektor_facts",
	"sektor_facts_refs",
	"sektor_media_index",
	"sektor_blueprints",
	"sektor_audit_log",
	"sektor_locks",
	// Pass 2
	"sektor_slug_index",
	"sektor_brain_tombstones",
	"sektor_branches",
	"sektor_branch_entries",
	"sektor_sentinel_events",
	"sektor_repair_packets",
	"sektor_snapshots",
	"sektor_session_budget",
	"sektor_bandit_experiments",
	"sektor_bandit_stats",
	"sektor_proposals",
	// Pass 3
	"sektor_theme_state",
] as const;

const BASE_STATEMENTS: readonly string[] = [
	`CREATE TABLE IF NOT EXISTS sektor_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
	`CREATE TABLE IF NOT EXISTS sektor_memory_decisions (
		id TEXT PRIMARY KEY,
		scope_slug TEXT NOT NULL DEFAULT '*',
		section_type TEXT,
		rule_key TEXT NOT NULL,
		content TEXT NOT NULL,
		pinned INTEGER NOT NULL DEFAULT 0,
		source TEXT NOT NULL,
		updated_at TEXT NOT NULL
	)`,
	`CREATE UNIQUE INDEX IF NOT EXISTS sektor_decisions_rule ON sektor_memory_decisions (scope_slug, rule_key)`,
	`CREATE TABLE IF NOT EXISTS sektor_memory_episodes (
		id TEXT PRIMARY KEY,
		scope_slug TEXT NOT NULL,
		section_id TEXT,
		summary TEXT NOT NULL,
		outcome TEXT NOT NULL,
		created_at TEXT NOT NULL,
		compacted INTEGER NOT NULL DEFAULT 0
	)`,
	`CREATE INDEX IF NOT EXISTS sektor_episodes_scope ON sektor_memory_episodes (scope_slug, created_at)`,
	`CREATE TABLE IF NOT EXISTS sektor_memory_playbooks (
		id TEXT PRIMARY KEY,
		slug TEXT NOT NULL UNIQUE,
		title TEXT NOT NULL,
		steps_json TEXT NOT NULL,
		updated_at TEXT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS sektor_facts (
		fact_key TEXT PRIMARY KEY,
		value_json TEXT NOT NULL,
		updated_at TEXT NOT NULL,
		updated_by TEXT
	)`,
	`CREATE TABLE IF NOT EXISTS sektor_facts_refs (
		fact_key TEXT NOT NULL,
		collection TEXT NOT NULL,
		entry_id TEXT NOT NULL,
		slug TEXT NOT NULL,
		section_id TEXT NOT NULL,
		prop_path TEXT NOT NULL,
		updated_at TEXT NOT NULL,
		PRIMARY KEY (fact_key, collection, entry_id, section_id, prop_path)
	)`,
	`CREATE INDEX IF NOT EXISTS sektor_facts_refs_entry ON sektor_facts_refs (collection, entry_id)`,
	`CREATE TABLE IF NOT EXISTS sektor_media_index (
		media_id TEXT PRIMARY KEY,
		r2_key TEXT,
		url TEXT NOT NULL,
		width INTEGER,
		height INTEGER,
		aspect_ratio TEXT,
		focal_x REAL,
		focal_y REAL,
		dominant_hex TEXT,
		tone TEXT,
		alt TEXT,
		tags_json TEXT NOT NULL DEFAULT '[]',
		updated_at TEXT NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS sektor_media_lookup ON sektor_media_index (aspect_ratio, tone)`,
	`CREATE TABLE IF NOT EXISTS sektor_blueprints (
		slug TEXT PRIMARY KEY,
		title TEXT NOT NULL,
		description TEXT NOT NULL,
		slots_schema_json TEXT NOT NULL,
		template_sections_json TEXT NOT NULL,
		updated_at TEXT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS sektor_audit_log (
		id TEXT PRIMARY KEY,
		origin TEXT NOT NULL,
		principal_id TEXT NOT NULL,
		tool_name TEXT NOT NULL,
		arg_keys_json TEXT NOT NULL,
		target_ref TEXT,
		status TEXT NOT NULL,
		bytes_in INTEGER NOT NULL,
		bytes_out INTEGER NOT NULL,
		created_at TEXT NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS sektor_audit_created ON sektor_audit_log (created_at)`,
	`CREATE TABLE IF NOT EXISTS sektor_locks (key TEXT PRIMARY KEY, token TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
];

/** Pass 2 tables. Idempotent; never alters Pass 1 tables. No column stores raw free text from MCP args. */
const PASS2_STATEMENTS: readonly string[] = [
	`CREATE TABLE IF NOT EXISTS sektor_slug_index (
		collection TEXT NOT NULL,
		slug TEXT NOT NULL,
		entry_id TEXT NOT NULL,
		status TEXT NOT NULL,
		updated_at TEXT NOT NULL,
		title TEXT NOT NULL DEFAULT '',
		description TEXT,
		PRIMARY KEY (collection, slug)
	)`,
	`CREATE INDEX IF NOT EXISTS sektor_slug_index_entry ON sektor_slug_index (entry_id)`,
	`CREATE TABLE IF NOT EXISTS sektor_brain_tombstones (
		kind TEXT NOT NULL,
		entity_key TEXT NOT NULL,
		deleted_at TEXT NOT NULL,
		deleted_by TEXT,
		PRIMARY KEY (kind, entity_key)
	)`,
	`CREATE TABLE IF NOT EXISTS sektor_branches (
		slug TEXT PRIMARY KEY,
		base_rev_map_json TEXT NOT NULL,
		description TEXT NOT NULL DEFAULT '',
		created_by TEXT NOT NULL,
		status TEXT NOT NULL,
		created_at TEXT NOT NULL,
		updated_at TEXT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS sektor_branch_entries (
		branch_slug TEXT NOT NULL,
		collection TEXT NOT NULL,
		entry_slug TEXT NOT NULL,
		base_sections_json TEXT NOT NULL,
		sections_json TEXT NOT NULL,
		seo_json TEXT NOT NULL,
		tokens_json TEXT NOT NULL,
		updated_at TEXT NOT NULL,
		PRIMARY KEY (branch_slug, collection, entry_slug)
	)`,
	`CREATE TABLE IF NOT EXISTS sektor_sentinel_events (
		id TEXT PRIMARY KEY,
		signature_hash TEXT NOT NULL,
		kind TEXT NOT NULL,
		route TEXT NOT NULL,
		section_id TEXT,
		section_type TEXT,
		metric_value REAL,
		stack_digest TEXT NOT NULL DEFAULT '',
		created_at TEXT NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS sektor_sentinel_sig ON sektor_sentinel_events (signature_hash, created_at)`,
	`CREATE TABLE IF NOT EXISTS sektor_repair_packets (
		id TEXT PRIMARY KEY,
		signature_hash TEXT NOT NULL UNIQUE,
		severity TEXT NOT NULL,
		status TEXT NOT NULL,
		occurrences INTEGER NOT NULL,
		packet_json TEXT NOT NULL,
		pr_url TEXT,
		first_seen_at TEXT NOT NULL,
		last_seen_at TEXT NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS sektor_repair_open ON sektor_repair_packets (status, severity)`,
	`CREATE TABLE IF NOT EXISTS sektor_snapshots (
		id TEXT PRIMARY KEY,
		seq INTEGER NOT NULL,
		commit_id TEXT NOT NULL,
		session_id TEXT NOT NULL,
		parent_snapshot_id TEXT,
		branch_slug TEXT,
		origin TEXT NOT NULL,
		principal_id TEXT NOT NULL,
		tool_name TEXT NOT NULL,
		target_ref TEXT NOT NULL,
		forward_ops_json TEXT NOT NULL,
		reverse_ops_json TEXT NOT NULL,
		after_hash TEXT NOT NULL,
		bytes_in INTEGER NOT NULL,
		bytes_out INTEGER NOT NULL,
		est_tokens_saved INTEGER NOT NULL,
		latency_ms INTEGER NOT NULL,
		policy_score INTEGER,
		created_at TEXT NOT NULL
	)`,
	`CREATE UNIQUE INDEX IF NOT EXISTS sektor_snapshots_seq ON sektor_snapshots (seq)`,
	`CREATE INDEX IF NOT EXISTS sektor_snapshots_target ON sektor_snapshots (target_ref, seq)`,
	`CREATE INDEX IF NOT EXISTS sektor_snapshots_session ON sektor_snapshots (session_id, seq)`,
	`CREATE TABLE IF NOT EXISTS sektor_session_budget (
		session_id TEXT NOT NULL,
		target_ref TEXT NOT NULL,
		bytes INTEGER NOT NULL,
		created_at TEXT NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS sektor_session_budget_session ON sektor_session_budget (session_id)`,
	`CREATE TABLE IF NOT EXISTS sektor_bandit_experiments (
		id TEXT PRIMARY KEY,
		page_slug TEXT NOT NULL,
		section_id TEXT NOT NULL,
		status TEXT NOT NULL,
		variants_json TEXT NOT NULL,
		weights_json TEXT NOT NULL,
		winner_variant_id TEXT,
		min_samples INTEGER NOT NULL,
		win_threshold REAL NOT NULL,
		auto_promote INTEGER NOT NULL DEFAULT 0,
		updated_at TEXT NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS sektor_bandit_page ON sektor_bandit_experiments (page_slug, status)`,
	`CREATE TABLE IF NOT EXISTS sektor_bandit_stats (
		experiment_id TEXT NOT NULL,
		variant_id TEXT NOT NULL,
		impressions INTEGER NOT NULL DEFAULT 0,
		conversions INTEGER NOT NULL DEFAULT 0,
		scroll_75_hits INTEGER NOT NULL DEFAULT 0,
		updated_at TEXT NOT NULL,
		PRIMARY KEY (experiment_id, variant_id)
	)`,
	`CREATE TABLE IF NOT EXISTS sektor_proposals (
		id TEXT PRIMARY KEY,
		operator TEXT NOT NULL,
		kind TEXT NOT NULL,
		target_ref TEXT NOT NULL,
		payload_json TEXT NOT NULL,
		status TEXT NOT NULL,
		created_at TEXT NOT NULL,
		UNIQUE (operator, kind, target_ref)
	)`,
];

/** Pass 3 tables. Idempotent; never alters Pass 1 or Pass 2 tables. */
const PASS3_STATEMENTS: readonly string[] = [
	`CREATE TABLE IF NOT EXISTS sektor_theme_state (
		id TEXT PRIMARY KEY DEFAULT 'active',
		preset_id TEXT NOT NULL,
		tokens_json TEXT NOT NULL,
		updated_by TEXT,
		updated_at TEXT NOT NULL
	)`,
];

const FTS_STATEMENTS: readonly string[] = [
	`CREATE VIRTUAL TABLE IF NOT EXISTS sektor_memory_fts USING fts5(kind UNINDEXED, ref_id UNINDEXED, scope_slug UNINDEXED, body, tokenize = 'porter unicode61')`,
	`CREATE TRIGGER IF NOT EXISTS sektor_decisions_fts_ai AFTER INSERT ON sektor_memory_decisions BEGIN
		INSERT INTO sektor_memory_fts (kind, ref_id, scope_slug, body) VALUES ('decision', new.id, new.scope_slug, new.rule_key || ' ' || COALESCE(new.section_type, '') || ' ' || new.content);
	END`,
	`CREATE TRIGGER IF NOT EXISTS sektor_decisions_fts_au AFTER UPDATE ON sektor_memory_decisions BEGIN
		DELETE FROM sektor_memory_fts WHERE kind = 'decision' AND ref_id = old.id;
		INSERT INTO sektor_memory_fts (kind, ref_id, scope_slug, body) VALUES ('decision', new.id, new.scope_slug, new.rule_key || ' ' || COALESCE(new.section_type, '') || ' ' || new.content);
	END`,
	`CREATE TRIGGER IF NOT EXISTS sektor_decisions_fts_ad AFTER DELETE ON sektor_memory_decisions BEGIN
		DELETE FROM sektor_memory_fts WHERE kind = 'decision' AND ref_id = old.id;
	END`,
	`CREATE TRIGGER IF NOT EXISTS sektor_episodes_fts_ai AFTER INSERT ON sektor_memory_episodes BEGIN
		INSERT INTO sektor_memory_fts (kind, ref_id, scope_slug, body) VALUES ('episode', new.id, new.scope_slug, new.summary || ' ' || new.outcome);
	END`,
	`CREATE TRIGGER IF NOT EXISTS sektor_episodes_fts_au AFTER UPDATE ON sektor_memory_episodes BEGIN
		DELETE FROM sektor_memory_fts WHERE kind = 'episode' AND ref_id = old.id;
		INSERT INTO sektor_memory_fts (kind, ref_id, scope_slug, body) VALUES ('episode', new.id, new.scope_slug, new.summary || ' ' || new.outcome);
	END`,
	`CREATE TRIGGER IF NOT EXISTS sektor_episodes_fts_ad AFTER DELETE ON sektor_memory_episodes BEGIN
		DELETE FROM sektor_memory_fts WHERE kind = 'episode' AND ref_id = old.id;
	END`,
	`CREATE TRIGGER IF NOT EXISTS sektor_playbooks_fts_ai AFTER INSERT ON sektor_memory_playbooks BEGIN
		INSERT INTO sektor_memory_fts (kind, ref_id, scope_slug, body) VALUES ('playbook', new.id, '*', new.slug || ' ' || new.title || ' ' || new.steps_json);
	END`,
	`CREATE TRIGGER IF NOT EXISTS sektor_playbooks_fts_au AFTER UPDATE ON sektor_memory_playbooks BEGIN
		DELETE FROM sektor_memory_fts WHERE kind = 'playbook' AND ref_id = old.id;
		INSERT INTO sektor_memory_fts (kind, ref_id, scope_slug, body) VALUES ('playbook', new.id, '*', new.slug || ' ' || new.title || ' ' || new.steps_json);
	END`,
	`CREATE TRIGGER IF NOT EXISTS sektor_playbooks_fts_ad AFTER DELETE ON sektor_memory_playbooks BEGIN
		DELETE FROM sektor_memory_fts WHERE kind = 'playbook' AND ref_id = old.id;
	END`,
];

export interface MigrationOutcome {
	fts: "fts5" | "like";
	version: number;
}

export interface MigrationLogger {
	warn(message: string, data?: unknown): void;
}

function isMissingFts5(error: unknown): boolean {
	return /no such module:\s*fts5/i.test(errorMessage(error));
}

/** Run all bootstrap statements. Safe to call on every cold start. */
export async function migrateSektorSchema(driver: SqlDriver, log?: MigrationLogger): Promise<MigrationOutcome> {
	for (const statement of BASE_STATEMENTS) await driver.run(statement);
	for (const statement of PASS2_STATEMENTS) await driver.run(statement);
	for (const statement of PASS3_STATEMENTS) await driver.run(statement);
	let fts: MigrationOutcome["fts"] = "fts5";
	try {
		for (const statement of FTS_STATEMENTS) await driver.run(statement);
	} catch (error) {
		if (!isMissingFts5(error)) throw error;
		fts = "like";
		log?.warn("[sektor] SQLite build lacks FTS5; memory search falls back to LIKE matching", {
			reason: errorMessage(error),
		});
	}
	await driver.run(
		`INSERT INTO sektor_meta (key, value) VALUES ('schema_version', ?), ('fts_mode', ?)
		 ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
		[String(SEKTOR_SCHEMA_VERSION), fts],
	);
	return { fts, version: SEKTOR_SCHEMA_VERSION };
}
