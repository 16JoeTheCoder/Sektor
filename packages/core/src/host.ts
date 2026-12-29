/**
 * Sektor v2.5.0 frozen HostAdapter contract.
 * Enables any existing Cloudflare Worker site to attach cleanly to Sektor
 * entirely inside siteOwnedPaths without modifying corePaths.
 */
import type { Role } from "./contracts";

export interface HostAdminPanel {
  id: string;
  label: string;
  group?: string;               // e.g. "AbbaYouth Ops", "aboveALL"
  icon?: string;                // lucide icon name
  requiredRole?: Role;          // strictly "owner" | "editor" | "viewer"
  requiredHostRoles?: string[]; // optional host-side role allowlist (any match passes)
  mode: "iframe" | "react";
  src?: string;                 // same-origin path for iframe mode, e.g. "/_ops/scan"
  popoutUrl?: string;           // direct fullscreen shortcut, e.g. "/scan"
  iframeAllow?: string;         // e.g. "camera; clipboard-write"
  order?: number;
}

export interface HostMcpAction {
  namespace: string;            // e.g. "abbayouth"
  name: string;                 // e.g. "shop_catalog"
  description: string;          // concise (< 120 chars) for L1 discovery
  kind: "read" | "write";       // "read" -> cms_read, "write" -> cms_patch
  inputSchema: Record<string, unknown>;
  requiredRole?: Role;
  handler: (
    args: Record<string, unknown>,
    env: Record<string, unknown>,
    ctx: { waitUntil(p: Promise<unknown>): void },
  ) => Promise<unknown>;
}

export interface HostAuthIdentity {
  email: string;
  name?: string;
  sektorRole: Role;             // strictly "owner" | "editor" | "viewer"
  hostRoles: string[];
  provider: "cf-access" | "custom";
}

export interface HostEdgeCachePolicy {
  /** Only host paths returning true are eligible for Sektor edgeHtmlCache. Default: false. */
  shouldCachePath?: (pathname: string, req: Request) => boolean;
  /** Optional version key (e.g. env.CF_VERSION_METADATA?.id) included in cache keys. */
  cacheVersionKey?: (env: Record<string, unknown>) => string | undefined;
}

export interface HostDoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface HostDoctorReport {
  version: string;
  hostId: string;
  hostName: string;
  adminPanelsCount: number;
  mcpActionsCount: number;
  mcpToolCount: number;
  briefTokenBudget: number;
  backupTablesCount: number;
  d1Collisions: string[];
  hostChecks: HostDoctorCheck[];
}

export interface HostAdapter {
  id: string;
  name: string;
  /** Route prefix where Sektor Admin mounts. Default: "/admin" */
  adminBasePath?: string;
  /** When true, Sektor yields /robots.txt and /sitemap.xml to hostAdapter.fetch. */
  ownsSeo?: boolean;
  /** Routes Sektor's CSRF/Origin guard must NOT intercept. */
  csrfBypassPrefixes?: string[];
  /**
   * Unmatched /api/* handler. MUST run WITHOUT triggering Sektor's requireAuth or KNOWN_API 404
   * so public host APIs (e.g. /api/register, /api/shop/stock, /api/mcp) are NOT blocked.
   */
  apiFallback?: (
    req: Request,
    env: Record<string, unknown>,
    ctx: { waitUntil(p: Promise<unknown>): void },
  ) => Promise<Response | null>;
  /** Fallback for /media/* when a key fails isMediaKey() OR is not found in Sektor's R2/D1 media store. */
  mediaFallback?: (
    req: Request,
    env: Record<string, unknown>,
    ctx: { waitUntil(p: Promise<unknown>): void },
  ) => Promise<Response | null>;
  /** Host page/catch-all handler (runs AFTER edgeHtmlCache and BEFORE cf()/astro()). */
  fetch?: (
    req: Request,
    env: Record<string, unknown>,
    ctx: { waitUntil(p: Promise<unknown>): void },
  ) => Promise<Response | null>;
  /** Host scheduled handler; receives runSektorMaintenance callback so 1 cron can drive both. */
  scheduled?: (
    controller: { cron: string; scheduledTime: number },
    env: Record<string, unknown>,
    ctx: { waitUntil(p: Promise<unknown>): void },
    runSektorMaintenance: () => Promise<void>,
  ) => Promise<void>;
  /** Map external auth (e.g. Cloudflare Access JWT) to a Sektor identity. */
  authBridge?: (req: Request, env: Record<string, unknown>) => Promise<HostAuthIdentity | null>;
  /** Register host ops consoles into Sektor's /admin sidebar. */
  adminPanels?: HostAdminPanel[];
  /** Register host actions into Sektor's cms_read / cms_patch L1/L2 dispatcher. */
  mcpActions?: HostMcpAction[];
  /** Extra non-sektor D1 table names to include in unified R2 snapshots. */
  backupTables?: string[];
  /** Opt-in edge HTML cache rules for host routes. */
  edgeCachePolicy?: HostEdgeCachePolicy;
  /** Optional host-specific diagnostics returned by /api/host/doctor. */
  healthChecks?: (env: Record<string, unknown>) => Promise<HostDoctorCheck[]>;
}
