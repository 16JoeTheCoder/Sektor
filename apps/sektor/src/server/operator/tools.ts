/**
 * Operator tool runner. The browser drives the loop; each tool call lands here, is checked against the same policy the
 * UI shows, and is carried out through the regular REST routes (so validation, audit and webhooks all apply).
 */
import {
  OPERATOR_MODES, classifyOperatorCall, deriveAgentFocusTarget, evaluateOperatorPermission, hydrateDefaults, isOperatorTool,
  type AgentFocusTarget, type ApiResponse, type OperatorToolName, type PageDetail, type SectionInstance,
} from "@sektor/core";
import type { Hono } from "hono";
import { z } from "zod";
import { ApiException, readBody, reply, type AppEnv } from "../http";
import { verify } from "../mcp";
import { cmsPatch } from "../patching";
import { classifyRepoPath } from "@sektor/core";
import { CORE_MANIFEST, repoConfig } from "../repo";

const toolRequestSchema = z.strictObject({
  call: z.strictObject({ name: z.string().max(40), args: z.record(z.string(), z.unknown()) }),
  mode: z.enum(OPERATOR_MODES),
  /** Set by the UI after the user pressed Approve on an "ask" card. */
  approved: z.boolean().optional(),
  /** Worktree mode: page edits go to this content branch until Merge & Publish. */
  branch: z.string().regex(/^[a-z0-9-]{1,48}$/).nullable().optional(),
});

type Json = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : "");
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const MAX_RESULT = 12_000;

/** Keeps tool results small enough to send back to the model. */
function compact(value: unknown): unknown {
  const text = JSON.stringify(value);
  if (text.length <= MAX_RESULT) return value;
  return { truncated: true, preview: text.slice(0, MAX_RESULT) };
}

export function registerTools(app: Hono<AppEnv>): void {
  app.post("/api/operator/tool", async (c) => {
    const principal = c.get("principal");
    if (principal.role === "viewer") throw new ApiException("FORBIDDEN", "Viewers cannot run Operator tools.");
    const body = await readBody(c, toolRequestSchema, 256 * 1024);
    if (!isOperatorTool(body.call.name)) throw new ApiException("BAD_REQUEST", `Unknown tool "${body.call.name}".`);
    const name: OperatorToolName = body.call.name;
    const args = body.call.args;
    const repo = await repoConfig(c.env);
    const ctx = { allowDirectMainCommit: repo.allowDirectMainCommit, allowCorePathEdits: repo.allowCorePathEdits, isCorePath: (path: string) => classifyRepoPath(path, CORE_MANIFEST) === "core" };
    const permission = evaluateOperatorPermission(body.mode, { name, args }, ctx);
    if (permission.decision === "deny") throw new ApiException("FORBIDDEN", permission.reason);
    if (permission.decision === "ask" && !body.approved) throw new ApiException("FORBIDDEN", "This action waits for your approval.");

    const origin = new URL(c.req.url).origin;
    const forward = { Cookie: c.req.header("Cookie") ?? "", Authorization: c.req.header("Authorization") ?? "", Origin: origin };
    /** Calls one of our own routes as the same user and unwraps the envelope. */
    const call = async <T = unknown>(method: string, path: string, json?: unknown): Promise<T> => {
      const res = await app.request(origin + path, { method, headers: { ...forward, ...(json === undefined ? {} : { "Content-Type": "application/json" }) }, body: json === undefined ? undefined : JSON.stringify(json) }, c.env, c.executionCtx);
      const payload = (await res.json().catch(() => null)) as ApiResponse<T> | null;
      if (payload?.ok) return payload.data;
      throw new ApiException(payload && !payload.ok ? payload.error.code : "INTERNAL", payload && !payload.ok ? payload.error.message : `${method} ${path} failed (${res.status}).`, payload && !payload.ok ? payload.error.details : undefined);
    };
    const enc = encodeURIComponent;
    const page = (slug: string) => call<PageDetail>("GET", `/api/pages/${enc(slug)}`);
    const savePage = async (slug: string, change: (sections: SectionInstance[]) => SectionInstance[]) => {
      const current = await page(slug);
      return call<PageDetail>("PUT", `/api/pages/${enc(slug)}`, { _rev: current._rev, draftSections: change(structuredClone(current.draftSections)) });
    };
    const slug = s(args.slug) || "home";
    const action = s(args.action);
    let result: unknown;
    let status: AgentFocusTarget["status"] = permission.risk === "read" ? "reading" : "applied";

    switch (`${name}.${action}`) {
      case "pages.list": result = (await call<PageDetail[]>("GET", "/api/pages")); break;
      case "pages.get": {
        const p = await page(slug);
        result = { slug: p.slug, title: p.title, _rev: p._rev, status: p.status, seo: p.seo, sections: p.draftSections, score: p.report.score };
        break;
      }
      case "pages.create": {
        const created = await call<PageDetail>("POST", "/api/pages", { slug, title: s(args.title) || slug, ...(Array.isArray(args.sections) ? { sections: args.sections } : {}), ...(args.seo && typeof args.seo === "object" ? { seo: args.seo } : {}) });
        result = { slug: created.slug, _rev: created._rev, status: created.status };
        status = "editing";
        break;
      }
      case "pages.set_seo": {
        const current = await page(slug);
        const saved = await call<PageDetail>("PUT", `/api/pages/${enc(slug)}`, { _rev: current._rev, seo: { ...current.seo, ...((args.seo && typeof args.seo === "object" ? args.seo : {}) as object) } });
        result = { slug, _rev: saved._rev, seo: saved.seo };
        status = "editing";
        break;
      }
      case "pages.patch": {
        const ops = Array.isArray(args.ops) ? args.ops : [];
        result = await cmsPatch(c.env, { mode: "page", slug, _rev: n(args._rev) ?? (await page(slug))._rev, ops, dryRun: false, publish: false, ...(body.branch ? { branch: body.branch } : {}) } as Parameters<typeof cmsPatch>[1], `operator:${principal.label}`);
        break;
      }
      case "pages.update_section": {
        const id = s(args.sectionId);
        const props = (args.props && typeof args.props === "object" ? args.props : {}) as Json;
        if (body.branch) {
          const current = await page(slug);
          const index = current.draftSections.findIndex((section) => section.id === id);
          if (index < 0) throw new ApiException("NOT_FOUND", `No section "${id}" on ${slug}.`);
          const ops = Object.entries(props).map(([key, value]) => ({ op: "add", path: `/sections/${index}/props/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`, value }));
          result = await cmsPatch(c.env, { mode: "page", slug, _rev: current._rev, ops, dryRun: false, publish: false, branch: body.branch } as Parameters<typeof cmsPatch>[1], `operator:${principal.label}`);
        } else {
          const saved = await savePage(slug, (sections) => {
            const target = sections.find((section) => section.id === id);
            if (!target) throw new ApiException("NOT_FOUND", `No section "${id}" on ${slug}.`);
            target.props = { ...target.props, ...props };
            return sections;
          });
          result = { slug, _rev: saved._rev, sectionId: id, score: saved.report.score };
        }
        status = "editing";
        break;
      }
      case "pages.publish": {
        const current = await page(slug);
        const done = await call<PageDetail>("POST", `/api/pages/${enc(slug)}/publish`, { _rev: current._rev });
        result = { slug, _rev: done._rev, status: done.status };
        break;
      }
      case "sections.types": {
        const schemas = await call<{ sections: { type: string; label: string; fields: { key: string; type: string }[] }[] }>("GET", "/api/schemas");
        result = schemas.sections.map((schema) => ({ type: schema.type, label: schema.label, fields: schema.fields.map((field) => `${field.key}:${field.type}`).join(",") }));
        break;
      }
      case "sections.add":
      case "sections.block_tree": {
        const schemas = await call<{ sections: { type: string; fields: Parameters<typeof hydrateDefaults>[0] }[] }>("GET", "/api/schemas");
        const input = (args.section && typeof args.section === "object" ? args.section : {}) as Json;
        const type = action === "block_tree" ? "block-tree" : s(input.type);
        const schema = schemas.sections.find((item) => item.type === type);
        if (!schema) throw new ApiException("BAD_REQUEST", `Unknown section type "${type}".`);
        const props = action === "block_tree" ? { tree: args.tree } : (input.props as Json | undefined) ?? {};
        let id = s(input.id) || s(args.sectionId) || type;
        const saved = await savePage(slug, (sections) => {
          for (let i = 2; sections.some((section) => section.id === id); i++) id = `${type}-${i}`;
          const at = n(args.index);
          sections.splice(at === undefined ? sections.length : Math.max(0, Math.min(at, sections.length)), 0, { id, type, props: { ...hydrateDefaults(schema.fields), ...props } });
          return sections;
        });
        result = { slug, _rev: saved._rev, sectionId: id };
        args.sectionId = id;
        break;
      }
      case "sections.remove": {
        const id = s(args.sectionId);
        const saved = await savePage(slug, (sections) => sections.filter((section) => section.id !== id));
        result = { slug, _rev: saved._rev, removed: id };
        break;
      }
      case "sections.move": {
        const id = s(args.sectionId);
        const saved = await savePage(slug, (sections) => {
          const from = sections.findIndex((section) => section.id === id);
          if (from < 0) throw new ApiException("NOT_FOUND", `No section "${id}" on ${slug}.`);
          const [moved] = sections.splice(from, 1);
          sections.splice(Math.max(0, Math.min(n(args.index) ?? 0, sections.length)), 0, moved!);
          return sections;
        });
        result = { slug, _rev: saved._rev, order: saved.draftSections.map((section) => section.id) };
        break;
      }
      case "sectors.list": {
        const reg = await call<{ sectors: { slug: string; name: string; tier: string; installed: boolean }[] }>("GET", "/api/sectors/registry");
        result = reg.sectors.map(({ slug: id, name: label, tier, installed }) => ({ slug: id, name: label, tier, installed }));
        break;
      }
      case "sectors.install": result = await call("POST", `/api/sectors/install/${enc(s(args.slug))}`, {}); break;
      case "sectors.records": result = await call("GET", `/api/modules/${enc(s(args.slug))}/records?limit=50`); break;
      case "sectors.create_record": result = await call("POST", `/api/modules/${enc(s(args.slug))}/records`, { data: args.data ?? {}, status: "published" }); break;
      case "sectors.update_record": {
        const rev = n(args._rev) ?? (await call<{ _rev: number }>("GET", `/api/modules/${enc(s(args.slug))}/records/${enc(s(args.id))}`))._rev;
        result = await call("PUT", `/api/modules/${enc(s(args.slug))}/records/${enc(s(args.id))}`, { _rev: rev, data: args.data ?? {} });
        break;
      }
      case "sectors.create_custom": result = await call("POST", "/api/sectors/custom", args.spec ?? {}); break;
      case "sectors.apply_template": result = await call("POST", `/api/sectors/${enc(s(args.slug) || "product-catalogue")}/apply-template`, { templateId: s(args.templateId), strategy: "merge" }); break;
      case "stock.list":
      case "stock.low": {
        const { items } = await call<{ items: { id: string; sku: string; name: string; qty: number; lowStockThreshold: number }[] }>("GET", "/api/sectors/stock-manager/items");
        const pick = action === "low" ? items.filter((item) => item.qty <= item.lowStockThreshold) : items;
        result = pick.slice(0, 100).map(({ sku, name: label, qty, lowStockThreshold }) => ({ sku, name: label, qty, threshold: lowStockThreshold }));
        break;
      }
      case "stock.adjust":
      case "stock.set": {
        const { items } = await call<{ items: { id: string; sku: string; qty: number; _rev: number }[] }>("GET", "/api/sectors/stock-manager/items");
        const item = items.find((entry) => entry.sku === s(args.sku));
        if (!item) throw new ApiException("NOT_FOUND", `No SKU "${s(args.sku)}".`);
        const delta = action === "set" ? (n(args.qty) ?? item.qty) - item.qty : n(args.delta) ?? 0;
        result = await call("PATCH", "/api/sectors/stock-manager/items/bulk", { updates: [{ id: item.id, delta }], reason: s(args.reason) || "Operator" });
        break;
      }
      case "media.list": result = await call("GET", "/api/media"); break;
      case "media.get": result = await call("GET", `/api/media/${enc(s(args.id))}`); break;
      case "media.update": {
        const patch: Json = {};
        if (typeof args.alt === "string") patch.alt = args.alt;
        if (n(args.focalX) !== undefined) patch.focalX = args.focalX;
        if (n(args.focalY) !== undefined) patch.focalY = args.focalY;
        result = await call("PUT", `/api/media/${enc(s(args.id))}`, patch);
        break;
      }
      case "blog.list": result = await call("GET", "/api/blog"); break;
      case "blog.get": result = await call("GET", `/api/blog/${enc(slug)}`); break;
      case "blog.create": result = await call("POST", "/api/blog", args.post ?? {}); break;
      case "blog.update": {
        const rev = n(args._rev) ?? (await call<{ _rev: number }>("GET", `/api/blog/${enc(slug)}`))._rev;
        result = await call("PUT", `/api/blog/${enc(slug)}`, { ...(args.post as Json | undefined), _rev: rev });
        break;
      }
      case "blog.publish": {
        const rev = n(args._rev) ?? (await call<{ _rev: number }>("GET", `/api/blog/${enc(slug)}`))._rev;
        result = await call("POST", `/api/blog/${enc(slug)}/publish`, { _rev: rev });
        break;
      }
      case "site_config.facts": result = await call("GET", "/api/settings/facts"); break;
      case "site_config.update_fact": {
        const facts = await call<{ key: string; label: string; type: string; value: unknown }[]>("GET", "/api/settings/facts");
        const key = s(args.key);
        const existing = facts.find((fact) => fact.key === key);
        const value = args.value;
        const type = existing?.type ?? (typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : "text");
        result = await call("PUT", "/api/settings/facts", { facts: [{ key, label: existing?.label ?? key, type, value }] });
        break;
      }
      case "site_config.theme": result = await call("GET", "/api/settings/theme"); break;
      case "site_config.i18n": result = await call("GET", "/api/settings/i18n"); break;
      case "site_config.set_i18n": result = await call("PUT", "/api/settings/i18n", args.config ?? {}); break;
      case "ops.verify": result = (await verify(c.env, { scope: (s(args.scope) || "site") as "site", ...(args.slug ? { slug } : {}) } as Parameters<typeof verify>[1])).content; break;
      case "ops.alerts": result = await call("GET", "/api/alerts/urgent"); break;
      case "ops.redirects": result = await call("GET", "/api/sectors/redirects-manager/rules"); break;
      case "ops.add_redirect": result = await call("POST", "/api/sectors/redirects-manager/rules", { from: s(args.from), to: s(args.to), status: n(args.status) === 302 ? 302 : 301 }); break;
      case "ops.webhooks": result = await call("GET", "/api/sectors/webhooks-automation/hooks"); break;
      case "seo.config": result = await call("GET", "/api/seo/config"); break;
      case "seo.set_config": {
        const current = await call<Record<string, unknown>>("GET", "/api/seo/config");
        result = await call("PUT", "/api/seo/config", { ...current, ...((args.config && typeof args.config === "object" ? args.config : {}) as object) });
        break;
      }
      case "seo.audit": result = await call("GET", "/api/seo/audit"); break;
      case "seo.autoconfig": result = await call("POST", "/api/seo/autoconfig", { publish: args.publish === true }); break;
      case "seo.fix": result = await call("POST", "/api/seo/fix", { slug, ...(Array.isArray(args.issueIds) ? { issueIds: args.issueIds } : {}), publish: args.publish === true }); break;
      case "repo_code.tree": {
        const tree = await call<{ compactMap: string; mapTokens: number; truncated: boolean }>("GET", "/api/repo/tree");
        result = { map: tree.compactMap, tokens: tree.mapTokens, truncated: tree.truncated };
        break;
      }
      case "repo_code.read": {
        const q = new URLSearchParams({ path: s(args.path) });
        if (n(args.start)) q.set("start", String(n(args.start)));
        if (n(args.end)) q.set("end", String(n(args.end)));
        result = await call("GET", `/api/repo/file?${q}`);
        break;
      }
      case "repo_code.commit": result = await call("POST", "/api/repo/commit", { message: s(args.message) || "Operator change", files: args.files ?? [], target: s(args.target) === "direct_main" ? "direct_main" : "branch" }); break;
      default:
        throw new ApiException("BAD_REQUEST", `${name} has no action "${action}". preview_inspect and plan run in your browser.`);
    }
    const focus = deriveAgentFocusTarget(name, args, status);
    return reply(c, "POST /api/operator/tool", { result: compact(result), focus, risk: classifyOperatorCall({ name, args }, ctx).risk });
  });
}
