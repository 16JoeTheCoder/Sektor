/**
 * Baseline A: a realistic, deliberately FAIR naive CMS MCP with 26 granular CRUD tools.
 * Real handlers over the same EmDash contract host + starter data as Sektor (separate DB):
 * full-object page reads/rewrites, separate SEO/facts/schema resources, no validation,
 * no deltas, no rev guards. Descriptions and schemas are kept short so the baseline's
 * per-turn `tools/list` cost is not inflated. Write responses are minimal ({ok,id}).
 */
import { z } from "zod";

import type { FactValue } from "@sektor/core";
import type { SektorSiteConfig } from "@sektor/plugin";
import type { ContractHost } from "@sektor/plugin/testing";

import type { WireTool } from "./wire.js";

const str = { type: "string" } as const;
const obj = { type: "object" } as const;
const id = { type: "object", properties: { id: str }, required: ["id"], additionalProperties: false } as const;
const empty = { type: "object", properties: {}, additionalProperties: false } as const;
const section = {
	type: "object",
	properties: { id: str, type: str, version: { type: "integer" }, props: obj, styles: obj, dataBindings: obj, meta: obj },
	required: ["id", "type", "props"],
} as const;
const pageBody = { type: "object", properties: { title: str, status: str, sections: { type: "array", items: section } } } as const;

export const NAIVE_TOOLS: readonly WireTool[] = [
	{ name: "pages_list", description: "List pages (id, slug, title, status).", inputSchema: { type: "object", properties: { status: str, limit: { type: "integer" } }, additionalProperties: false } },
	{ name: "pages_get", description: "Get a page with all its sections.", inputSchema: id },
	{ name: "pages_create", description: "Create a page.", inputSchema: { type: "object", properties: { slug: str, page: pageBody }, required: ["slug", "page"], additionalProperties: false } },
	{ name: "pages_update", description: "Replace a page's title and sections.", inputSchema: { type: "object", properties: { id: str, page: pageBody }, required: ["id", "page"], additionalProperties: false } },
	{ name: "pages_delete", description: "Delete a page.", inputSchema: id },
	{ name: "pages_publish", description: "Publish a page's current draft.", inputSchema: id },
	{ name: "sections_list", description: "List available section types.", inputSchema: empty },
	{ name: "schemas_list", description: "List JSON Schemas for all section types.", inputSchema: empty },
	{ name: "schemas_get", description: "Get one section type's JSON Schema.", inputSchema: { type: "object", properties: { type: str }, required: ["type"], additionalProperties: false } },
	{ name: "tokens_get", description: "Get the design token map.", inputSchema: empty },
	{ name: "tokens_update", description: "Update design tokens.", inputSchema: { type: "object", properties: { tokens: obj }, required: ["tokens"], additionalProperties: false } },
	{ name: "media_list", description: "List media items.", inputSchema: { type: "object", properties: { limit: { type: "integer" } }, additionalProperties: false } },
	{ name: "media_get", description: "Get a media item.", inputSchema: id },
	{ name: "seo_get", description: "Get a page's SEO fields.", inputSchema: id },
	{ name: "seo_update", description: "Update a page's SEO fields.", inputSchema: { type: "object", properties: { id: str, seo: { type: "object", properties: { title: str, description: str, canonical: str, image: str } } }, required: ["id", "seo"], additionalProperties: false } },
	{ name: "menus_list", description: "List navigation menus.", inputSchema: empty },
	{ name: "menus_update", description: "Replace a menu's items.", inputSchema: { type: "object", properties: { name: str, items: { type: "array", items: obj } }, required: ["name", "items"], additionalProperties: false } },
	{ name: "facts_list", description: "List site facts (prices, emails, versions).", inputSchema: empty },
	{ name: "facts_update", description: "Set a site fact value.", inputSchema: { type: "object", properties: { key: str, value: {} }, required: ["key", "value"], additionalProperties: false } },
	{ name: "revisions_list", description: "List a page's revisions.", inputSchema: id },
	{ name: "revisions_get", description: "Get one revision.", inputSchema: { type: "object", properties: { id: str, revisionId: str }, required: ["id", "revisionId"], additionalProperties: false } },
	{ name: "redirects_list", description: "List redirects.", inputSchema: empty },
	{ name: "redirects_create", description: "Create a redirect.", inputSchema: { type: "object", properties: { from: str, to: str, status: { type: "integer" } }, required: ["from", "to"], additionalProperties: false } },
	{ name: "comments_list", description: "List comments.", inputSchema: { type: "object", properties: { pageId: str }, additionalProperties: false } },
	{ name: "audit_list", description: "List recent audit events.", inputSchema: { type: "object", properties: { limit: { type: "integer" } }, additionalProperties: false } },
	{ name: "site_settings_get", description: "Get site title, tagline and URL.", inputSchema: empty },
];

type Json = Record<string, unknown>;

export class NaiveCrudServer {
	private readonly facts = new Map<string, FactValue>();
	private readonly redirects: Json[] = [];
	private tokens: Record<string, string>;

	constructor(
		private readonly host: ContractHost,
		private readonly site: SektorSiteConfig,
	) {
		for (const [key, value] of Object.entries(site.seedFacts ?? {})) this.facts.set(key, value);
		this.tokens = { ...site.themeTokens };
	}

	private async entry(idOrSlug: string) {
		const list = await this.host.content.list("pages", { limit: 100 });
		return list.items.find((item) => item.id === idOrSlug || item.slug === idOrSlug) ?? null;
	}

	private async page(idOrSlug: string): Promise<Json | null> {
		const item = await this.entry(idOrSlug);
		if (!item) return null;
		const data = item.draftRevisionId ? ((await this.host.content.getRevision("pages", item.id, item.draftRevisionId))?.data ?? item.data) : item.data;
		return { id: item.id, slug: item.slug, title: data.title, status: item.status, sections: data.sections ?? [], updatedAt: item.updatedAt };
	}

	async call(name: string, args: Json): Promise<Json> {
		switch (name) {
			case "site_settings_get":
				return { title: "Sektor", tagline: "Memory-first, agent-native CMS for Cloudflare", url: "https://site.test" };
			case "pages_list": {
				const list = await this.host.content.list("pages", { limit: 100 });
				return { pages: list.items.map((item) => ({ id: item.id, slug: item.slug, title: item.data.title, status: item.status, updatedAt: item.updatedAt })) };
			}
			case "pages_get": {
				const page = await this.page(String(args.id));
				return page ?? { ok: false, error: "not_found" };
			}
			case "pages_update": {
				const item = await this.entry(String(args.id));
				if (!item) return { ok: false, error: "not_found" };
				const body = (args.page ?? {}) as Json;
				const updated = await this.host.content.update("pages", item.id, { ...(body.title !== undefined ? { title: body.title } : {}), ...(body.sections !== undefined ? { sections: body.sections } : {}) });
				return { ok: true, id: updated.id, updatedAt: updated.updatedAt };
			}
			case "pages_publish": {
				const item = await this.entry(String(args.id));
				if (!item) return { ok: false, error: "not_found" };
				const versioned = await this.host.content.getVersioned("pages", item.id);
				if (!versioned) return { ok: false, error: "not_found" };
				await this.host.content.publish("pages", item.id, { _rev: versioned._rev });
				return { ok: true, id: item.id, status: "published" };
			}
			case "pages_create":
			case "pages_delete":
				return { ok: false, error: "not_used_in_scenario" };
			case "sections_list":
				return { sections: [...this.site.registry.definitions.values()].map((definition) => ({ type: definition.type, version: definition.version, summary: definition.summary })) };
			case "schemas_list":
				return {
					schemas: [...this.site.registry.definitions.values()].map((definition) => ({
						type: definition.type,
						version: definition.version,
						schema: z.toJSONSchema(definition.schema, { target: "draft-7", unrepresentable: "any" }),
						allowedTokens: definition.allowedTokens,
					})),
				};
			case "schemas_get": {
				const definition = this.site.registry.definitions.get(String(args.type));
				return definition ? { type: definition.type, schema: z.toJSONSchema(definition.schema, { target: "draft-7", unrepresentable: "any" }) } : { ok: false, error: "not_found" };
			}
			case "tokens_get":
				return { tokens: this.tokens };
			case "tokens_update":
				this.tokens = { ...this.tokens, ...((args.tokens ?? {}) as Record<string, string>) };
				return { ok: true };
			case "seo_get": {
				const item = await this.entry(String(args.id));
				return item ? { id: item.id, seo: item.seo ?? {} } : { ok: false, error: "not_found" };
			}
			case "seo_update": {
				const item = await this.entry(String(args.id));
				if (!item) return { ok: false, error: "not_found" };
				await this.host.content.update("pages", item.id, { seo: args.seo });
				return { ok: true, id: item.id };
			}
			case "facts_list":
				return { facts: Object.fromEntries(this.facts) };
			case "facts_update":
				this.facts.set(String(args.key), args.value as FactValue);
				return { ok: true, key: args.key };
			case "media_list":
				return (await this.host.context().media?.list({ limit: 50 })) as unknown as Json;
			case "redirects_list":
				return { redirects: this.redirects };
			case "redirects_create":
				this.redirects.push({ from: args.from, to: args.to, status: args.status ?? 301 });
				return { ok: true };
			case "menus_list":
				return { menus: [{ name: "primary", items: [{ label: "Pricing", href: "/pricing" }, { label: "llms.txt", href: "/llms.txt" }] }] };
			default:
				return { items: [] };
		}
	}
}
