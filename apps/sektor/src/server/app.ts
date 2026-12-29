/** Assembles the Sektor API. Anything it does not own falls through to the next middleware. */
import { Hono } from "hono";
import { PREVIEW_PARAM, type CodeSectorServerDef, type HostAdapter } from "@sektor/core";
import { hostAdapter } from "../host/adapter";
import { registerAgents } from "./agents";
import { audited } from "./audit";
import { bootstrapped, KNOWN_API, registerAuth, registerLogout, registerPublicAuth, requireAuth } from "./auth";
import { registerBlog } from "./blog";
import { ensureReady } from "./bootstrap";
import { registerDashboard } from "./dashboard";
import { now } from "./db";
import { registerHostDoctor } from "./host-doctor";
import { registerHostMedia } from "./host-media";
import { registerHostSite } from "./host-site";
import { ApiException, defer, errorResponse, safeExecutionCtx, toApiException, type AppEnv } from "./http";
import { registerMcp } from "./mcp";
import { registerMedia, registerMediaFiles } from "./media";
import { registerModules } from "./modules";
import { registerPages } from "./pages";
import { registerPublic } from "./public";
import { registerPublicSeo, registerSeo } from "./seo";
import { registerSchemas } from "./schemas";
import { registerOperator } from "./operator";
import { registerPreferences } from "./preferences";
import { registerRepo, registerRepoConfig } from "./repo";
import { createCodeSectorHelpers, registerPublicSectors, registerSectorExtensions, registerSectors } from "./sectors";
import { registerSettings } from "./settings";
import { deferTelemetry, recordTelemetry, registerSentinel, registerTelemetry } from "./telemetry";
import { registerHealth, registerVersions } from "./versions";
import { registerMemory } from "./memory";
import { registerKnowledge } from "./kb/routes";
import { drainQueue } from "./kb/index";
import type { MiddlewareHandler } from "hono";
import { registerDirectUpgrade } from "./upgrade-direct";

export { recordTelemetry };

export interface SektorAppOptions {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  codeSectors?: CodeSectorServerDef<any, any>[];
  host?: HostAdapter;
}

/**
 * v2.4.0: after a successful content write, index what changed in the background (a few refs only, so it stays
 * inside the 10 ms CPU budget). The hourly cron catches anything this misses.
 */
// Operator calls are left to the cron and the next content write: most are reads, and kicking on each would rescan.
const KB_WRITE_PATHS = /^\/api\/(?:pages|blog|modules|sectors|memory|next-pass|schemas)(?:\/|$)/;
const kbKick: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  if (c.req.method === "GET" || c.res.status >= 400 || !KB_WRITE_PATHS.test(c.req.path)) return;
  defer(c, drainQueue(c.env, 6));
};

export function createSektorApp(opts?: SektorAppOptions): Hono<AppEnv> {
  const api = new Hono<AppEnv>();
  const codeSectors = opts?.codeSectors ?? [];
  const codeSectorSlugs = new Set(codeSectors.map((sector) => sector.slug));
  const host = opts?.host ?? hostAdapter;

  // Scoped to this sub-app: errors thrown by pages keep their own handling.
  api.onError((error, c) => {
    const problem = toApiException(error);
    if (problem.status === 500) deferTelemetry(c, [{ kind: "http_500", path: new URL(c.req.url).pathname }]);
    return errorResponse(c, problem);
  });

  api.use("*", async (c, next) => {
    if (!c.get("host")) c.set("host", host);
    return next();
  });

  // Only Sektor's KNOWN_API routes run bootstrap, auth, audit and KB indexing; unknown /api/* fall through to host.apiFallback.
  api.use("/api/*", async (c, next) => {
    if (!KNOWN_API.test(c.req.path)) return next();
    return bootstrapped(c, next);
  });
  for (const path of ["/mcp", "/llms.txt", "/llms-full.txt"]) api.use(path, bootstrapped);
  for (const path of ["/robots.txt", "/sitemap.xml"]) {
    api.use(path, async (c, next) => {
      const activeHost = c.get("host") ?? host;
      if (activeHost.ownsSeo && activeHost.fetch) return next();
      return bootstrapped(c, next);
    });
  }
  registerMediaFiles(api);
  registerTelemetry(api);
  registerHealth(api);
  registerPublic(api);
  registerPublicSeo(api);
  registerPublicSectors(api);
  registerMcp(api);
  registerPublicAuth(api);
  registerLogout(api);

  // Tier 2 Code Sectors register their own public & authenticated routes (authenticated routes use helpers.requireAuth).
  const codeHelpers = createCodeSectorHelpers();
  for (const sector of codeSectors) {
    sector.registerRoutes(api, codeHelpers);
  }

  // Tier C repo routes accept repo:read / repo:write tokens instead of admin:write.
  registerRepo(api);

  // Everything below needs a session, authBridge identity, or token — strictly gated to KNOWN_API so host public APIs bypass requireAuth.
  const onlyKnownApi = (mw: MiddlewareHandler<AppEnv>): MiddlewareHandler<AppEnv> => async (c, next) => {
    if (!KNOWN_API.test(c.req.path)) return next();
    return mw(c, next);
  };
  api.use("/api/*", onlyKnownApi(requireAuth), onlyKnownApi(audited), onlyKnownApi(kbKick));
  registerAuth(api);
  registerHostDoctor(api);
  registerHostMedia(api);
  registerHostSite(api);
  registerDashboard(api);
  registerModules(api);
  registerSectorExtensions(api, codeSectorSlugs);
  registerSectors(api, codeSectorSlugs);
  registerPreferences(api, codeSectorSlugs);
  registerOperator(api);
  registerRepoConfig(api);
  registerVersions(api);
  registerDirectUpgrade(api);
  registerSeo(api);
  registerPages(api);
  registerSchemas(api);
  registerMedia(api);
  registerBlog(api);
  registerSettings(api);
  registerAgents(api);
  registerSentinel(api);
  registerMemory(api);
  registerKnowledge(api);
  api.all("/api/*", async (c) => {
    const activeHost = c.get("host") ?? host;
    if (activeHost.apiFallback) {
      const res = await activeHost.apiFallback(c.req.raw, c.env as unknown as Record<string, unknown>, safeExecutionCtx(c));
      if (res) return res;
    }
    return errorResponse(c, new ApiException("NOT_FOUND", "There is no such endpoint."));
  });

  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    if (!c.get("host")) c.set("host", host);
    return next();
  });
  // Draft, branch and live-preview pages must never be indexed or cached, whoever renders them.
  app.use(async (c, next) => {
    await next();
    const { searchParams } = new URL(c.req.url);
    if (searchParams.has("branch") || searchParams.has("draft") || searchParams.has(PREVIEW_PARAM)) {
      c.header("X-Robots-Tag", "noindex, nofollow");
      c.header("Cache-Control", "private, no-store");
    }
  });
  app.route("/", api);
  return app;
}

/** Hourly cleanup: expired sessions, old telemetry and audit rows, and history past its limits. */
export async function maintenance(env: Env): Promise<void> {
  await ensureReady(env);
  const before = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sektor_sessions WHERE expires_at <= ?1").bind(now()),
    env.DB.prepare("DELETE FROM sektor_telemetry_events WHERE day < ?1").bind(before(90).slice(0, 10)),
    env.DB.prepare("DELETE FROM sektor_audit_log WHERE at < ?1").bind(before(90)),
    env.DB.prepare("DELETE FROM sektor_repair_packets WHERE status = 'resolved' AND last_seen < ?1").bind(before(30)),
    env.DB.prepare(`DELETE FROM sektor_page_revisions WHERE (slug, rev) IN (
      SELECT slug, rev FROM (SELECT slug, rev, ROW_NUMBER() OVER (PARTITION BY slug ORDER BY rev DESC) AS place FROM sektor_page_revisions) WHERE place > 50)`),
    env.DB.prepare("DELETE FROM sektor_snapshots WHERE id NOT IN (SELECT id FROM sektor_snapshots ORDER BY created_at DESC LIMIT 1000)"),
    // v2.4.0: expired memory proposals, and tombstones old enough that no restorable backup predates them... kept 400 days.
    env.DB.prepare("DELETE FROM sektor_memory WHERE status = 'proposed' AND created_at < ?1").bind(before(14)),
    env.DB.prepare("DELETE FROM sektor_memory_tombstones WHERE forgotten_at < ?1").bind(before(400)),
  ]);
  await drainQueue(env, 40, { sweep: true }).catch((error: unknown) => console.error("kb cron", error));
}
