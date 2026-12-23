/** Operator sessions, slash playbooks and compound turn checkpoints (atomic multi-table rewind). */
import type { Hono } from "hono";
import {
  checkpointBeginSchema, operatorSessionInputSchema, playbookInputSchema, SLASH_PLAYBOOK_SEEDS,
  type OperatorMode, type OperatorSession, type OperatorSessionSummary, type OperatorTurnCheckpoint, type SlashPlaybook,
} from "@sektor/core";
import { z } from "zod";
import { bumpVersion, newId, now, parse, rows } from "../db";
import { ApiException, notFound, readBody, reply, type AppEnv } from "../http";
import { invalidateBriefCache } from "../sectors";
import { CHECKPOINT_TABLES, restoreStatements, snapshotTables, type ContentTable } from "../tables";

interface SessionRow { id: string; title: string; profile_id: string | null; mode: OperatorMode; locale: string; branch: string | null; messages: string; created_by: string; created_at: string; updated_at: string }
const toSession = (row: SessionRow): OperatorSession => ({
  id: row.id, title: row.title, profileId: row.profile_id, mode: row.mode, locale: row.locale, branch: row.branch, messages: parse(row.messages), createdAt: row.created_at, updatedAt: row.updated_at,
});
interface PlaybookRow { id: string; command: string; title: string; description: string; prompt: string; mode: OperatorMode; built_in: number; created_at: string }
const toPlaybook = (row: PlaybookRow): SlashPlaybook => ({ id: row.id, command: row.command, title: row.title, description: row.description, prompt: row.prompt, mode: row.mode, builtIn: row.built_in === 1, createdAt: row.created_at });
interface CheckpointRow { turn_id: string; session_id: string; status: OperatorTurnCheckpoint["status"]; scopes: string; snapshot: string; touched: string; created_at: string; updated_at: string }
const toCheckpoint = (row: CheckpointRow): OperatorTurnCheckpoint => ({ turnId: row.turn_id, sessionId: row.session_id, status: row.status, snapshot: {}, touched: parse(row.touched), createdAt: row.created_at, updatedAt: row.updated_at });

/** The nine built-in slash playbooks. */
const SEED_PLAYBOOKS: Record<(typeof SLASH_PLAYBOOK_SEEDS)[number], { title: string; description: string; prompt: string; mode: OperatorMode }> = {
  "translate-id": { title: "Translate to Indonesian", description: "Fill every missing Indonesian translation on the target page.", mode: "plan", prompt: "Make sure Indonesian (id) is enabled in languages. Then read @target (or the home page) and write natural Indonesian for every visible text field that lacks it, as {\"$i18n\":{\"id\":\"…\"}} values. Keep brand names. Verify the page at the end." },
  "seo-audit": { title: "SEO audit and fix", description: "Audit every page, then fix titles, descriptions and site settings.", mode: "plan", prompt: "Run seo audit. If the title template, organization or sitemap is unset, include seo autoconfig. For every page issue, propose the exact new title (30-60 characters) and description (70-158 characters) with seo fix or pages set_seo. Do not publish." },
  "new-promo": { title: "New promo", description: "Create a dated promo banner and a matching CTA section.", mode: "auto", prompt: "Install promo-banners if missing. Create a promo record with a message, link, start and end date from my request, then add a cta-banner section to @target (or home) that matches it." },
  "build-sector": { title: "Build a Sector", description: "Design and create a custom Sector with fields and seed records.", mode: "plan", prompt: "Design a custom Sector for what I describe: a slug, a name, 4-10 typed fields and 3 realistic seed records. Propose it as a plan, then create it with sectors create_custom." },
  "restock-check": { title: "Restock check", description: "List low stock and propose restock quantities.", mode: "plan", prompt: "List low and zero stock with stock low. For each SKU propose a restock quantity that brings it to three times its threshold, and explain the total." },
  "write-post": { title: "Write a blog post", description: "Draft a full post with title, excerpt, tags and SEO.", mode: "auto", prompt: "Read site_config facts for tone and product names, then write the post I describe in Markdown (500-900 words, H2 sections, one concrete example). Create it with blog create as a draft with title, slug, excerpt, tags and seo {title, description}. Do not publish." },
  "new-page": { title: "New page", description: "Create a page from the section library and set its SEO.", mode: "plan", prompt: "Read sections types, then create the page I describe with pages create: 4-7 sections that fit, real copy from site facts, and seo title and description. Verify it. Do not publish." },
  "new-product": { title: "New product", description: "Add products to the catalogue, with stock if tracked.", mode: "auto", prompt: "Install product-catalogue if missing. For each product I describe, create a record with sectors create_record (name, price, description, sku). If stock-manager is installed, set its starting stock." },
  "launch-check": { title: "Launch check", description: "Verify the site, SEO, redirects and alerts before going live.", mode: "plan", prompt: "Run ops verify for the site, seo audit, ops alerts and ops redirects. Report blockers first, then a short fix plan with the exact tool call for each fix." },
};

async function seedPlaybooks(env: Env): Promise<void> {
  const at = now();
  await env.DB.batch(Object.entries(SEED_PLAYBOOKS).map(([command, entry]) =>
    env.DB.prepare("INSERT INTO sektor_playbooks (id, command, title, description, prompt, mode, built_in, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7) ON CONFLICT(id) DO UPDATE SET title = excluded.title, description = excluded.description, prompt = excluded.prompt, mode = excluded.mode")
      .bind(`pb_${command}`, command, entry.title, entry.description, entry.prompt, entry.mode, at)));
}

const MAX_SNAPSHOT_BYTES = 900_000;

export function registerSessions(app: Hono<AppEnv>): void {
  const noViewer = (role: string) => {
    if (role === "viewer") throw new ApiException("FORBIDDEN", "Viewers cannot use the Operator.");
  };

  app.get("/api/operator/sessions", async (c) => {
    const result = await c.env.DB.prepare("SELECT id, title, profile_id, mode, locale, branch, json_array_length(messages) AS n, created_at, updated_at FROM sektor_operator_sessions ORDER BY updated_at DESC LIMIT 100")
      .all<Omit<SessionRow, "messages" | "created_by"> & { n: number }>();
    const list: OperatorSessionSummary[] = rows<Omit<SessionRow, "messages" | "created_by"> & { n: number }>(result).map((row) => ({
      id: row.id, title: row.title, profileId: row.profile_id, mode: row.mode, locale: row.locale, branch: row.branch, messageCount: row.n, createdAt: row.created_at, updatedAt: row.updated_at,
    }));
    return reply(c, "GET /api/operator/sessions", list);
  });

  app.post("/api/operator/sessions", async (c) => {
    noViewer(c.get("principal").role);
    const body = await readBody(c, operatorSessionInputSchema, 1024 * 1024);
    const id = newId("ops");
    const at = now();
    await c.env.DB.prepare(`INSERT INTO sektor_operator_sessions (id, title, profile_id, mode, locale, branch, messages, created_by, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)`)
      .bind(id, body.title ?? "New session", body.profileId ?? null, body.mode ?? "manual", body.locale ?? "en", body.branch ?? null, JSON.stringify(body.messages ?? []), c.get("principal").id, at).run();
    const row = await c.env.DB.prepare("SELECT * FROM sektor_operator_sessions WHERE id = ?1").bind(id).first<SessionRow>();
    return reply(c, "POST /api/operator/sessions", toSession(row!), 201);
  });

  app.get("/api/operator/sessions/:id", async (c) => {
    const row = await c.env.DB.prepare("SELECT * FROM sektor_operator_sessions WHERE id = ?1").bind(c.req.param("id")).first<SessionRow>();
    if (!row) throw notFound("The session");
    return reply(c, "GET /api/operator/sessions/:id", toSession(row));
  });

  app.put("/api/operator/sessions/:id", async (c) => {
    noViewer(c.get("principal").role);
    const body = await readBody(c, operatorSessionInputSchema, 1024 * 1024);
    const row = await c.env.DB.prepare("SELECT * FROM sektor_operator_sessions WHERE id = ?1").bind(c.req.param("id")).first<SessionRow>();
    if (!row) throw notFound("The session");
    await c.env.DB.prepare("UPDATE sektor_operator_sessions SET title = ?2, profile_id = ?3, mode = ?4, locale = ?5, branch = ?6, messages = ?7, updated_at = ?8 WHERE id = ?1")
      .bind(row.id, body.title ?? row.title, body.profileId === undefined ? row.profile_id : body.profileId, body.mode ?? row.mode, body.locale ?? row.locale,
        body.branch === undefined ? row.branch : body.branch, body.messages ? JSON.stringify(body.messages) : row.messages, now()).run();
    const fresh = await c.env.DB.prepare("SELECT * FROM sektor_operator_sessions WHERE id = ?1").bind(row.id).first<SessionRow>();
    return reply(c, "PUT /api/operator/sessions/:id", toSession(fresh!));
  });

  app.delete("/api/operator/sessions/:id", async (c) => {
    noViewer(c.get("principal").role);
    const result = await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM sektor_operator_checkpoints WHERE session_id = ?1").bind(c.req.param("id")),
      c.env.DB.prepare("DELETE FROM sektor_operator_sessions WHERE id = ?1").bind(c.req.param("id")),
    ]);
    if (!result[1]?.meta.changes) throw notFound("The session");
    return reply(c, "DELETE /api/operator/sessions/:id", { deleted: true });
  });

  /* ---------------- slash playbooks ---------------- */

  app.get("/api/operator/playbooks", async (c) => {
    await seedPlaybooks(c.env);
    const result = await c.env.DB.prepare("SELECT * FROM sektor_playbooks ORDER BY built_in DESC, command").all<PlaybookRow>();
    return reply(c, "GET /api/operator/playbooks", rows<PlaybookRow>(result).map(toPlaybook));
  });

  app.post("/api/operator/playbooks", async (c) => {
    noViewer(c.get("principal").role);
    const body = await readBody(c, playbookInputSchema, 16_384);
    const id = newId("pb");
    try {
      await c.env.DB.prepare("INSERT INTO sektor_playbooks (id, command, title, description, prompt, mode, built_in, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7)")
        .bind(id, body.command, body.title, body.description, body.prompt, body.mode, now()).run();
    } catch (error) {
      if (error instanceof Error && /UNIQUE/i.test(error.message)) throw new ApiException("CONFLICT", `/${body.command} already exists.`);
      throw error;
    }
    const row = await c.env.DB.prepare("SELECT * FROM sektor_playbooks WHERE id = ?1").bind(id).first<PlaybookRow>();
    return reply(c, "POST /api/operator/playbooks", toPlaybook(row!), 201);
  });

  app.delete("/api/operator/playbooks/:id", async (c) => {
    noViewer(c.get("principal").role);
    const result = await c.env.DB.prepare("DELETE FROM sektor_playbooks WHERE id = ?1 AND built_in = 0").bind(c.req.param("id")).run();
    if (!result.meta.changes) throw notFound("A custom playbook with that id");
    return reply(c, "DELETE /api/operator/playbooks/:id", { deleted: true });
  });

  /* ---------------- compound turn checkpoints ---------------- */

  app.post("/api/operator/checkpoints/begin", async (c) => {
    noViewer(c.get("principal").role);
    const body = await readBody(c, checkpointBeginSchema, 4096);
    const tables = [...new Set(body.scopes.flatMap((scope) => CHECKPOINT_TABLES[scope] ?? []))] as ContentTable[];
    const snapshot = await snapshotTables(c.env, tables);
    const json = JSON.stringify(snapshot);
    if (json.length > MAX_SNAPSHOT_BYTES) throw new ApiException("TOO_LARGE", "This site is too large for a single-turn checkpoint; narrow the scopes.");
    const turnId = newId("turn");
    const at = now();
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT INTO sektor_operator_checkpoints (turn_id, session_id, status, scopes, snapshot, touched, created_at, updated_at) VALUES (?1, ?2, 'open', ?3, ?4, '[]', ?5, ?5)")
        .bind(turnId, body.sessionId, JSON.stringify(body.scopes), json, at),
      // Keep the last 30 checkpoints per session.
      c.env.DB.prepare(`DELETE FROM sektor_operator_checkpoints WHERE session_id = ?1 AND turn_id NOT IN (SELECT turn_id FROM sektor_operator_checkpoints WHERE session_id = ?1 ORDER BY created_at DESC LIMIT 30)`).bind(body.sessionId),
    ]);
    return reply(c, "POST /api/operator/checkpoints/begin", { turnId, scopes: body.scopes }, 201);
  });

  app.post("/api/operator/checkpoints/:turnId/commit", async (c) => {
    noViewer(c.get("principal").role);
    const body = await readBody(c, z.strictObject({ touched: z.array(z.string().max(200)).max(200).optional() }), 32_768);
    const row = await c.env.DB.prepare("SELECT * FROM sektor_operator_checkpoints WHERE turn_id = ?1").bind(c.req.param("turnId")).first<CheckpointRow>();
    if (!row) throw notFound("The checkpoint");
    if (row.status !== "open") throw new ApiException("CONFLICT", `This checkpoint is already ${row.status}.`);
    await c.env.DB.prepare("UPDATE sektor_operator_checkpoints SET status = 'committed', touched = ?2, updated_at = ?3 WHERE turn_id = ?1").bind(row.turn_id, JSON.stringify(body.touched ?? []), now()).run();
    return reply(c, "POST /api/operator/checkpoints/:turnId/commit", toCheckpoint({ ...row, status: "committed", touched: JSON.stringify(body.touched ?? []) }));
  });

  app.post("/api/operator/checkpoints/:turnId/rewind", async (c) => {
    noViewer(c.get("principal").role);
    const row = await c.env.DB.prepare("SELECT * FROM sektor_operator_checkpoints WHERE turn_id = ?1").bind(c.req.param("turnId")).first<CheckpointRow>();
    if (!row) throw notFound("The checkpoint");
    if (row.status === "rewound") throw new ApiException("CONFLICT", "This turn was already rewound.");
    const snapshot = parse<Record<string, Record<string, unknown>[]>>(row.snapshot);
    const order = Object.values(CHECKPOINT_TABLES).flat().filter((table, index, all) => all.indexOf(table) === index && Object.hasOwn(snapshot, table)) as ContentTable[];
    const { statements, restoredTables } = restoreStatements(c.env, snapshot, order);
    // Revisions newer than the restored page revision would collide with the next save.
    if (order.includes("sektor_pages")) statements.push(c.env.DB.prepare("DELETE FROM sektor_page_revisions WHERE rev > COALESCE((SELECT p.rev FROM sektor_pages p WHERE p.slug = sektor_page_revisions.slug), 0)"));
    statements.push(c.env.DB.prepare("UPDATE sektor_operator_checkpoints SET status = 'rewound', updated_at = ?2 WHERE turn_id = ?1").bind(row.turn_id, now()));
    statements.push(bumpVersion(c.env));
    // One atomic batch: users and sessions are never in the snapshot, so the owner stays signed in.
    await c.env.DB.batch(statements);
    await invalidateBriefCache(c.env);
    c.set("audit", { action: "operator.rewind", target: `turn:${row.turn_id}`, keys: { tables: Object.keys(restoredTables) } });
    return reply(c, "POST /api/operator/checkpoints/:turnId/rewind", { rewound: true, restored: restoredTables });
  });
}
