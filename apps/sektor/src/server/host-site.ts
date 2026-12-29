/**
 * The attached site's real pages and figures, shown in Pages, SEO and the Dashboard.
 * - GET /api/host/site                 (authenticated)
 * - PUT /api/host/site/pages/:id/seo   (editor+, {title, description}; empty strings go back to the site's own)
 */
import type { Hono } from "hono";
import { z } from "zod";
import { hostAdapter } from "../host/adapter";
import { ApiException, readBody, reply, safeExecutionCtx, type AppContext, type AppEnv } from "./http";
import { hostActionContext } from "./mcp-extended";

const PAGE_ID = /^[\w-]{1,200}$/;
const seoSchema = z.strictObject({ title: z.string().max(120), description: z.string().max(320) });
const hostOf = (c: AppContext) => c.get("host") ?? hostAdapter;
const contextOf = (c: AppContext) => hostActionContext(safeExecutionCtx(c), c.get("principal"));

export function registerHostSite(app: Hono<AppEnv>): void {
  app.get("/api/host/site", async (c) => {
    const host = hostOf(c);
    const env = c.env as unknown as Record<string, unknown>;
    const [pages, stats] = await Promise.all([
      host.site?.pages(env, contextOf(c)) ?? [],
      // Figures are a bonus: a failing one must not take the page list with it.
      host.site?.stats?.(env, contextOf(c)).catch(() => []) ?? [],
    ]);
    return reply(c, "GET /api/host/site", { hostName: host.name, pages, stats });
  });

  app.put("/api/host/site/pages/:id/seo", async (c) => {
    const host = hostOf(c);
    const id = c.req.param("id");
    if (!host.site?.updateSeo || !PAGE_ID.test(id)) throw new ApiException("NOT_FOUND", "That page was not found.");
    if (c.get("principal").role === "viewer") throw new ApiException("FORBIDDEN", "Viewers cannot change search titles.");
    const body = await readBody(c, seoSchema, 4096);
    try {
      await host.site.updateSeo(c.env as unknown as Record<string, unknown>, id, body, contextOf(c));
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status === 403) throw new ApiException("FORBIDDEN", (error as Error).message);
      if (status === 404) throw new ApiException("NOT_FOUND", (error as Error).message);
      throw error;
    }
    c.set("audit", { action: "host.seo.update", target: `host-page:${id}` });
    return reply(c, "PUT /api/host/site/pages/:id/seo", { saved: true });
  });
}
