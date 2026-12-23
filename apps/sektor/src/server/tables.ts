/**
 * Static allowlist of content tables and columns, shared by R2 backups, atomic revert and Operator turn checkpoints.
 * Auth tables (sektor_users, sektor_sessions, sektor_api_tokens) are never listed, so they are never restored.
 */
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import { ApiException } from "./http";
import { rows } from "./db";

export const TABLE_COLUMNS = {
  sektor_schemas: ["id", "manifest", "hash", "updated_at"],
  sektor_pages: ["slug", "title", "status", "rev", "draft_sections", "live_sections", "seo", "live_seo", "live_title", "launch_score", "sort_order", "updated_at"],
  sektor_page_revisions: ["slug", "rev", "title", "kind", "author", "launch_score", "sections", "seo", "created_at"],
  sektor_blog_posts: ["slug", "title", "excerpt", "body", "cover", "tags", "author", "seo", "status", "rev", "seo_score", "reading_minutes", "published_at", "updated_at"],
  sektor_media: ["id", "r2_key", "content_hash", "filename", "mime", "bytes", "width", "height", "focal_x", "focal_y", "alt", "tags", "created_at"],
  sektor_facts: ["key", "label", "type", "value", "updated_at"],
  sektor_facts_refs: ["fact_key", "page_slug"],
  sektor_theme: ["id", "tokens", "rev", "updated_at"],
  sektor_modules: ["slug", "id", "label", "icon", "grp", "enabled", "sort_order", "built_in", "fields", "config", "updated_at"],
  sektor_module_records: ["id", "module_slug", "data", "rev", "status", "updated_at"],
  sektor_sector_installs: ["slug", "version", "tier", "enabled", "pinned", "archived", "manifest", "config", "installed_at", "updated_at"],
  sektor_admin_prefs: ["id", "theme_id", "updated_at"],
  sektor_memory_decisions: ["id", "topic", "decision", "author", "created_at"],
  sektor_i18n_config: ["id", "config", "updated_at"],
  sektor_seo_config: ["id", "config", "updated_at"],
  sektor_custom_themes: ["id", "name", "mode", "tokens", "created_at", "updated_at"],
  sektor_sidebar_prefs: ["id", "prefs", "updated_at"],
  sektor_stock_items: ["id", "sku", "name", "product_record_id", "qty", "reserved", "low_stock_threshold", "unit_cost", "location", "updated_at"],
  sektor_stock_movements: ["id", "item_id", "sku", "delta", "qty_after", "source", "reason", "actor", "created_at"],
  sektor_redirects: ["id", "from_path", "to_url", "status", "enabled", "hits", "last_hit_at", "created_at", "updated_at"],
  sektor_playbooks: ["id", "command", "title", "description", "prompt", "mode", "built_in", "created_at"],
} as const;
export type ContentTable = keyof typeof TABLE_COLUMNS;

/** Backup + revert order: parents before children for INSERT, reversed for DELETE. */
export const BACKUP_TABLES: readonly ContentTable[] = [
  "sektor_schemas", "sektor_pages", "sektor_page_revisions", "sektor_blog_posts", "sektor_media", "sektor_facts", "sektor_facts_refs",
  "sektor_theme", "sektor_modules", "sektor_module_records", "sektor_sector_installs", "sektor_admin_prefs", "sektor_memory_decisions",
  "sektor_i18n_config", "sektor_seo_config", "sektor_custom_themes", "sektor_sidebar_prefs", "sektor_stock_items", "sektor_stock_movements", "sektor_redirects", "sektor_playbooks",
];

/** What each Operator checkpoint scope captures. */
export const CHECKPOINT_TABLES: Record<string, readonly ContentTable[]> = {
  pages: ["sektor_pages"],
  facts: ["sektor_facts", "sektor_facts_refs"],
  theme: ["sektor_theme"],
  sectors: ["sektor_modules", "sektor_module_records", "sektor_sector_installs"],
  stock: ["sektor_stock_items", "sektor_stock_movements"],
  blog: ["sektor_blog_posts"],
};

const SQL_IDENT_RE = /^[a-z_][a-z0-9_]*$/;
const isContentTable = (name: string): name is ContentTable => Object.hasOwn(TABLE_COLUMNS, name);

/** Reads whole tables in one batch. */
export async function snapshotTables(env: Env, tables: readonly ContentTable[]): Promise<Record<string, Record<string, unknown>[]>> {
  const results = await env.DB.batch(tables.map((table) => env.DB.prepare(`SELECT * FROM ${table}`)));
  return Object.fromEntries(tables.map((table, index) => [table, rows<Record<string, unknown>>(results[index])]));
}

/**
 * DELETE + INSERT statements that put `tables` back exactly as the snapshot holds them, in `order`. Identifiers come
 * from the static allowlist; values are bound parameters.
 */
export function restoreStatements(
  env: Env,
  snapshot: Record<string, Record<string, unknown>[]>,
  order: readonly ContentTable[],
): { statements: D1PreparedStatement[]; restoredTables: Record<string, number> } {
  const statements: D1PreparedStatement[] = [];
  const restoredTables: Record<string, number> = {};
  const present = order.filter((table) => Object.hasOwn(snapshot, table));
  for (const table of [...present].reverse()) {
    if (!SQL_IDENT_RE.test(table) || !isContentTable(table)) throw new ApiException("VALIDATION", `Invalid table identifier "${table}".`);
    statements.push(env.DB.prepare(`DELETE FROM ${table}`));
  }
  for (const table of present) {
    const tableRows = snapshot[table] ?? [];
    restoredTables[table] = tableRows.length;
    const allowed: readonly string[] = TABLE_COLUMNS[table];
    for (const row of tableRows) {
      const cols = allowed.filter((col) => Object.hasOwn(row, col));
      if (cols.length === 0) continue;
      const values = cols.map((col) => row[col] ?? null);
      statements.push(env.DB.prepare(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map((_, i) => `?${i + 1}`).join(", ")})`).bind(...values));
    }
  }
  return { statements, restoredTables };
}
