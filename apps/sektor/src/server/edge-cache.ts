/**
 * Edge HTML cache for public Astro pages and explicitly opted-in host routes (Cloudflare `caches.default`).
 * The key carries the normalised URL, the visitor's locale, `content_version` and optional host `cacheVersionKey`,
 * so every content write retires old entries without a purge.
 *
 * Hard Bypass Guard — NEVER cached:
 * - non-GET requests (avoids teeing null bodies on HEAD/mutations)
 * - /api, /admin, /_ops, /mcp, /media, /_sektor, /_astro, /preview, /llms* (plus custom adminBasePath)
 * - preview/draft/branch query params
 * - requests carrying Cookie, Authorization, or Cf-Access-Jwt-Assertion
 * - responses with status !== 200, Set-Cookie, Cache-Control containing private/no-store/no-cache, or non-HTML
 * - host routes unless hostAdapter.edgeCachePolicy?.shouldCachePath(pathname, req) === true
 */
import { PREVIEW_PARAM, type HostAdapter } from "@sektor/core";
import type { MiddlewareHandler } from "hono";
import { hostAdapter } from "../host/adapter";
import { safeExecutionCtx, type AppEnv } from "./http";

const SKIP_PATH = /^\/(?:api|admin|_ops|mcp|media|_sektor|_astro|preview)(?:\/|$)|^\/llms/;
const SKIP_PARAMS = [PREVIEW_PARAM, "draft", "branch", "sektor_preview"];
const NO_CACHE_DIRECTIVE = /\b(?:private|no-store|no-cache)\b/i;
export const EDGE_CACHE_CONTROL = "public, s-maxage=60, stale-while-revalidate=300";

type EdgeCache = {
  match(key: Request): Promise<Response | undefined>;
  put(key: Request, response: Response): Promise<void>;
  delete?(key: Request): Promise<boolean>;
};
const edgeCache = (): EdgeCache | null => (globalThis as { caches?: { default?: EdgeCache } }).caches?.default ?? null;

function hasAuthOrCookieHeader(req: Request): boolean {
  return Boolean(
    req.headers.get("Cookie")?.trim()
    || req.headers.get("Authorization")?.trim()
    || req.headers.get("Cf-Access-Jwt-Assertion")?.trim(),
  );
}

function isAdminPath(pathname: string, adminBasePath?: string): boolean {
  const base = (adminBasePath ?? "/admin").replace(/\/+$/, "") || "/admin";
  return pathname === base || pathname.startsWith(`${base}/`);
}

export function createEdgeHtmlCache(defaultHost: HostAdapter = hostAdapter): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const cache = edgeCache();
    const url = new URL(c.req.url);
    const activeHost = c.get("host") ?? defaultHost;

    if (
      !cache
      || c.req.method !== "GET"
      || SKIP_PATH.test(url.pathname)
      || isAdminPath(url.pathname, activeHost.adminBasePath)
      || SKIP_PARAMS.some((name) => url.searchParams.has(name))
      || hasAuthOrCookieHeader(c.req.raw)
    ) {
      return next();
    }

    const hasHostFetch = Boolean(activeHost.fetch);
    const hostApproved = Boolean(activeHost.edgeCachePolicy?.shouldCachePath?.(url.pathname, c.req.raw));
    if (hasHostFetch && !hostApproved) {
      return next();
    }

    const dbVersion = await c.env.DB
      ?.prepare("SELECT value FROM sektor_meta WHERE key = 'content_version'")
      .first<{ value: string }>()
      .catch(() => null);
    const hostVersion = activeHost.edgeCachePolicy?.cacheVersionKey?.(c.env as unknown as Record<string, unknown>);
    const versionParts = [dbVersion?.value, hostVersion].filter((v): v is string => Boolean(v && v.trim()));
    if (versionParts.length === 0) return next();

    url.searchParams.sort();
    url.hash = "";
    const locale = url.searchParams.get("lang") ?? "";
    const versionToken = `${versionParts.join(".")}.${locale.replace(/[^a-z-]/gi, "").slice(0, 12)}`;
    url.searchParams.set("__sektor_v", versionToken);

    const key = new Request(url.toString(), { method: "GET" });
    const hit = await cache.match(key).catch(() => undefined);
    if (hit) {
      const response = new Response(hit.body, hit);
      response.headers.set("X-Sektor-Cache", "HIT");
      return response;
    }

    await next();
    if (c.get("hostHandled") && !hostApproved) return;

    const res = c.res;
    if (
      !res
      || res.status !== 200
      || !res.body
      || res.headers.has("Set-Cookie")
      || NO_CACHE_DIRECTIVE.test(res.headers.get("Cache-Control") ?? "")
      || !(res.headers.get("Content-Type") ?? "").includes("text/html")
    ) {
      return;
    }

    const headers = new Headers(res.headers);
    headers.set("Cache-Control", EDGE_CACHE_CONTROL);
    headers.set("X-Sektor-Cache", "MISS");
    const [forClient, forCache] = res.body.tee();
    c.res = undefined;
    c.res = new Response(forClient, { status: res.status, statusText: res.statusText, headers });
    safeExecutionCtx(c).waitUntil(cache.put(key, new Response(forCache, { status: 200, headers })).catch(() => undefined));
  };
}

export const edgeHtmlCache: MiddlewareHandler<AppEnv> = createEdgeHtmlCache();

/** Purges specific paths from Cloudflare's default edge cache for a given origin and optional version key. */
export async function purgeEdgePaths(origin: string, paths: string[], versionKey?: string): Promise<number> {
  const cache = edgeCache();
  if (!cache || typeof cache.delete !== "function") return 0;
  let purged = 0;
  const base = origin.replace(/\/+$/, "");
  for (const rawPath of paths) {
    const path = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
    const url = new URL(base + path);
    url.searchParams.sort();
    url.hash = "";
    const candidates = [url.toString()];
    if (versionKey) {
      const versioned = new URL(url.toString());
      versioned.searchParams.set("__sektor_v", versionKey);
      candidates.push(versioned.toString());
    }
    for (const candidate of candidates) {
      const deleted = await cache.delete(new Request(candidate, { method: "GET" })).catch(() => false);
      if (deleted) purged += 1;
    }
  }
  return purged;
}
