/**
 * Dual-surface edge negotiation (pure, host-agnostic). Browsers get Astro SSR HTML
 * untouched; agents asking for `text/markdown` or `application/json` get the page
 * rendered straight from typed `Section[]` JSON with canonical facts resolved.
 */
import {
	generateLlmsFullTxt,
	generateLlmsTxt,
	normalisePath,
	resolvePageFacts,
	serializePageToMarkdown,
	upcastSectionTree,
	type FactValues,
	type PageDocument,
} from "@sektor/core";

import { pathFor, type SektorSiteConfig } from "../site-config.js";

export type NegotiatedFormat = "markdown" | "json" | "html";

interface AcceptEntry {
	type: string;
	q: number;
}

function parseAccept(header: string | null): AcceptEntry[] {
	if (!header) return [];
	return header
		.split(",")
		.map((part) => {
			const [type, ...params] = part.trim().toLowerCase().split(";");
			const qParam = params.map((param) => param.trim()).find((param) => param.startsWith("q="));
			const q = qParam ? Number(qParam.slice(2)) : 1;
			return { type: (type ?? "").trim(), q: Number.isFinite(q) ? q : 0 };
		})
		.filter((entry) => entry.type.length > 0);
}

/** Markdown/JSON only when explicitly requested and not out-ranked by text/html. */
export function preferredFormat(accept: string | null): NegotiatedFormat {
	const entries = parseAccept(accept);
	const q = (type: string) => entries.find((entry) => entry.type === type)?.q ?? 0;
	const html = Math.max(q("text/html"), q("application/xhtml+xml"));
	const markdown = q("text/markdown");
	const json = q("application/json");
	if (markdown > 0 && markdown >= html && markdown >= json) return "markdown";
	if (json > 0 && json > html) return "json";
	return "html";
}

export interface PublishedPage {
	collection: string;
	document: PageDocument;
}

export interface PublishedIndexEntry {
	path: string;
	title: string;
	description?: string | undefined;
}

export interface BranchOverlayDoc {
	title: string;
	seo: PageDocument["seo"];
	sections: PageDocument["sections"];
}

export interface EdgeDeps {
	site: SektorSiteConfig;
	/** Full published set (llms-full.txt, and the fallback when the O(1) lookups are absent). */
	listPublishedPages(): Promise<PublishedPage[]>;
	loadFacts(): Promise<FactValues>;
	/** O(1): resolve one published page by path (slug index + slug lookup). */
	findPublishedPage?(path: string): Promise<PublishedPage | null>;
	/** O(1) index for /llms.txt (`sektor_slug_index`), no content scan. */
	listPublishedIndex?(): Promise<PublishedIndexEntry[]>;
	/** Branch overlay for signed previews. */
	loadOverlay?(branch: string, collection: string, slug: string): Promise<BranchOverlayDoc | null>;
}

export interface EdgeRequestContext {
	branch?: string | null | undefined;
}

const SKIP_PREFIXES = ["/_emdash", "/_astro", "/_image", "/_server-islands"];

function siteUrl(deps: EdgeDeps, request: Request): string {
	return deps.site.site.url ?? new URL(request.url).origin;
}

async function renderPage(deps: EdgeDeps, page: PublishedPage, facts: FactValues): Promise<{ markdown: string; sections: unknown; missing: string[] }> {
	const upcast = upcastSectionTree(page.document.sections, deps.site.registry.definitions).sections;
	const resolved = resolvePageFacts(upcast, facts);
	return {
		markdown: serializePageToMarkdown(page.document, resolved.sections, deps.site.registry.definitions),
		sections: resolved.sections,
		missing: resolved.missing,
	};
}

function respond(body: string, contentType: string): Response {
	return new Response(body, {
		status: 200,
		headers: {
			"content-type": contentType,
			vary: "Accept",
			"cache-control": "public, max-age=60, stale-while-revalidate=300",
			"x-sektor-surface": contentType.split(";")[0] ?? contentType,
		},
	});
}

/** Returns a Response for agent surfaces, or `null` to pass through to Astro SSR. */
export async function handleEdgeRequest(request: Request, deps: EdgeDeps, context: EdgeRequestContext = {}): Promise<Response | null> {
	if (request.method !== "GET" && request.method !== "HEAD") return null;
	const url = new URL(request.url);
	const path = normalisePath(url.pathname);
	if (SKIP_PREFIXES.some((prefix) => path.startsWith(prefix))) return null;

	if (path === "/llms.txt" || path === "/llms-full.txt") {
		const base = siteUrl(deps, request);
		const site = { name: deps.site.site.name, description: deps.site.site.description, url: base };
		if (path === "/llms.txt") {
			const index = deps.listPublishedIndex
				? await deps.listPublishedIndex()
				: (await deps.listPublishedPages()).map((page) => ({
						title: page.document.title,
						path: pathFor(deps.site, page.collection, page.document.slug),
						description: page.document.seo.description,
					}));
			return respond(generateLlmsTxt(site, index), "text/plain; charset=utf-8");
		}
		const pages = await deps.listPublishedPages();
		const facts = await deps.loadFacts();
		const rendered = await Promise.all(
			pages.map(async (page) => ({
				path: pathFor(deps.site, page.collection, page.document.slug),
				markdown: (await renderPage(deps, page, facts)).markdown,
			})),
		);
		return respond(generateLlmsFullTxt(site, rendered), "text/plain; charset=utf-8");
	}

	const format = preferredFormat(request.headers.get("accept"));
	if (format === "html") return null;
	let page = deps.findPublishedPage
		? await deps.findPublishedPage(path)
		: ((await deps.listPublishedPages()).find((candidate) => normalisePath(pathFor(deps.site, candidate.collection, candidate.document.slug)) === path) ?? null);
	if (!page) return null;
	if (context.branch && deps.loadOverlay) {
		const overlay = await deps.loadOverlay(context.branch, page.collection, page.document.slug);
		if (overlay) page = { ...page, document: { ...page.document, title: overlay.title, seo: overlay.seo, sections: overlay.sections } };
	}
	const facts = await deps.loadFacts();
	const rendered = await renderPage(deps, page, facts);
	if (format === "markdown") return respond(rendered.markdown, "text/markdown; charset=utf-8");
	return respond(
		JSON.stringify({
			path,
			collection: page.collection,
			title: page.document.title,
			seo: page.document.seo,
			sections: rendered.sections,
			facts,
			unresolvedFacts: rendered.missing,
		}),
		"application/json; charset=utf-8",
	);
}
