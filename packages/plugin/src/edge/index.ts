/**
 * Astro middleware glue for the public edge. In order:
 *  1. `POST /_sektor/telemetry` — Sentinel + bandit beacon ingest (400 on malformed);
 *  2. signed branch previews (`?branch&exp&sig` via Web Crypto HMAC, or
 *     `SEKTOR_PREVIEW_BRANCH` for Worker preview isolation) — tampered/expired = 403;
 *  3. Markdown/JSON negotiation + llms.txt via O(1) `sektor_slug_index` lookups;
 *  4. sticky bandit bucketing before HTML streams (HMAC-hashed `sektor_vid`, zero PII);
 *  5. SSR, with an unhandled-500 / non-bot-404 trap feeding Sentinel.
 * Preview responses carry `X-Robots-Tag: noindex, nofollow` + `X-Sektor-Branch`.
 */
import { BRANCH_SLUG_PATTERN, errorMessage, normalisePath, randomHex, verifyBranchPreviewToken, type FactValue } from "@sektor/core";
import type { MiddlewareHandler } from "astro";

import { applyBanditVariant, resolveBanditAssignment, visitorHash, VISITOR_COOKIE, type BanditAssignment } from "../bandits/service.js";
import { loadBranchOverlay, resolvePreviewSecret, type BranchOverlay } from "../branch/overlay.js";
import { createKyselyDriver } from "../db/driver.js";
import { SektorRepository, type MigrationGate } from "../db/repository.js";
import { toPageDocument } from "../content/pages.js";
import { TELEMETRY_PATH } from "../sentinel/beacon.js";
import { ingestTelemetry, recordHttpAnomaly, type IngestDeps } from "../sentinel/ingest.js";
import { collectionsOf, pathFor, sectionsFieldOf, type SektorSiteConfig } from "../site-config.js";
import { injectThemeOverrides, loadActiveThemeCss } from "../theme/service.js";
import { handleEdgeRequest, type EdgeDeps, type PublishedIndexEntry, type PublishedPage } from "./negotiate.js";

export { prepareSections, type RenderableSection } from "./render.js";
export { readSections } from "../content/pages.js";
export { handleEdgeRequest, preferredFormat, type EdgeDeps, type NegotiatedFormat, type PublishedPage, type PublishedIndexEntry } from "./negotiate.js";
export { applyBanditVariant, type BanditAssignment } from "../bandits/service.js";
export { SEKTOR_BEACON_SOURCE, TELEMETRY_PATH } from "../sentinel/beacon.js";
export type { BranchOverlay } from "../branch/overlay.js";

const migrationGate: MigrationGate = {};
const SKIP_PREFIXES = ["/_emdash", "/_astro", "/_image", "/_server-islands", TELEMETRY_PATH];
/** Browser-initiated misses that are never content defects. */
const NOISE_404 = /^\/(favicon\.ico|apple-touch-icon[\w.-]*\.png|robots\.txt|sitemap\.xml|\.well-known\/.*)$/i;

/** Per-request Sektor state handed to pages through `Astro.locals.sektor`. */
export interface SektorLocals {
	branch: string | null;
	bandit: BanditAssignment | null;
}

function record(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function entryDocument(collection: string, field: string, entry: { id: string; data: unknown }): PublishedPage {
	const data = record(entry.data);
	const seo = record(data.seo);
	const pick = (value: unknown) => (typeof value === "string" && value.length > 0 ? value : null);
	const document = toPageDocument(
		{
			id: typeof data.id === "string" ? data.id : entry.id,
			type: collection,
			slug: entry.id,
			status: "published",
			locale: null,
			data,
			seo: { title: pick(seo.title), description: pick(seo.description), image: pick(seo.image), canonical: pick(seo.canonical), noIndex: seo.noIndex === true },
			createdAt: "",
			updatedAt: "",
			publishedAt: null,
		},
		data,
		field,
	);
	return { collection, document };
}

async function listPublished(site: SektorSiteConfig): Promise<PublishedPage[]> {
	const { getEmDashCollection } = await import("emdash");
	const field = sectionsFieldOf(site);
	const pages: PublishedPage[] = [];
	for (const collection of collectionsOf(site)) {
		const result = await getEmDashCollection(collection, { status: "published", limit: 500 });
		if (result.error) throw result.error;
		for (const entry of result.entries) pages.push(entryDocument(collection, field, entry));
	}
	return pages;
}

async function defaultRepo(): Promise<SektorRepository> {
	const { getDb } = await import("emdash/runtime");
	return new SektorRepository(createKyselyDriver(await getDb()), () => new Date(), undefined, migrationGate);
}

async function defaultEnv(): Promise<Record<string, unknown>> {
	try {
		const module = await import("cloudflare:workers");
		return module.env;
	} catch (error) {
		if (/cloudflare:|ERR_UNSUPPORTED_ESM_URL_SCHEME|Cannot find (module|package)|Failed to (load|resolve)/i.test(`${errorMessage(error)} ${String((error as { code?: unknown }).code ?? "")}`)) return {};
		throw error;
	}
}

/** Canonical facts for SSR (D1 values over seed snapshot). */
export async function loadSiteFacts(site: SektorSiteConfig): Promise<Record<string, FactValue>> {
	const repo = await defaultRepo();
	return { ...(site.seedFacts ?? {}), ...(await repo.getFacts()) };
}

/** Branch overlay for SSR pages rendering a signed preview (`Astro.locals.sektor.branch`). */
export async function loadPreviewOverlay(branch: string, collection: string, slug: string): Promise<BranchOverlay | null> {
	return loadBranchOverlay(await defaultRepo(), branch, collection, slug);
}

/** Default inverse of `pathFor`: `/` -> `home`, `/pricing` -> `pricing`. */
export function slugForPath(site: SektorSiteConfig, path: string): { collection: string; slug: string } | null {
	const clean = normalisePath(path);
	for (const collection of collectionsOf(site)) {
		const slug = clean === "/" ? "home" : clean.slice(1);
		if (slug.length === 0 || (slug.includes("/") && site.pathFor === undefined)) continue;
		if (normalisePath(pathFor(site, collection, slug)) === clean) return { collection, slug };
	}
	return null;
}

export interface SektorEdgeOptions {
	site: SektorSiteConfig;
	/** Override data loading (custom hosts, tests). */
	deps?: Partial<Omit<EdgeDeps, "site">> & {
		repo?: () => Promise<SektorRepository>;
		env?: () => Promise<Record<string, unknown>>;
		now?: () => Date;
	};
}

interface RuntimeContext {
	repo: SektorRepository;
	env: Record<string, unknown>;
}

function cookieValue(header: string | null, name: string): string | null {
	if (!header) return null;
	for (const part of header.split(";")) {
		const [key, ...rest] = part.trim().split("=");
		if (key === name) return rest.join("=");
	}
	return null;
}

function json(body: unknown, status: number): Response {
	return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}

export function sektorEdgeMiddleware(options: SektorEdgeOptions): MiddlewareHandler {
	const site = options.site;
	const now = options.deps?.now ?? (() => new Date());
	let runtime: Promise<RuntimeContext> | undefined;
	const getRuntime = (): Promise<RuntimeContext> => {
		if (!runtime) {
			runtime = (async () => ({ repo: await (options.deps?.repo ?? defaultRepo)(), env: await (options.deps?.env ?? defaultEnv)() }))().catch((error: unknown) => {
				runtime = undefined;
				throw error;
			});
		}
		return runtime;
	};
	// Workers reuse isolates: the repo handle is per request (fresh D1 binding), the env is stable.
	const repoFor = async (): Promise<SektorRepository> => (options.deps?.repo ? (await getRuntime()).repo : defaultRepo());
	const field = sectionsFieldOf(site);

	const findPublishedPage = async (path: string): Promise<PublishedPage | null> => {
		const target = slugForPath(site, path);
		if (!target) return null;
		const repo = await repoFor();
		const indexed = await repo.getSlugIndex(target.collection, target.slug);
		if (indexed && indexed.status !== "published") return null;
		const { getEmDashEntry } = await import("emdash");
		const result = await getEmDashEntry(target.collection, target.slug);
		if (result.error) throw result.error;
		if (!result.entry) return null;
		const page = entryDocument(target.collection, field, result.entry);
		if (!indexed) {
			// Lazy self-heal for entries written outside Sektor (seeds, imports).
			await repo.upsertSlugIndex({ collection: target.collection, slug: target.slug, entryId: page.document.slug, status: "published", title: page.document.title, description: page.document.seo.description ?? null });
		}
		return page;
	};

	const listPublishedIndex = async (): Promise<PublishedIndexEntry[]> => {
		const repo = await repoFor();
		let rows = await repo.listSlugIndex({ status: "published" });
		if (rows.length === 0) {
			for (const page of await listPublished(site)) {
				await repo.upsertSlugIndex({ collection: page.collection, slug: page.document.slug, entryId: page.document.slug, status: "published", title: page.document.title, description: page.document.seo.description ?? null });
			}
			rows = await repo.listSlugIndex({ status: "published" });
		}
		return rows
			.filter((row) => collectionsOf(site).includes(row.collection))
			.map((row) => ({ path: pathFor(site, row.collection, row.slug), title: row.title, ...(row.description ? { description: row.description } : {}) }));
	};

	const deps: EdgeDeps = {
		site,
		listPublishedPages: options.deps?.listPublishedPages ?? (() => listPublished(site)),
		loadFacts: options.deps?.loadFacts ?? (async () => ({ ...(site.seedFacts ?? {}), ...(await (await repoFor()).getFacts()) })),
		findPublishedPage: options.deps?.findPublishedPage ?? findPublishedPage,
		listPublishedIndex: options.deps?.listPublishedIndex ?? listPublishedIndex,
		loadOverlay: options.deps?.loadOverlay ?? (async (branch, collection, slug) => loadBranchOverlay(await repoFor(), branch, collection, slug)),
	};

	const ingestDeps = async (): Promise<IngestDeps> => ({ repo: await repoFor(), registry: site.registry.definitions, now });

	// Running experiments per page, cached briefly per isolate (one indexed query otherwise).
	const banditCache = new Map<string, { at: number; running: boolean }>();

	return async (context, next) => {
		const request = context.request;
		const url = new URL(request.url);
		const path = normalisePath(url.pathname);

		// 1. Telemetry ingest.
		if (path === TELEMETRY_PATH) {
			if (request.method !== "POST") return json({ ok: false, code: "METHOD_NOT_ALLOWED" }, 405);
			const outcome = await ingestTelemetry(await ingestDeps(), await request.text());
			return outcome ? json({ ok: true, ...outcome }, 202) : json({ ok: false, code: "BAD_PAYLOAD" }, 400);
		}
		if (SKIP_PREFIXES.some((prefix) => path.startsWith(prefix))) return next();

		// 2. Signed branch previews.
		const { env } = await getRuntime();
		let branch: string | null = null;
		const requested = url.searchParams.get("branch");
		if (requested !== null) {
			const check = await verifyBranchPreviewToken(requested, url.searchParams.get("exp") ?? "", url.searchParams.get("sig") ?? "", await resolvePreviewSecret(await repoFor(), env), now().getTime());
			if (!check.ok) {
				return new Response(`Sektor preview link rejected (${check.reason}).`, { status: 403, headers: { "content-type": "text/plain; charset=utf-8", "x-robots-tag": "noindex, nofollow", "cache-control": "no-store" } });
			}
			branch = requested;
		} else if (typeof env.SEKTOR_PREVIEW_BRANCH === "string" && BRANCH_SLUG_PATTERN.test(env.SEKTOR_PREVIEW_BRANCH)) {
			branch = env.SEKTOR_PREVIEW_BRANCH;
		}
		const locals: SektorLocals = { branch, bandit: null };
		(context.locals as { sektor?: SektorLocals }).sektor = locals;
		const finalize = (response: Response, setCookie?: string): Response => {
			if (!branch && !setCookie) return response;
			const out = new Response(response.body, response);
			if (branch) {
				out.headers.set("x-robots-tag", "noindex, nofollow");
				out.headers.set("x-sektor-branch", branch);
				out.headers.set("cache-control", "private, no-store");
			}
			if (setCookie) {
				out.headers.append("set-cookie", setCookie);
				out.headers.set("cache-control", "private, no-store");
			}
			return out;
		};

		// 3. Agent surfaces.
		const negotiated = await handleEdgeRequest(request, deps, { branch });
		if (negotiated) return finalize(negotiated);

		// 4. Sticky bandit bucketing (only pages with a running experiment get a cookie).
		let setCookie: string | undefined;
		const target = request.method === "GET" && !/\.[a-z0-9]{1,8}$/i.test(path) ? slugForPath(site, path) : null;
		if (target) {
			const cached = banditCache.get(target.slug);
			const repo = await repoFor();
			let running = cached && now().getTime() - cached.at < 15_000 ? cached.running : undefined;
			if (running === undefined) {
				running = (await repo.listExperiments({ status: "running", pageSlug: target.slug })).length > 0;
				banditCache.set(target.slug, { at: now().getTime(), running });
			}
			if (running) {
				let vid = cookieValue(request.headers.get("cookie"), VISITOR_COOKIE);
				if (!vid || !/^[a-f0-9]{32}$/.test(vid)) {
					vid = randomHex(16);
					setCookie = `${VISITOR_COOKIE}=${vid}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${url.protocol === "https:" ? "; Secure" : ""}`;
				}
				locals.bandit = await resolveBanditAssignment(repo, target.slug, await visitorHash(await resolvePreviewSecret(repo, env), vid));
			}
		}

		// 5. SSR + 404/500 trap.
		let response: Response;
		try {
			response = await next();
		} catch (error) {
			await recordHttpAnomaly(await ingestDeps(), { status: 500, path, userAgent: request.headers.get("user-agent"), message: errorMessage(error) }).catch(() => false);
			throw error;
		}
		if ((response.status === 404 && !NOISE_404.test(path)) || response.status >= 500) {
			await recordHttpAnomaly(await ingestDeps(), { status: response.status, path, userAgent: request.headers.get("user-agent") }).catch(() => false);
		}
		if (response.status >= 200 && response.status < 300 && (response.headers.get("content-type") ?? "").toLowerCase().includes("text/html")) {
			const themeCss = await loadActiveThemeCss(await repoFor()).catch(() => "");
			if (themeCss) response = await injectThemeOverrides(response, themeCss);
		}
		return finalize(response, setCookie);
	};
}

/** Re-exported for pages: apply the visitor's assigned variant to section props before rendering. */
export function sectionsForVisitor<T extends { id: string; props: Record<string, unknown> }>(sections: T[], bandit: BanditAssignment | null | undefined): T[] {
	return bandit ? (applyBanditVariant(sections as never, bandit) as unknown as T[]) : sections;
}
