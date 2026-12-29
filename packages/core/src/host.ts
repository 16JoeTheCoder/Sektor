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

/** Who is running a host action, so the host can apply its own permissions. Never trust an action run without one. */
export interface HostActor {
  kind: "user" | "token";
  role: Role;
  label: string;
  /** Signed-in people only. */
  email?: string;
  /** Tokens only: the user a personal token acts as, or null for a site token an owner minted. */
  ownerUserId?: string | null;
}

export interface HostMcpAction {
  namespace: string;            // e.g. "abbayouth"
  name: string;                 // e.g. "shop_catalog"
  description: string;          // concise (< 120 chars) for L1 discovery
  kind: "read" | "write";       // "read" -> cms_read, "write" -> cms_patch
  inputSchema: Record<string, unknown>;
  requiredRole?: Role;
  /** For "write" actions that also list or look things up: true when these args change nothing, so the Agent runs them without asking. */
  isReadCall?: (args: Record<string, unknown>) => boolean;
  handler: (
    args: Record<string, unknown>,
    env: Record<string, unknown>,
    ctx: { waitUntil(p: Promise<unknown>): void; actor?: HostActor },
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

export interface HostMediaItem {
  /** Opaque, URL-safe ([A-Za-z0-9_-]). */
  id: string;
  name: string;
  group: string;
  url: string;
  bytes?: number;
  /** Responsive copies behind this one entry; replacing updates them all. */
  sizes?: number;
  replaceable: boolean;
  restorable?: boolean;
  /** Shown before replacing, e.g. how long visitors may still see the old file. */
  note?: string;
}

/** The site's real images. Refuse with an Error carrying a 4xx `status`; apply your own permissions from ctx.actor. */
export interface HostMediaAdapter {
  list: (env: Record<string, unknown>, ctx: { waitUntil(p: Promise<unknown>): void; actor?: HostActor }) => Promise<HostMediaItem[]>;
  replace: (
    env: Record<string, unknown>,
    id: string,
    file: { bytes: Uint8Array; mime: string; width: number; height: number },
    ctx: { waitUntil(p: Promise<unknown>): void; actor?: HostActor },
  ) => Promise<HostMediaItem>;
  restore?: (env: Record<string, unknown>, id: string, ctx: { waitUntil(p: Promise<unknown>): void; actor?: HostActor }) => Promise<HostMediaItem>;
}

export interface HostPage {
  /** URL-safe ([A-Za-z0-9_-]). */
  id: string;
  title: string;
  /** Public address, same origin. */
  path: string;
  /** Framable preview (drafts allowed) and the site's own editor. */
  previewUrl?: string;
  editUrl?: string;
  drafts?: number;
  /** Listed in SEO; "editable" when updateSeo accepts it. */
  seo?: "listed" | "editable";
}

export interface HostStat { label: string; value: string; hint?: string; href?: string }

/** The site's real pages and figures, shown in Pages, SEO and the Dashboard. Apply your own permissions from ctx.actor. */
export interface HostSiteAdapter {
  pages: (env: Record<string, unknown>, ctx: { waitUntil(p: Promise<unknown>): void; actor?: HostActor }) => Promise<HostPage[]>;
  stats?: (env: Record<string, unknown>, ctx: { waitUntil(p: Promise<unknown>): void; actor?: HostActor }) => Promise<HostStat[]>;
  updateSeo?: (env: Record<string, unknown>, id: string, seo: { title: string; description: string }, ctx: { waitUntil(p: Promise<unknown>): void; actor?: HostActor }) => Promise<void>;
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
  /** The site's own pages. Redirect rules may not take them over. A trailing slash covers everything below it. */
  protectedPaths?: string[];
  /** Link the site's real pages, search listings and figures into the admin. */
  site?: HostSiteAdapter;
  /** Show the site's own images in Media, and let them be replaced there. */
  media?: HostMediaAdapter;
  /** Extra non-sektor D1 table names to include in unified R2 snapshots. */
  backupTables?: string[];
  /** Opt-in edge HTML cache rules for host routes. */
  edgeCachePolicy?: HostEdgeCachePolicy;
  /** Optional host-specific diagnostics returned by /api/host/doctor. */
  healthChecks?: (env: Record<string, unknown>) => Promise<HostDoctorCheck[]>;
}
