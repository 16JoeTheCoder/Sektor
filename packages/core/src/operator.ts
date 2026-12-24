/**
 * Sektor Operator core: lean system prompt, the ten internal tool schemas, the permission policy and the
 * Live Follow-Along focus mapping. Pure functions, safe in the browser and the Worker.
 */
import {
  OPERATOR_TOOLS,
  type AgentFocusTarget, type OperatorMode, type OperatorRisk, type OperatorToolCall, type OperatorToolName,
} from "./contracts";

/* ---------------------------- tool schemas ---------------------------- */

type JsonSchema = Record<string, unknown>;
const str = (description: string, extra: JsonSchema = {}): JsonSchema => ({ type: "string", description, ...extra });
const num = (description: string): JsonSchema => ({ type: "integer", description });
const obj = (description: string): JsonSchema => ({ type: "object", description, additionalProperties: true });
const tool = (name: OperatorToolName, description: string, actions: string[], properties: JsonSchema, required: string[] = []) => ({
  name,
  description,
  input_schema: {
    type: "object",
    properties: { action: { type: "string", enum: actions }, ...properties },
    required: ["action", ...required],
    additionalProperties: false,
  },
});

/** Twelve tools, each a small action router, so a weak model still sees a short list. */
export const OPERATOR_TOOL_SCHEMAS = [
  tool("pages", "Read, create, edit and delete pages. patch takes RFC 6902 ops on {title, seo, sections} and the _rev you read. create makes a new draft page.",
    ["list", "get", "create", "patch", "update_section", "set_seo", "publish", "delete"],
    { slug: str("Page slug, home for /"), title: str("Page title for create"), sectionId: str("Section id"), props: obj("Props to merge into the section"), seo: obj("{title, description, ogImage?, noindex?} for set_seo or create"), sections: { type: "array", items: obj("Section {id,type,props} for create") }, ops: { type: "array", items: obj("JSON Patch op") }, _rev: num("Revision you read") }),
  tool("sections", "Add, remove or move sections, list section types, or place a sanitized Tier B block tree.",
    ["types", "add", "remove", "move", "block_tree"],
    { slug: str("Page slug"), section: obj("{id,type,props} for add"), sectionId: str("Section id"), index: num("Target index"), tree: obj("BlockNode tree for block_tree") }),
  tool("sectors", "Sectors: list the store, install, read, write and delete records, create a custom Sector, apply an industry template.",
    ["list", "install", "records", "create_record", "update_record", "delete_record", "create_custom", "apply_template"],
    { slug: str("Sector slug"), id: str("Record id"), data: obj("Record data"), _rev: num("Record revision"), spec: obj("{slug,name,fields,seed} for create_custom"), templateId: str("Industry template id") }),
  tool("stock", "Stock Manager: list items, list low stock, adjust by a delta, or set an absolute quantity.",
    ["list", "low", "adjust", "set"],
    { sku: str("SKU"), delta: num("Signed change"), qty: num("Absolute quantity"), reason: str("Why") }),
  tool("media", "Media library: list assets, read one, or update alt text and focal point.",
    ["list", "get", "update"],
    { id: str("Asset id"), alt: str("Alt text"), focalX: { type: "number" }, focalY: { type: "number" } }),
  tool("blog", "Blog posts: list, read, create, update fields, publish, delete. To write a post, compose the whole Markdown body yourself, plus title, slug, excerpt, tags and seo {title, description}.",
    ["list", "get", "create", "update", "publish", "delete"],
    { slug: str("Post slug"), post: obj("Post fields: title, slug, excerpt, body (Markdown), tags[], seo{title,description}, cover?"), _rev: num("Revision you read") }),
  tool("site_config", "Facts, theme tokens and languages. update_theme merges tokens {canvas, surface, ink, muted, accent, accentInk, border (hex), radius (px), fontDisplay, fontBody} and refuses unreadable contrast.",
    ["facts", "update_fact", "theme", "update_theme", "i18n", "set_i18n"],
    { key: str("Fact key"), value: { description: "Fact value" }, tokens: obj("Partial theme tokens for update_theme"), config: obj("SiteI18nConfig for set_i18n") }),
  tool("ops", "Health and automation: verify the site, list urgent alerts, manage redirects and webhooks.",
    ["verify", "alerts", "redirects", "add_redirect", "delete_redirect", "webhooks", "create_webhook", "toggle_webhook"],
    { scope: str("site, page or theme"), slug: str("Page slug for verify"), id: str("Redirect or webhook id"), from: str("Redirect from path"), to: str("Redirect destination"), status: num("301 or 302"), name: str("Webhook name"), url: str("Webhook https URL"), events: { type: "array", items: { type: "string" } }, enabled: { type: "boolean" } }),
  tool("seo", "SEO: read or change site SEO settings (title template, default description, share image, organization, robots, sitemap), audit every page, auto-configure, or apply suggested fixes to a page.",
    ["config", "set_config", "audit", "autoconfig", "fix"],
    { config: obj("Partial SeoConfig for set_config"), slug: str("Page slug for fix"), issueIds: { type: "array", items: { type: "string" } }, publish: { type: "boolean", description: "Publish after fixing" } }),
  tool("repo_code", "Full repository: tree map, search text (query, optional path prefix), read a file slice, commit files to a branch (direct main only when allowed).",
    ["tree", "search", "read", "commit"],
    { query: str("Text to search for"), prefix: str("Path prefix to search under"), maxMatches: num("Search match cap (default 40)"), path: str("Repo path"), start: num("First line"), end: num("Last line"), message: str("Commit message"), files: { type: "array", items: obj("{path, content|null}") }, target: str("branch or direct_main") }),
  tool("preview_inspect", "Live preview: inspect the viewport (visible sections, overflow, broken images) or scroll to a section.",
    ["inspect", "scroll"],
    { slug: str("Page slug"), sectionId: str("Section id") }),
  tool("plan", "Propose the full plan for the user to approve. Required in PLAN mode, once, after reading. Every step names the tool, action and target, why, and the before/after of each field it changes.",
    ["propose"],
    { summary: str("One paragraph: goal and approach"), steps: { type: "array", items: { type: "object", properties: { title: str("Step"), tool: str("Tool name"), action: str("Action"), target: str("What it touches, e.g. page home → hero"), why: str("Reason"), risk: str("read, write or destructive"), args: obj("The exact tool arguments this step will run with, including action"), changes: { type: "array", items: { type: "object", properties: { field: str("Field"), before: str("Current value"), after: str("New value") } } } } } }, affected: { type: "array", items: str("Every page, record, SKU, post or file touched") }, questions: { type: "array", items: str("Open question for the user, if any") } }),
] as const;

export function isOperatorTool(name: string): name is OperatorToolName {
  return (OPERATOR_TOOLS as readonly string[]).includes(name);
}

/** OpenAI / OpenAI-compatible function list. */
export function openAiToolList(): JsonSchema[] {
  return OPERATOR_TOOL_SCHEMAS.map((entry) => ({ type: "function", function: { name: entry.name, description: entry.description, parameters: entry.input_schema } }));
}
/** Gemini functionDeclarations (OpenAPI subset: no additionalProperties). */
export function geminiToolList(): JsonSchema[] {
  const strip = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(strip);
    if (node && typeof node === "object") {
      return Object.fromEntries(Object.entries(node).filter(([key]) => key !== "additionalProperties").map(([key, value]) => [key, strip(value)]));
    }
    return node;
  };
  return [{ functionDeclarations: OPERATOR_TOOL_SCHEMAS.map((entry) => ({ name: entry.name, description: entry.description, parameters: strip(entry.input_schema) })) }];
}

/* ---------------------------- system prompt ---------------------------- */

export interface OperatorPromptInput {
  brief: string;
  mode: OperatorMode;
  locale: string;
  defaultLocale: string;
  branch: string | null;
  /** e.g. `@page:home#hero` */
  target?: string | null;
  allowDirectMainCommit?: boolean;
}

const MODE_RULES: Record<OperatorMode, string> = {
  plan: "PLAN mode: investigate with read actions only, then call plan.propose exactly once with a complete plan: every step with tool, action, target, why and the before/after of each field you would change, plus every affected item and any open question. Do not write. Stop after proposing; the user approves, edits or rejects it.",
  manual: "MANUAL mode: every write waits for the user's approval in the UI. Batch related edits.",
  auto: "AUTO mode: reads and ordinary writes run; destructive actions wait for approval.",
  bypass: "BYPASS mode: writes run without asking. Protected actions (auth, unbacked purge, core paths, direct main) still stop.",
};

/** Lean prompt: L0 brief + mode + locale + branch + target. Stays well under 1k tokens. */
export function buildOperatorSystemPrompt(input: OperatorPromptInput): string {
  return [
    "You are Sektor Agent, working inside the admin of one Sektor site with twelve tools. You can do anything a site owner or developer can: pages and sections, products and any plugin records, stock, media, blog posts (write them in full), SEO, redirects, languages, facts, theme and code in the repo. Read before you write, send the _rev you read, keep each edit small, verify with ops.verify or seo.audit, and say what changed. Never publish unless asked.",
    MODE_RULES[input.mode],
    `Content locale: ${input.locale}${input.locale === input.defaultLocale ? "" : ` (default ${input.defaultLocale}; write localized text as {"$i18n":{"${input.locale}":"…"}})`}.`,
    input.branch ? `Worktree branch: ${input.branch}. Page writes go to this branch until the user merges.` : "No worktree branch: page writes go to drafts; publish only when asked.",
    input.target ? `User target: ${input.target}. Start there.` : "",
    input.allowDirectMainCommit ? "" : "repo_code commits must use target \"branch\".",
    "Site brief:",
    input.brief,
  ].filter(Boolean).join("\n");
}

/* ---------------------------- permission policy ---------------------------- */

const READ_ACTIONS: Record<OperatorToolName, string[]> = {
  pages: ["list", "get"], sections: ["types"], sectors: ["list", "records"], stock: ["list", "low"], media: ["list", "get"],
  blog: ["list", "get"], site_config: ["facts", "theme", "i18n"], ops: ["verify", "alerts", "redirects", "webhooks"],
  seo: ["config", "audit"], repo_code: ["tree", "search", "read"], preview_inspect: ["inspect", "scroll"], plan: ["propose"],
};
const DESTRUCTIVE: Record<string, true> = {
  "sections.remove": true, "pages.publish": true, "blog.publish": true, "seo.autoconfig": true, "sectors.apply_template": true, "stock.set": true, "repo_code.commit": true,
  "pages.delete": true, "blog.delete": true, "sectors.delete_record": true, "ops.delete_redirect": true, "ops.create_webhook": true, "ops.toggle_webhook": true,
};

export interface PolicyContext {
  allowDirectMainCommit: boolean;
  allowCorePathEdits: boolean;
  /** Returns true when a repo path is a core path (see repo.ts classifyRepoPath). */
  isCorePath?: (path: string) => boolean;
}

/** Read, write, destructive, or protected (never runs without an explicit setting and a human). */
export function classifyOperatorCall(call: Pick<OperatorToolCall, "name" | "args">, ctx: PolicyContext): { risk: OperatorRisk; reason: string } {
  const action = typeof call.args.action === "string" ? call.args.action : "";
  if (READ_ACTIONS[call.name]?.includes(action)) return { risk: "read", reason: "Read only." };
  const text = JSON.stringify(call.args).toLowerCase();
  if (/sektor_(?:users|sessions|api_tokens)|\/api\/(?:auth|tokens|settings\/users)/.test(text)) {
    return { risk: "protected", reason: "Touches sign-in, sessions or tokens (auth lockout risk)." };
  }
  if (/purge/.test(text)) return { risk: "protected", reason: "Purging deletes records without a backup." };
  if (call.name === "repo_code" && action === "commit") {
    const target = call.args.target === "direct_main" ? "direct_main" : "branch";
    if (target === "direct_main" && !ctx.allowDirectMainCommit) return { risk: "protected", reason: "Direct commits to main are turned off in Settings." };
    const files = Array.isArray(call.args.files) ? call.args.files : [];
    const core = files.map((file) => (file && typeof file === "object" && typeof (file as { path?: unknown }).path === "string" ? (file as { path: string }).path : ""))
      .filter((path) => path && ctx.isCorePath?.(path));
    if (core.length && !ctx.allowCorePathEdits) return { risk: "protected", reason: `Core paths are locked: ${core.slice(0, 3).join(", ")}.` };
  }
  if (DESTRUCTIVE[`${call.name}.${action}`]) return { risk: "destructive", reason: "Publishes, removes or overwrites live data." };
  return { risk: "write", reason: "Changes site data (draft or record)." };
}

export type PermissionDecision = { decision: "allow" | "ask" | "deny"; risk: OperatorRisk; reason: string };

/** The four modes. Protected calls are denied unless the matching setting is on, and even then they ask. */
export function evaluateOperatorPermission(mode: OperatorMode, call: Pick<OperatorToolCall, "name" | "args">, ctx: PolicyContext): PermissionDecision {
  const { risk, reason } = classifyOperatorCall(call, ctx);
  if (risk === "read") return { decision: "allow", risk, reason };
  if (risk === "protected") return { decision: "deny", risk, reason };
  switch (mode) {
    case "plan": return { decision: "deny", risk, reason: "Plan mode only reads. Approve the plan, then switch modes." };
    case "manual": return { decision: "ask", risk, reason };
    case "auto": return { decision: risk === "destructive" ? "ask" : "allow", risk, reason };
    case "bypass": return { decision: "allow", risk, reason };
  }
}

export function nextOperatorMode(mode: OperatorMode): OperatorMode {
  // Shift+Tab cycles the three modes people use; Manual stays available as a stricter Auto for API callers.
  const order: OperatorMode[] = ["plan", "auto", "bypass"];
  return order[(order.indexOf(mode) + 1) % order.length] ?? "auto";
}

/* ---------------------------- tool result compaction ---------------------------- */

const MAX_RESULT = 12_000;

/**
 * Keeps tool results under 12k characters while staying valid JSON: long arrays become
 * `{ items, totalCount, truncated }` and long strings end with "… [truncated]". Limits tighten until it fits.
 */
export function compactToolResult(value: unknown, max = MAX_RESULT): unknown {
  if (JSON.stringify(value ?? null).length <= max) return value;
  for (const [items, chars] of [[40, 2000], [20, 800], [10, 300], [5, 120], [3, 60]] as const) {
    const shrink = (node: unknown, depth: number): unknown => {
      if (typeof node === "string") return node.length > chars ? `${node.slice(0, chars)}… [truncated]` : node;
      if (Array.isArray(node)) {
        const kept = node.slice(0, items).map((item) => shrink(item, depth + 1));
        return node.length > items ? { items: kept, totalCount: node.length, truncated: true } : kept;
      }
      if (node && typeof node === "object") {
        if (depth > 6) return "[nested object truncated]";
        return Object.fromEntries(Object.entries(node).map(([key, item]) => [key, shrink(item, depth + 1)]));
      }
      return node;
    };
    const shrunk = shrink(value, 0);
    if (JSON.stringify(shrunk).length <= max) return shrunk;
  }
  return { truncated: true, note: "The result was too large to return. Narrow the request (one slug, one record, a path prefix)." };
}

/* ---------------------------- live follow-along ---------------------------- */

const s = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);
const n = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

/** Maps every tool call to the exact workspace tab the stage should open. */
export function deriveAgentFocusTarget(name: OperatorToolName, args: Record<string, unknown>, status: AgentFocusTarget["status"] = "reading"): AgentFocusTarget {
  const action = s(args.action) ?? "";
  switch (name) {
    case "pages":
    case "sections": {
      const slug = s(args.slug) ?? "home";
      const section = args.section && typeof args.section === "object" ? (args.section as { id?: unknown }).id : undefined;
      const sectionId = s(args.sectionId) ?? s(section);
      const ops = Array.isArray(args.ops) ? args.ops : [];
      const firstPath = ops.length && ops[0] && typeof ops[0] === "object" ? s((ops[0] as { path?: unknown }).path) : undefined;
      return { kind: "page", slug, sectionId, fieldPath: firstPath, label: `${slug === "home" ? "Home" : slug} page${sectionId ? ` → ${sectionId}` : action === "types" ? " → section types" : ""}`, status };
    }
    case "sectors": {
      const slug = s(args.slug) ?? s((args.spec as { slug?: unknown } | undefined)?.slug);
      const recordId = s(args.id);
      const data = args.data && typeof args.data === "object" ? (args.data as Record<string, unknown>) : {};
      const named = s(data.sku) ?? s(data.name) ?? recordId;
      return { kind: "sector", slug, recordId, label: slug ? `${slug}${named ? ` → ${named}` : ""}` : "Sectors store", status };
    }
    case "stock": {
      const sku = s(args.sku);
      return { kind: "stock", recordId: sku, label: sku ? `Stock Manager → ${sku}` : action === "low" ? "Stock Manager → low stock" : "Stock Manager", status };
    }
    case "media": {
      const id = s(args.id);
      return { kind: "media", recordId: id, label: id ? `Media → ${id}` : "Media library", status };
    }
    case "blog": {
      const slug = s(args.slug) ?? s((args.post as { slug?: unknown } | undefined)?.slug);
      return { kind: "blog", slug, label: slug ? `Blog → ${slug}` : "Blog", status };
    }
    case "site_config": {
      const key = s(args.key);
      const tab = action.includes("theme") ? "theme" : action.includes("i18n") ? "languages" : "facts";
      return { kind: "settings", slug: tab, fieldPath: key, label: `Settings → ${tab}${key ? ` → ${key}` : ""}`, status };
    }
    case "ops": {
      if (action === "redirects" || action === "add_redirect") return { kind: "redirects", recordId: s(args.from), label: `Redirects${s(args.from) ? ` → ${s(args.from)}` : ""}`, status };
      if (action === "delete_redirect") return { kind: "redirects", recordId: s(args.id), label: "Redirects", status };
      if (action.includes("webhook")) return { kind: "webhooks", recordId: s(args.id), label: `Webhooks${s(args.name) ? ` → ${s(args.name)}` : ""}`, status };
      return { kind: "page", slug: s(args.slug) ?? "home", label: action === "alerts" ? "Urgent alerts" : "Site verification", status };
    }
    case "repo_code": {
      const files = Array.isArray(args.files) ? args.files : [];
      const first = files[0] && typeof files[0] === "object" ? s((files[0] as { path?: unknown }).path) : undefined;
      const filePath = s(args.path) ?? first;
      return { kind: "repo", filePath, line: n(args.start), label: filePath ? `Repo → ${filePath}${n(args.start) ? `:${n(args.start)}` : ""}` : "Repo explorer", status };
    }
    case "seo": {
      const slug = s(args.slug);
      return { kind: "settings", slug: "seo", label: slug ? `SEO → ${slug}` : action === "audit" ? "SEO audit" : "SEO settings", status };
    }
    case "plan": return { kind: "page", slug: "home", label: "Plan", status };
    case "preview_inspect": {
      const slug = s(args.slug) ?? "home";
      return { kind: "page", slug, sectionId: s(args.sectionId), label: `Live preview → ${slug}${s(args.sectionId) ? ` → ${s(args.sectionId)}` : ""}`, status };
    }
  }
}

/** Parses `@page:home#hero`, `@sector:slug/rec`, `@stock:SKU`, `@media:id`, `@repo:path` into a focus target. */
export function parseTargetRef(ref: string): AgentFocusTarget | null {
  const match = /^@(page|sector|stock|media|repo|blog):([^\s#/]+(?:\/[^\s#]+)?)(?:#([A-Za-z0-9_-]+))?$/.exec(ref.trim());
  if (!match) return null;
  const [, kind, rest = "", hash] = match;
  switch (kind) {
    case "page": return { kind: "page", slug: rest, sectionId: hash, label: `${rest}${hash ? ` → ${hash}` : ""}`, status: "reading" };
    case "blog": return { kind: "blog", slug: rest, label: `Blog → ${rest}`, status: "reading" };
    case "sector": {
      const [slug, recordId] = rest.split("/");
      return { kind: "sector", slug, recordId, label: `${slug}${recordId ? ` → ${recordId}` : ""}`, status: "reading" };
    }
    case "stock": return { kind: "stock", recordId: rest, label: `Stock → ${rest}`, status: "reading" };
    case "media": return { kind: "media", recordId: rest, label: `Media → ${rest}`, status: "reading" };
    default: return { kind: "repo", filePath: rest, label: `Repo → ${rest}`, status: "reading" };
  }
}
