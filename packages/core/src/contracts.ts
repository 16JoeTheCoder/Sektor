/**
 * Sektor v2 frozen contracts. Server, admin, public site and CLI all bind to this file.
 * Schemas are Zod 4; every type is inferred from its schema or declared next to it.
 */
import { z } from "zod";

/* ------------------------------------------------------------------ */
/* 1. Field, section, page and site schema                             */
/* ------------------------------------------------------------------ */

export const FIELD_TYPES = [
  "text", "textarea", "markdown", "number", "boolean", "color",
  "media", "select", "url", "array", "object", "fact_ref",
] as const;
export const fieldTypeSchema = z.enum(FIELD_TYPES);
export type FieldType = z.infer<typeof fieldTypeSchema>;

/** Keys and slugs. `keySchema` is for props/facts/fields, `slugSchema` for routes and modules. */
export const keySchema = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/);
export const slugSchema = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/);

/**
 * One editable variable.
 * - `fields` is required when type is "object".
 * - `item` is required when type is "array" (item.type may be "object" with its own `fields`).
 * - `options` is required when type is "select".
 * - `min`/`max` mean value for number, length for strings, item count for arrays.
 * - `contrastWith` on a color field names a ThemeTokens key; the admin shows live APCA Lc against it.
 */
export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  help?: string;
  placeholder?: string;
  default?: unknown;
  min?: number;
  max?: number;
  options?: { value: string; label: string }[];
  fields?: FieldDef[];
  item?: FieldDef;
  contrastWith?: string;
}
export const fieldDefSchema: z.ZodType<FieldDef> = z.lazy(() =>
  z.strictObject({
    key: keySchema,
    label: z.string().min(1).max(80),
    type: fieldTypeSchema,
    required: z.boolean().optional(),
    help: z.string().max(240).optional(),
    placeholder: z.string().max(160).optional(),
    default: z.unknown().optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    options: z.array(z.strictObject({ value: z.string().max(80), label: z.string().max(80) })).max(64).optional(),
    fields: z.array(fieldDefSchema).max(48).optional(),
    item: fieldDefSchema.optional(),
    contrastWith: z.string().max(40).optional(),
  }),
);

/** Stored value of a "media" field. `url` is `/media/<key>`, a site path or https URL; "" means unset. */
export const mediaRefSchema = z.strictObject({
  assetId: z.string().max(64).optional(),
  url: z.string().max(2048),
  alt: z.string().max(300),
  width: z.number().int().nonnegative().optional(),
  height: z.number().int().nonnegative().optional(),
  focalX: z.number().min(0).max(1).optional(),
  focalY: z.number().min(0).max(1).optional(),
});
export type MediaRef = z.infer<typeof mediaRefSchema>;

export const propsSchema = z.record(z.string(), z.unknown());
export type Props = z.infer<typeof propsSchema>;

export interface SectionSchema {
  type: string;
  label: string;
  description: string;
  icon: string;
  fields: FieldDef[];
}
export const sectionSchemaSchema: z.ZodType<SectionSchema> = z.strictObject({
  type: slugSchema,
  label: z.string().min(1).max(80),
  description: z.string().max(240),
  icon: z.string().max(40),
  fields: z.array(fieldDefSchema).max(48),
});

/**
 * A section on a page.
 * `bindings` maps an RFC 6901 pointer inside props to a fact key; the resolved fact replaces that value.
 * Strings may also embed `{{facts.<key>}}` tokens. Both are resolved by `resolveSections`.
 */
export const sectionInstanceSchema = z.strictObject({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  type: slugSchema,
  props: propsSchema,
  bindings: z.record(z.string(), keySchema).optional(),
});
export type SectionInstance = z.infer<typeof sectionInstanceSchema>;

export const seoSchema = z.strictObject({
  title: z.string().max(200),
  description: z.string().max(400),
  ogImage: z.string().max(2048).optional(),
  noindex: z.boolean().optional(),
});
export type Seo = z.infer<typeof seoSchema>;

/** A page declared in sektor.schema.json; `sections` is its seed content. */
export interface PageSchema {
  slug: string;
  title: string;
  /** Section types editors may add. Omitted means every declared type. */
  allowedSections?: string[];
  seo: Seo;
  sections: SectionInstance[];
}
export const pageSchemaSchema: z.ZodType<PageSchema> = z.strictObject({
  slug: slugSchema,
  title: z.string().min(1).max(120),
  allowedSections: z.array(slugSchema).optional(),
  seo: seoSchema,
  sections: z.array(sectionInstanceSchema).max(64),
});

export interface NavLink { label: string; href: string }
const navLinkSchema = z.strictObject({ label: z.string().min(1).max(60), href: z.string().min(1).max(2048) });

export const factValueSchema = z.union([z.string().max(2000), z.number(), z.boolean()]);
export type FactValue = z.infer<typeof factValueSchema>;
export const factSeedSchema = z.strictObject({
  key: keySchema, value: factValueSchema, type: z.enum(["text", "number", "boolean", "url"]), label: z.string().min(1).max(80),
});
export type FactSeed = z.infer<typeof factSeedSchema>;

export interface SiteSchemaManifest {
  $schema?: string;
  version: number;
  site: { name: string; tagline: string; nav: NavLink[]; navCta: NavLink; footer: { note: string; links: NavLink[] } };
  /** Seed values for the canonical facts store. */
  facts: FactSeed[];
  sections: SectionSchema[];
  pages: PageSchema[];
}
export const siteSchemaManifestSchema: z.ZodType<SiteSchemaManifest> = z.strictObject({
  $schema: z.string().optional(),
  version: z.number().int().positive(),
  site: z.strictObject({
    name: z.string().min(1).max(80),
    tagline: z.string().max(200),
    nav: z.array(navLinkSchema).max(12),
    navCta: navLinkSchema,
    footer: z.strictObject({ note: z.string().max(300), links: z.array(navLinkSchema).max(16) }),
  }),
  facts: z.array(factSeedSchema).max(200),
  sections: z.array(sectionSchemaSchema).min(1).max(64),
  pages: z.array(pageSchemaSchema).min(1).max(256),
});

/* ------------------------------------------------------------------ */
/* 2. Policy, diff and validation results                              */
/* ------------------------------------------------------------------ */

/** `path` is an RFC 6901 pointer, e.g. `/sections/0/props/headline`. */
export interface ValidationIssue { path: string; message: string }

export type CheckStatus = "pass" | "warn" | "fail";
export interface PolicyCheck {
  id: "schema" | "seo" | "alt" | "links" | "contrast" | "facts" | "ids" | "content";
  label: string;
  status: CheckStatus;
  /** Points available and earned; the report score is the rounded weighted total. */
  weight: number;
  earned: number;
  detail: string;
  path?: string;
}
export interface PolicyReport {
  /** 0..100 */
  score: number;
  /** False when any check has status "fail"; publishing is then refused with POLICY_BLOCKED. */
  passed: boolean;
  checks: PolicyCheck[];
}

/** Plain-English field diff, e.g. { label: "Hero headline", kind: "changed" }. */
export interface FieldChange {
  path: string;
  label: string;
  kind: "added" | "removed" | "changed";
  before?: unknown;
  after?: unknown;
}

export const jsonPatchOpSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("add"), path: z.string(), value: z.unknown() }),
  z.strictObject({ op: z.literal("replace"), path: z.string(), value: z.unknown() }),
  z.strictObject({ op: z.literal("test"), path: z.string(), value: z.unknown() }),
  z.strictObject({ op: z.literal("remove"), path: z.string() }),
  z.strictObject({ op: z.literal("move"), from: z.string(), path: z.string() }),
  z.strictObject({ op: z.literal("copy"), from: z.string(), path: z.string() }),
]);
export type JsonPatchOp = z.infer<typeof jsonPatchOpSchema>;
export const PATCH_LIMITS = { maxOps: 64, maxBytes: 128 * 1024 } as const;

/* ------------------------------------------------------------------ */
/* 3. Content documents                                                */
/* ------------------------------------------------------------------ */

export type PublishStatus = "draft" | "published";

/** Slug "home" is served at "/". `_rev` increments on every write; writes must send the _rev they read. */
export interface PageDoc {
  slug: string;
  title: string;
  status: PublishStatus;
  _rev: number;
  draftSections: SectionInstance[];
  liveSections: SectionInstance[];
  seo: Seo;
  launchScore: number;
  updatedAt: string;
}
/** Returned by every single-page endpoint. */
export interface PageDetail extends PageDoc { report: PolicyReport; hasUnpublishedChanges: boolean }
export interface PageSummary {
  slug: string; title: string; status: PublishStatus; _rev: number; sectionCount: number;
  launchScore: number; updatedAt: string; hasUnpublishedChanges: boolean; sectionTypes: string[];
}
export const pageCreateSchema = z.strictObject({
  slug: slugSchema, title: z.string().min(1).max(120),
  sections: z.array(sectionInstanceSchema).max(64).optional(), seo: seoSchema.optional(),
});
export const pageUpdateSchema = z.strictObject({
  _rev: z.number().int(), title: z.string().min(1).max(120).optional(),
  draftSections: z.array(sectionInstanceSchema).max(64).optional(), seo: seoSchema.optional(),
});
export type PageCreate = z.infer<typeof pageCreateSchema>;
export type PageUpdate = z.infer<typeof pageUpdateSchema>;

export interface PageRevision {
  rev: number;
  slug: string;
  title: string;
  kind: "seed" | "save" | "publish" | "restore" | "agent" | "merge";
  author: string;
  createdAt: string;
  launchScore: number;
  sections: SectionInstance[];
  seo: Seo;
  /** Changes compared with the revision before it. */
  changes: FieldChange[];
}

export const blogInputSchema = z.strictObject({
  slug: slugSchema,
  title: z.string().min(1).max(160),
  excerpt: z.string().max(400),
  body: z.string().max(200_000),
  cover: mediaRefSchema.nullable(),
  tags: z.array(z.string().min(1).max(40)).max(12),
  author: z.string().max(80),
  seo: seoSchema,
});
export const blogUpdateSchema = blogInputSchema.partial().extend({ _rev: z.number().int() });
export type BlogInput = z.infer<typeof blogInputSchema>;
export type BlogUpdate = z.infer<typeof blogUpdateSchema>;
export interface BlogPost extends BlogInput {
  status: PublishStatus; _rev: number; seoScore: number; readingMinutes: number;
  publishedAt: string | null; updatedAt: string;
}

export interface MediaAsset {
  id: string; r2Key: string; url: string; contentHash: string; filename: string; mime: string;
  bytes: number; width: number; height: number;
  /** width / height, rounded to 4 decimals; 0 when unknown. */
  aspectRatio: number;
  /** 0..1 from the top-left corner. */
  focalX: number; focalY: number;
  alt: string; tags: string[];
  /** Page slugs, plus `blog/<slug>` for posts. Computed live on read. */
  usedIn: string[];
  createdAt: string;
}
export const mediaUpdateSchema = z.strictObject({
  focalX: z.number().min(0).max(1).optional(), focalY: z.number().min(0).max(1).optional(),
  alt: z.string().max(300).optional(), tags: z.array(z.string().min(1).max(40)).max(16).optional(),
  filename: z.string().min(1).max(160).optional(),
});
export type MediaUpdate = z.infer<typeof mediaUpdateSchema>;
export const MEDIA_LIMITS = { maxBytes: 10 * 1024 * 1024, freeQuotaBytes: 10 * 1024 ** 3 } as const;
export const MEDIA_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif", "image/svg+xml"] as const;

export interface FactRecord {
  key: string; value: FactValue; type: "text" | "number" | "boolean" | "url";
  label: string; usedInPages: string[]; updatedAt: string;
}
/** PUT /api/settings/facts upserts the listed facts and deletes the keys in `remove`. */
export const factsUpdateSchema = z.strictObject({
  facts: z.array(factSeedSchema).max(200),
  remove: z.array(keySchema).max(200).optional(),
});
export type FactsUpdate = z.infer<typeof factsUpdateSchema>;

/* ------------------------------------------------------------------ */
/* 4. Modules                                                          */
/* ------------------------------------------------------------------ */

export const BUILT_IN_MODULES = ["dashboard", "pages", "media", "blog", "settings", "agents"] as const;
export type ModuleGroup = "workspace" | "content" | "system" | "custom";
/** `icon` is a lucide-react icon name in PascalCase, e.g. "LayoutDashboard". Unknown names fall back to "Box". */
export interface ModuleManifest {
  id: string; slug: string; label: string; icon: string; group: ModuleGroup; enabled: boolean;
  sortOrder: number; builtIn: boolean; fields: FieldDef[]; config: Record<string, unknown>;
  /** 0 for built-ins. */
  recordCount: number;
}
export const moduleCreateSchema = z.strictObject({
  slug: slugSchema, label: z.string().min(1).max(60), icon: z.string().max(40).default("Box"),
  fields: z.array(fieldDefSchema).min(1).max(48), config: z.record(z.string(), z.unknown()).default({}),
});
export type ModuleCreate = z.input<typeof moduleCreateSchema>;
/** Built-ins accept label, icon, enabled, sortOrder and config only. "dashboard" and "settings" cannot be disabled. */
export const moduleUpdateSchema = z.strictObject({
  label: z.string().min(1).max(60).optional(), icon: z.string().max(40).optional(), enabled: z.boolean().optional(),
  sortOrder: z.number().int().optional(), fields: z.array(fieldDefSchema).min(1).max(48).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});
export type ModuleUpdate = z.infer<typeof moduleUpdateSchema>;
export interface ModuleRecord {
  id: string; moduleSlug: string; data: Props; _rev: number; status: PublishStatus; updatedAt: string;
}
export const recordCreateSchema = z.strictObject({ data: propsSchema, status: z.enum(["draft", "published"]).default("published") });
export const recordUpdateSchema = z.strictObject({ _rev: z.number().int(), data: propsSchema.optional(), status: z.enum(["draft", "published"]).optional() });
export type RecordCreate = z.input<typeof recordCreateSchema>;
export type RecordUpdate = z.infer<typeof recordUpdateSchema>;

/* ------------------------------------------------------------------ */
/* 5. Theme                                                            */
/* ------------------------------------------------------------------ */

const hexSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const THEME_FONTS = ["Space Grotesk", "Inter", "JetBrains Mono", "System"] as const;
export const themeTokensSchema = z.strictObject({
  canvas: hexSchema, surface: hexSchema, ink: hexSchema, muted: hexSchema,
  accent: hexSchema, accentInk: hexSchema, border: hexSchema,
  /** px */
  radius: z.number().min(0).max(32),
  fontDisplay: z.enum(THEME_FONTS), fontBody: z.enum(THEME_FONTS),
});
export type ThemeTokens = z.infer<typeof themeTokensSchema>;
export interface ContrastCheck { id: string; label: string; fg: keyof ThemeTokens; bg: keyof ThemeTokens; lc: number; required: number; pass: boolean }
export interface ThemeState { tokens: ThemeTokens; _rev: number; updatedAt: string; contrast: ContrastCheck[] }
export const themeUpdateSchema = z.strictObject({ _rev: z.number().int(), tokens: themeTokensSchema });

export const DEFAULT_THEME: ThemeTokens = {
  canvas: "#070C17", surface: "#0F1830", ink: "#F1F5FB", muted: "#B4C1D6", accent: "#6CB0FF",
  accentInk: "#04101F", border: "#22314F", radius: 10, fontDisplay: "Space Grotesk", fontBody: "Inter",
};
/** Body text needs |Lc| >= 60; display text and accents need |Lc| >= 45. Saving a failing theme returns CONTRAST_BLOCKED. */
export const THEME_CONTRAST_PAIRS: readonly { id: string; label: string; fg: keyof ThemeTokens; bg: keyof ThemeTokens; required: number }[] = [
  { id: "ink-canvas", label: "Text on canvas", fg: "ink", bg: "canvas", required: 60 },
  { id: "ink-surface", label: "Text on surface", fg: "ink", bg: "surface", required: 60 },
  { id: "muted-canvas", label: "Muted text on canvas", fg: "muted", bg: "canvas", required: 60 },
  { id: "muted-surface", label: "Muted text on surface", fg: "muted", bg: "surface", required: 60 },
  { id: "accent-canvas", label: "Accent on canvas", fg: "accent", bg: "canvas", required: 45 },
  { id: "accent-surface", label: "Accent on surface", fg: "accent", bg: "surface", required: 45 },
  { id: "accentInk-accent", label: "Button label on accent", fg: "accentInk", bg: "accent", required: 45 },
];

/* ------------------------------------------------------------------ */
/* 6. Auth, tokens, users                                              */
/* ------------------------------------------------------------------ */

/** owner: everything. editor: content, media, agents. viewer: read only. */
export const roleSchema = z.enum(["owner", "editor", "viewer"]);
export type Role = z.infer<typeof roleSchema>;
export interface AuthUser { id: string; email: string; name: string; role: Role; createdAt: string; lastLoginAt: string | null }
const emailSchema = z.email().max(254);
const passwordSchema = z.string().min(10).max(200);
export const setupSchema = z.strictObject({ email: emailSchema, password: passwordSchema, name: z.string().min(1).max(80) });
export const loginSchema = z.strictObject({ email: emailSchema, password: z.string().min(1).max(200) });
export const userCreateSchema = setupSchema.extend({ role: roleSchema });
/** POST /api/settings/users/:id/password — also signs that user out everywhere. */
export const passwordResetSchema = z.strictObject({ password: passwordSchema });
export interface AuthStatus { needsSetup: boolean; authenticated: boolean }

export const TOKEN_SCOPES = ["mcp:tools:sektor", "admin:write"] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];
export interface ApiTokenInfo { id: string; name: string; prefix: string; scopes: TokenScope[]; createdAt: string; lastUsedAt: string | null }
export const tokenCreateSchema = z.strictObject({ name: z.string().min(1).max(80), scopes: z.array(z.enum(TOKEN_SCOPES)).min(1) });
/** `token` (sk_live_…) is returned once, on creation, and never again. */
export interface ApiTokenCreated extends ApiTokenInfo { token: string }

/* ------------------------------------------------------------------ */
/* 7. Agents: snapshots, branches, sentinel                            */
/* ------------------------------------------------------------------ */

export interface SnapshotRecord {
  id: string;
  /** e.g. `page:home`, `theme`, `facts`, `blog:launch-notes`, `module:catalogue/<recordId>` */
  target: string;
  label: string;
  author: string;
  ops: JsonPatchOp[];
  reverseOps: JsonPatchOp[];
  changes: FieldChange[];
  revBefore: number;
  revAfter: number;
  scoreBefore: number | null;
  scoreAfter: number | null;
  /** Estimated tokens saved against resending the whole document. */
  tokensSaved: number;
  rolledBackAt: string | null;
  createdAt: string;
}
export interface MergeConflict { path: string; base: unknown; ours: unknown; theirs: unknown }
export interface BranchRecord {
  slug: string; label: string; status: "open" | "merged"; createdAt: string; updatedAt: string;
  entries: { pageSlug: string; baseRev: number; changes: FieldChange[]; conflicts: MergeConflict[] }[];
  /** Signed `/<slug>?branch=…&exp=…&sig=…` links, one per entry. */
  previewUrls: string[];
}
export const branchCreateSchema = z.strictObject({ slug: slugSchema, label: z.string().min(1).max(80), pages: z.array(slugSchema).min(1).max(20) });
/** `strategy` decides conflicting paths; without it, conflicts return MERGE_CONFLICT with MergeConflict[] in details. */
export const branchMergeSchema = z.strictObject({ strategy: z.enum(["ours", "theirs"]).optional() });

export type BreakageKind = "http_500" | "broken_media" | "schema_error" | "client_error" | "broken_link";
/** A cluster of one real fault. `brief` is an agent-ready summary of at most 250 tokens. */
export interface RepairPacket {
  id: string; kind: BreakageKind; path: string; title: string; count: number; firstSeen: string; lastSeen: string;
  brief: string;
  /** One-click fix the admin can offer: open a page, open media, or just resolve. */
  fix: { label: string; href: string | null };
  status: "open" | "resolved";
}
export const telemetryEventSchema = z.strictObject({
  kind: z.enum(["pageview", "vital", "http_404", "http_500", "broken_media", "schema_error", "client_error", "broken_link"]),
  path: z.string().max(2048),
  /** Milliseconds for pageview and vital events. */
  ms: z.number().nonnegative().max(120_000).optional(),
  detail: z.string().max(500).optional(),
});
export type TelemetryEvent = z.infer<typeof telemetryEventSchema>;
export const sentinelConfigSchema = z.strictObject({
  enabled: z.boolean(),
  /** Extra case-insensitive substrings to drop. */
  customPatterns: z.array(z.string().min(2).max(80)).max(50),
  /** Genuine faults in a cluster before it becomes an alert. */
  alertThreshold: z.number().int().min(1).max(100),
});
export type SentinelConfig = z.infer<typeof sentinelConfigSchema>;
export interface SentinelState { config: SentinelConfig; packets: RepairPacket[]; droppedTotal: number; builtInPatterns: string[] }

/* ------------------------------------------------------------------ */
/* 8. Dashboards                                                       */
/* ------------------------------------------------------------------ */

/** `day` is YYYY-MM-DD, oldest first, always 14 points. */
export interface DayPoint { day: string; views: number; p50: number; p95: number; mcpCalls: number; tokensSaved: number }
export interface Kpi { value: number; deltaPct: number; spark: number[] }
export interface DashboardOverview {
  siteName: string;
  /** Average launch score, minus penalties for open breakages. */
  healthScore: number;
  /** 0..100 share of passing theme contrast pairs. */
  apcaPassRate: number;
  kpis: { pages: Kpi; media: Kpi & { bytes: number; quotaBytes: number }; latencyP95: Kpi; tokenSavings: Kpi };
  series: DayPoint[];
  /** Modelled cost of one task: Sektor's 5 tools against a 26-tool CMS server. */
  tokenComparison: { task: string; sektor: number; naive: number }[];
  footprint: { slug: string; label: string; count: number }[];
  /** Genuine open breakages only. Empty means nominal. */
  alerts: RepairPacket[];
  recent: { id: string; action: string; target: string; actor: string; at: string }[];
  /** True while any part of `series` is seeded sample telemetry; the UI must label it. */
  sampleData: boolean;
}
export interface AgentsOverview {
  briefTokens: number; briefBudget: number; briefPreview: string;
  tools: { name: McpToolName; description: string; calls14d: number }[];
  latencySpark: number[];
  activeBranches: number;
  commits: { day: string; commits: number; tokensSaved: number }[];
  mcpUrl: string;
  sampleData: boolean;
}

/* ------------------------------------------------------------------ */
/* 9. MCP                                                              */
/* ------------------------------------------------------------------ */

export const MCP_TOOLS = ["site_brief", "cms_read", "cms_patch", "cms_verify", "cms_memory"] as const;
export type McpToolName = (typeof MCP_TOOLS)[number];
export const BRIEF_TOKEN_BUDGET = 380;

/**
 * POST /mcp (Streamable HTTP, JSON-RPC 2.0, JSON responses). Auth: `Bearer` token with scope mcp:tools:sektor,
 * or a signed-in owner/editor session from the same origin (used by the admin playground).
 * Tool results carry `structuredContent` plus the same JSON as one text content item.
 */
export const mcpInputs = {
  site_brief: z.strictObject({ refresh: z.boolean().optional() }),
  cms_read: z.strictObject({
    target: z.enum(["pages", "page", "section", "facts", "theme", "schema", "media", "blog", "post", "modules", "records"]),
    /** Page, post or module slug. */
    slug: z.string().max(64).optional(),
    /** Section id, or section type when target is "schema". */
    id: z.string().max(64).optional(),
    draft: z.boolean().optional(), format: z.enum(["json", "markdown"]).optional(), limit: z.number().int().min(1).max(50).optional(),
  }),
  cms_patch: z.strictObject({
    /** Ops apply to: page → {title, seo, sections}; theme → ThemeTokens; post → BlogInput; record → data. */
    mode: z.enum(["page", "theme", "post", "record"]),
    slug: z.string().max(64).optional(),
    /** Record id for mode "record". Omit it (with an `add` at path "") to create one. */
    id: z.string().max(64).optional(),
    _rev: z.number().int(),
    ops: z.array(jsonPatchOpSchema).min(1).max(PATCH_LIMITS.maxOps),
    dryRun: z.boolean().optional(),
    publish: z.boolean().optional(),
    /** Write to this open branch instead of the draft. */
    branch: slugSchema.optional(),
    label: z.string().max(80).optional(),
  }),
  cms_verify: z.strictObject({ scope: z.enum(["site", "page", "theme"]), slug: z.string().max(64).optional() }),
  cms_memory: z.strictObject({
    action: z.enum(["query", "write_decision", "forget", "update_fact", "branch_list", "branch_create", "branch_merge", "branch_discard", "flight_sessions", "flight_rollback", "sentinel_list", "module_config"]),
    /** Search text for query. */
    query: z.string().max(200).optional(),
    /** Decision topic, fact key, branch slug or module slug. */
    key: z.string().max(64).optional(),
    /** Decision text, fact value, or module config object. */
    value: z.unknown().optional(),
    /** Snapshot or decision id. */
    id: z.string().max(64).optional(),
    pages: z.array(slugSchema).max(20).optional(),
    strategy: z.enum(["ours", "theirs"]).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  }),
} as const;
/** structuredContent of cms_patch. `snapshotId` is null for a dry run or a branch write. */
export interface PatchResult { dryRun: boolean; committed: boolean; published: boolean; snapshotId: string | null; _rev: number; changes: FieldChange[]; report: PolicyReport | null; scoreDelta: number }

/* ------------------------------------------------------------------ */
/* 10. REST envelope and route map                                     */
/* ------------------------------------------------------------------ */

export type ErrorCode =
  | "BAD_REQUEST" | "VALIDATION" | "UNAUTHORIZED" | "FORBIDDEN" | "CSRF" | "NOT_FOUND" | "CONFLICT" | "REV_CONFLICT"
  | "POLICY_BLOCKED" | "CONTRAST_BLOCKED" | "MERGE_CONFLICT" | "TOO_LARGE" | "UNSUPPORTED_MEDIA" | "RATE_LIMITED" | "SETUP_DONE" | "INTERNAL";
export interface ApiError { code: ErrorCode; message: string; details?: unknown }
export type ApiOk<T> = { ok: true; data: T };
export type ApiFail = { ok: false; error: ApiError };
export type ApiResponse<T> = ApiOk<T> | ApiFail;

export interface PublicSite { manifest: Pick<SiteSchemaManifest, "site">; theme: ThemeTokens; facts: Record<string, FactValue>; pages: { slug: string; title: string }[] }
/** Sections are already resolved (bindings and {{facts.*}} applied). */
export interface PublicPage { slug: string; title: string; seo: Seo; sections: SectionInstance[]; updatedAt: string; draft: boolean }
export type PublicPost = Omit<BlogPost, "_rev" | "seoScore">;

/**
 * Every REST route: `body` is the request JSON, `res` is `data` in the success envelope.
 * `:id` and `:slug` are path params. Statuses: 200, 201 on create, 400/401/403/404/409/413/415/422/429/500.
 * A Bearer token with scope admin:write is accepted on all /api routes except /api/tokens and /api/settings/users.
 * Cookie mutations require a same-origin `Origin` header (CSRF otherwise); Bearer requests do not.
 */
export interface ApiRoutes {
  "GET /api/auth/status": { res: AuthStatus };
  "POST /api/auth/setup": { body: z.infer<typeof setupSchema>; res: AuthUser };
  "POST /api/auth/login": { body: z.infer<typeof loginSchema>; res: AuthUser };
  "POST /api/auth/logout": { res: { signedOut: true } };
  "GET /api/auth/me": { res: AuthUser };

  "GET /api/tokens": { res: ApiTokenInfo[] };
  "POST /api/tokens": { body: z.infer<typeof tokenCreateSchema>; res: ApiTokenCreated };
  "DELETE /api/tokens/:id": { res: { deleted: true } };

  "GET /api/dashboard/overview": { res: DashboardOverview };

  /** Sorted by sortOrder; includes disabled modules. */
  "GET /api/modules": { res: ModuleManifest[] };
  "POST /api/modules": { body: ModuleCreate; res: ModuleManifest };
  "PUT /api/modules/:slug": { body: ModuleUpdate; res: ModuleManifest };
  /** Custom modules only; deletes its records too. */
  "DELETE /api/modules/:slug": { res: { deleted: true } };
  "POST /api/modules/reorder": { body: { slugs: string[] }; res: ModuleManifest[] };
  /** ?q= &limit= &offset= */
  "GET /api/modules/:slug/records": { res: { records: ModuleRecord[]; total: number } };
  "POST /api/modules/:slug/records": { body: RecordCreate; res: ModuleRecord };
  "PUT /api/modules/:slug/records/:id": { body: RecordUpdate; res: ModuleRecord };
  "DELETE /api/modules/:slug/records/:id": { res: { deleted: true } };

  "GET /api/pages": { res: PageSummary[] };
  "POST /api/pages": { body: PageCreate; res: PageDetail };
  "GET /api/pages/:slug": { res: PageDetail };
  "PUT /api/pages/:slug": { body: PageUpdate; res: PageDetail };
  "DELETE /api/pages/:slug": { res: { deleted: true } };
  /** Copies draftSections to liveSections. 422 POLICY_BLOCKED (details: PolicyReport) when the report fails. */
  "POST /api/pages/:slug/publish": { body: { _rev: number }; res: PageDetail };
  /** Newest first, at most 50. */
  "GET /api/pages/:slug/revisions": { res: PageRevision[] };
  /** Restores into the draft; `publish: true` also makes it live. */
  "POST /api/pages/:slug/revisions/:rev/restore": { body: { publish?: boolean }; res: PageDetail };
  "GET /api/schemas": { res: SiteSchemaManifest };
  /** Adds new pages and updates section schemas; never deletes pages or overwrites edited content. */
  "POST /api/schemas/sync": { body: SiteSchemaManifest; res: { added: string[]; changed: string[]; removed: string[] } };

  "GET /api/media": { res: { assets: MediaAsset[]; totalBytes: number; quotaBytes: number } };
  /** Multipart field "file" (optional "alt"), or a raw binary body with Content-Type and X-Filename. 200 + deduped when the hash exists. */
  "POST /api/media": { res: { asset: MediaAsset; deduped: boolean } };
  "PUT /api/media/:id": { body: MediaUpdate; res: MediaAsset };
  /** 409 CONFLICT (details: usedIn) while in use, unless ?force=1. */
  "DELETE /api/media/:id": { res: { deleted: true } };

  "GET /api/blog": { res: BlogPost[] };
  "GET /api/blog/:slug": { res: BlogPost };
  "POST /api/blog": { body: BlogInput; res: BlogPost };
  "PUT /api/blog/:slug": { body: BlogUpdate; res: BlogPost };
  "DELETE /api/blog/:slug": { res: { deleted: true } };
  "POST /api/blog/:slug/publish": { body: { _rev: number; unpublish?: boolean }; res: BlogPost };

  "GET /api/settings/theme": { res: ThemeState };
  "PUT /api/settings/theme": { body: z.infer<typeof themeUpdateSchema>; res: ThemeState };
  "GET /api/settings/facts": { res: FactRecord[] };
  "PUT /api/settings/facts": { body: FactsUpdate; res: { facts: FactRecord[]; affectedPages: string[] } };
  "GET /api/settings/users": { res: AuthUser[] };
  "POST /api/settings/users": { body: z.infer<typeof userCreateSchema>; res: AuthUser };
  "POST /api/settings/users/:id/password": { body: z.infer<typeof passwordResetSchema>; res: { reset: true } };
  /** The last owner cannot be deleted. */
  "DELETE /api/settings/users/:id": { res: { deleted: true } };

  "GET /api/agents/overview": { res: AgentsOverview };
  "GET /api/agents/snapshots": { res: SnapshotRecord[] };
  "POST /api/agents/rollback/:id": { res: SnapshotRecord };
  "GET /api/agents/branches": { res: BranchRecord[] };
  "POST /api/agents/branches": { body: z.infer<typeof branchCreateSchema>; res: BranchRecord };
  "POST /api/agents/branches/:slug/merge": { body: z.infer<typeof branchMergeSchema>; res: { merged: true; pages: string[] } };
  "DELETE /api/agents/branches/:slug": { res: { deleted: true } };
  "GET /api/agents/sentinel": { res: SentinelState };
  "POST /api/agents/sentinel": { body: SentinelConfig; res: SentinelState };
  "POST /api/agents/sentinel/purge-noise": { res: { purged: number } };
  "POST /api/agents/sentinel/:id/resolve": { res: { resolved: true } };

  "GET /api/public/site": { res: PublicSite };
  /** ?draft=1 needs a session. `Accept: text/markdown` returns Markdown without the envelope. */
  "GET /api/public/pages/:slug": { res: PublicPage };
  "GET /api/public/blog": { res: PublicPost[] };
  "GET /api/public/blog/:slug": { res: PublicPost };
  /** Body: one event or an array of at most 20. Always 202. */
  "POST /_sektor/telemetry": { body: TelemetryEvent | TelemetryEvent[]; res: { accepted: number; dropped: number } };
}
export type RouteKey = keyof ApiRoutes;
export type RouteRes<K extends RouteKey> = ApiRoutes[K]["res"];
export type RouteBody<K extends RouteKey> = ApiRoutes[K] extends { body: infer B } ? B : undefined;

/* ------------------------------------------------------------------ */
/* 11. In-process boundaries                                           */
/* ------------------------------------------------------------------ */

/**
 * Exported by `apps/sektor/src/server/public.ts` as
 * `createPublicLoader(env: Env, request: Request): PublicLoader`.
 * Astro pages call it directly (same Worker, no fetch). `env` comes from "cloudflare:workers".
 */
export interface PublicLoader {
  site(): Promise<PublicSite>;
  /** Live content, or the draft when `draft` is true and canPreview() holds, or a signed branch when the request URL carries one. */
  page(slug: string, options?: { draft?: boolean }): Promise<PublicPage | null>;
  posts(): Promise<PublicPost[]>;
  post(slug: string, options?: { draft?: boolean }): Promise<PublicPost | null>;
  /** True when the request has a valid session cookie. */
  canPreview(): Promise<boolean>;
}

/** Pure functions exported by "@sektor/core"; safe to use in the browser. */
export interface CoreEngine {
  /** Signed APCA Lc. Accepts #rgb, #rrggbb, rgb() and hsl(). */
  apcaContrast(fg: string, bg: string): number;
  checkTheme(tokens: ThemeTokens): ContrastCheck[];
  validateFields(fields: FieldDef[], data: Props, basePath?: string): ValidationIssue[];
  hydrateDefaults(fields: FieldDef[], data?: Props): Props;
  resolveSections(sections: SectionInstance[], facts: Record<string, FactValue>): SectionInstance[];
  diffSections(before: SectionInstance[], after: SectionInstance[], schemas: SectionSchema[]): FieldChange[];
  evaluatePage(input: { title: string; seo: Seo; sections: SectionInstance[]; schemas: SectionSchema[]; facts: Record<string, FactValue>; theme: ThemeTokens; knownPaths: string[] }): PolicyReport;
  evaluatePost(post: Pick<BlogInput, "title" | "excerpt" | "body" | "cover" | "seo">): PolicyReport;
  estimateTokens(text: string): number;
}

/* ------------------------------------------------------------------ */
/* 12. Live preview protocol (window.postMessage, same origin only)    */
/* ------------------------------------------------------------------ */

/** Admin → iframe. Sections are the raw draft; the iframe resolves them with `facts`. */
export interface PreviewUpdateMessage {
  type: "SEKTOR_PREVIEW_UPDATE"; slug: string; sections: SectionInstance[]; facts: Record<string, FactValue>;
  theme?: ThemeTokens; selectedId?: string | null;
}
/** iframe → Admin when a section is clicked. */
export interface SectionSelectMessage { type: "SEKTOR_SECTION_SELECT"; slug: string; sectionId: string }
/** iframe → Admin once its listener is attached; the admin answers with an update. */
export interface PreviewReadyMessage { type: "SEKTOR_PREVIEW_READY"; slug: string }
export type PreviewMessage = PreviewUpdateMessage | SectionSelectMessage | PreviewReadyMessage;
/** Public pages run in preview mode when the URL has `?sektor_preview=1` and the visitor has a session. */
export const PREVIEW_PARAM = "sektor_preview";
