import { cf } from "@astrojs/cloudflare/hono";
import type { HostAdapter } from "@sektor/core";
import { astro } from "astro/hono";
import { Hono, type MiddlewareHandler } from "hono";
import { hostAdapter } from "./host/adapter";
import { CODE_SECTORS_SERVER } from "./sectors/server-registry";
import { createSektorApp, maintenance, recordTelemetry } from "./server/app";
import { createEdgeHtmlCache } from "./server/edge-cache";
import { safeExecutionCtx, type AppEnv } from "./server/http";

/** Returns true only on the top of the UTC hour so a high-frequency host cron can drive hourly Sektor maintenance. */
export function shouldRunHourlyMaintenance(scheduledTime: number): boolean {
  return new Date(scheduledTime).getUTCMinutes() === 0;
}

/** Non-clobbering security headers: preserves any host-provided header verbatim and fills defaults only when absent. */
export const securityHeadersMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  const headers = new Headers(c.res.headers);
  const setIfAbsent = (name: string, value: string) => {
    if (!headers.has(name)) headers.set(name, value);
  };
  // SAMEORIGIN keeps the admin's live preview iframe working and blocks everyone else.
  setIfAbsent("X-Frame-Options", "SAMEORIGIN");
  setIfAbsent("Content-Security-Policy", "frame-ancestors 'self'; object-src 'none'; base-uri 'self'");
  setIfAbsent("X-Content-Type-Options", "nosniff");
  setIfAbsent("Referrer-Policy", "strict-origin-when-cross-origin");
  setIfAbsent("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  const url = new URL(c.req.url);
  if (url.protocol === "https:") {
    setIfAbsent("Strict-Transport-Security", "max-age=31536000");
  }
  const { status, statusText, body } = c.res;
  c.res = undefined;
  c.res = new Response(body, { status, statusText, headers });
  if (status >= 500 && !url.pathname.startsWith("/api/")) {
    safeExecutionCtx(c).waitUntil(recordTelemetry(c.env, [{ kind: "http_500", path: url.pathname }]));
  }
};

/** Delegates non-admin unmatched routes to hostAdapter.fetch before falling through to Astro. */
export function createHostFetchMiddleware(defaultHost: HostAdapter = hostAdapter): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const activeHost = c.get("host") ?? defaultHost;
    if (!activeHost.fetch) return next();
    const adminBase = (activeHost.adminBasePath ?? "/admin").replace(/\/+$/, "") || "/admin";
    const pathname = new URL(c.req.url).pathname;
    if (pathname === adminBase || pathname.startsWith(`${adminBase}/`)) return next();
    const res = await activeHost.fetch(c.req.raw, c.env as unknown as Record<string, unknown>, safeExecutionCtx(c));
    if (res) {
      c.set("hostHandled", true);
      return res;
    }
    return next();
  };
}

/** Assembles the full Sektor Worker Hono app with a given HostAdapter (defaults to site-owned hostAdapter). */
export function createWorkerApp(
  host: HostAdapter = hostAdapter,
  opts?: { includeAstro?: boolean },
): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("host", host);
    return next();
  });
  app.use(securityHeadersMiddleware);
  // Owns /api/*, /mcp, /media/*, /llms*.txt and /_sektor/*. Everything else falls through below.
  app.route("/", createSektorApp({ codeSectors: CODE_SECTORS_SERVER, host }));
  // Public HTML is served from the edge cache when content_version and locale match (see server/edge-cache.ts).
  app.use(createEdgeHtmlCache(host));
  // Host catch-all runs AFTER edgeHtmlCache and BEFORE cf()/astro().
  app.use(createHostFetchMiddleware(host));
  if (opts?.includeAstro !== false) {
    // The adapters type their context structurally against their own Env; the runtime contract is Hono's.
    app.use(cf() as unknown as MiddlewareHandler<AppEnv>);
    app.use(astro() as unknown as MiddlewareHandler<AppEnv>);
  }
  return app;
}

const app = createWorkerApp(hostAdapter);

export default {
  fetch: app.fetch,
  async scheduled(controller, env, ctx) {
    const runSektorMaintenance = () => maintenance(env);
    if (hostAdapter.scheduled) {
      const ctrl = (
        controller && typeof controller === "object"
          ? controller
          : { cron: "", scheduledTime: Date.now() }
      ) as { cron: string; scheduledTime: number };
      ctx.waitUntil(
        hostAdapter.scheduled(ctrl, env as unknown as Record<string, unknown>, ctx, runSektorMaintenance),
      );
      return;
    }
    ctx.waitUntil(runSektorMaintenance());
  },
} satisfies {
  fetch: typeof app.fetch;
  scheduled(controller: unknown, env: Env, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<void>;
};
