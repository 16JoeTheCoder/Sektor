/**
 * SektorService — the single engine behind MCP tools, lifecycle hooks, cron and the
 * admin UI. Depends only on structural host contracts so it runs identically inside
 * EmDash (`ctx.content`, `getDb()`) and inside the SQLite conformance host in tests.
 */
import {
	DEFAULT_BLAST_RADIUS,
	PageDocumentSchema,
	PatchError,
	applyPatch,
	computeTokenSavings,
	createId,
	hashJson,
	repairAlertTuples,
	simulateShadowPatch,
	utf8ByteLength,
	buildFactDependencyIndex,
	canonicalJson,
	cloneJson,
	compileSiteBriefL0,
	computeFactCascadePatches,
	diffDocuments,
	errorMessage,
	estimateTokens,
	evaluatePolicy,
	expandBlueprint,
	findSection,
	referencedFactKeys,
	resolvePageFacts,
	resolveSectionFacts,
	summarizeOps,
	truncate,
	upcastSection,
	upcastSectionTree,
	walkSections,
	type AnySectionDefinition,
	type FactValue,
	type PageDocument,
	type PolicyResult,
	type PolicyViolation,
	type Section,
	type SectionSource,
	type AdapterStatus,
	type BlastRadiusLimits,
	type Rfc6902Op,
	type SavingsOpKind,
	type SektorAdapterRegistry,
	type SiteBriefL0,
} from "@sektor/core";
import { z } from "zod";

import type { BriefCache } from "../cache/brief-cache.js";
import {
	draftData,
	listAllEntries,
	liveData,
	toPageDocument,
	toWriteInput,
	type PageRecord,
	type SektorContentHost,
} from "../content/pages.js";
import { createSqlLockAdapter, type SektorRepository, type SnapshotRow } from "../db/repository.js";
import {
	CmsMemoryInput,
	DecisionPayload,
	MediaFilterSchema,
	ForgetPayload,
	PlaybookPayload,
	UpdateFactPayload,
	type CmsMemoryArgs,
	type CmsPatchArgs,
	type CmsReadArgs,
	type CmsVerifyArgs,
	type PatchModeAction,
	patchCommand,
} from "../mcp/schemas.js";
import { collectionsOf, pathFor, sectionsFieldOf, type SektorSiteConfig } from "../site-config.js";
import { mediaIndexRow, type MediaItemLike } from "./media.js";
import type { SelfHealAlert } from "./self-heal.js";
import { branchAction, patchBranch, readBranchDocument, verifyBranch } from "../branch/service.js";
import { banditAction } from "../bandits/service.js";
import { flightAction } from "../telemetry/recorder.js";
import { operatorAction } from "../operators/runners.js";
import { sentinelAction } from "../sentinel/service.js";

export const PUBLISH_MIN_ROLE = 40; // EmDash `content:publish_any`

export interface Principal {
	id: string;
	role: number | null;
	origin: "mcp" | "api" | "admin" | "hook" | "cron";
	/** Agent session for blast-radius accounting + flight recorder grouping. */
	sessionId?: string | undefined;
}

/** Page-level state the flight recorder snapshots and restores (no status/slug). */
export interface PageState {
	title: string;
	seo: PageDocument["seo"];
	sections: Section[];
}

export function pageState(document: Pick<PageDocument, "title" | "seo" | "sections">): PageState {
	const seo: PageDocument["seo"] = {};
	for (const key of ["title", "description", "canonical", "ogImage"] as const) {
		const value = document.seo[key];
		if (typeof value === "string" && value.length > 0) seo[key] = value;
	}
	return cloneJson({ title: document.title, seo, sections: document.sections });
}

export const EMPTY_PAGE_STATE: PageState = { title: "", seo: {}, sections: [] };

export function sessionIdFor(principal: Principal, now: Date): string {
	if (principal.sessionId) return principal.sessionId;
	const window = now.toISOString().slice(0, 13);
	return `${principal.origin}:${principal.id}:${window}`;
}

export interface ServiceLog {
	debug(message: string, data?: unknown): void;
	info(message: string, data?: unknown): void;
	warn(message: string, data?: unknown): void;
	error(message: string, data?: unknown): void;
}

export interface MediaHost {
	list(options?: { limit?: number; cursor?: string; mimeType?: string }): Promise<{ items: MediaItemLike[]; cursor?: string; hasMore: boolean }>;
}

export interface SektorServiceDeps {
	site: SektorSiteConfig;
	repo: SektorRepository;
	content: SektorContentHost;
	media?: MediaHost | undefined;
	cache: BriefCache;
	log: ServiceLog;
	adapters: SektorAdapterRegistry;
	now?: () => Date;
	/** Shared per isolate so seeding runs once, not once per request. */
	bootstrapState?: { promise?: Promise<void> | undefined };
	/** Worker env (bindings + vars). Empty in Node; read for paid adapters, secrets and GitHub config. */
	env?: Readonly<Record<string, unknown>> | undefined;
	adapterStatus?: readonly AdapterStatus[] | undefined;
	blastRadius?: BlastRadiusLimits | undefined;
}

export type Failure = { ok: false; code: string; message: string } & Record<string, unknown>;

export function fail(code: string, message: string, extra: Record<string, unknown> = {}): Failure {
	return { ok: false, code, message, ...extra };
}

function sourceFor(principal: Principal): SectionSource {
	if (principal.origin === "admin") return "human";
	if (principal.origin === "mcp" || principal.origin === "api") return "agent";
	return "plugin";
}

function fingerprint(violation: PolicyViolation): string {
	return `${violation.code}|${violation.sectionId ?? ""}|${violation.pointer ?? ""}`;
}

function compactViolation(violation: PolicyViolation): Record<string, unknown> {
	return {
		code: violation.code,
		...(violation.sectionId ? { sectionId: violation.sectionId } : {}),
		...(violation.pointer ? { pointer: violation.pointer } : {}),
		message: violation.message,
		...(violation.suggestedPatch ? { fix: violation.suggestedPatch } : {}),
	};
}

/** Compact pointer to a remaining publish blocker (full messages come from cms_verify audit). */
function blockerRef(violation: PolicyViolation): Record<string, unknown> {
	return { code: violation.code, ...(violation.sectionId ? { sectionId: violation.sectionId } : {}), ...(violation.pointer ? { pointer: violation.pointer } : {}) };
}

const BLOCKING_ON_TOUCH = new Set(["schema", "structure", "design", "facts"]);

export class SektorService {
	private readonly site: SektorSiteConfig;
	private readonly repo: SektorRepository;
	private readonly content: SektorContentHost;
	private readonly cache: BriefCache;
	private readonly log: ServiceLog;
	private readonly adapters: SektorAdapterRegistry;
	private readonly media: MediaHost | undefined;
	private readonly now: () => Date;
	private readonly jsonSchemaCache = new Map<string, unknown>();
	private readonly bootstrapState: { promise?: Promise<void> | undefined };
	readonly env: Readonly<Record<string, unknown>>;
	readonly adapterStatus: readonly AdapterStatus[];
	readonly blastRadius: BlastRadiusLimits;
	/** Observable counters (tests assert O(1) slug reads perform zero collection scans). */
	readonly stats = { collectionScans: 0, slugIndexHits: 0, slugIndexHeals: 0 };

	constructor(deps: SektorServiceDeps) {
		this.site = deps.site;
		this.repo = deps.repo;
		this.content = deps.content;
		this.cache = deps.cache;
		this.log = deps.log;
		this.adapters = deps.adapters;
		this.media = deps.media;
		this.now = deps.now ?? (() => new Date());
		this.bootstrapState = deps.bootstrapState ?? {};
		this.env = deps.env ?? {};
		this.adapterStatus = deps.adapterStatus ?? [];
		this.blastRadius = deps.blastRadius ?? { ...DEFAULT_BLAST_RADIUS };
	}

	get repository(): SektorRepository {
		return this.repo;
	}
	get siteConfig(): SektorSiteConfig {
		return this.site;
	}
	get adapterRegistry(): SektorAdapterRegistry {
		return this.adapters;
	}
	get contentHost(): SektorContentHost {
		return this.content;
	}
	get briefCache(): BriefCache {
		return this.cache;
	}
	get logger(): ServiceLog {
		return this.log;
	}
	nowIso(): string {
		return this.now().toISOString();
	}
	sourceFor(principal: Principal): SectionSource {
		return sourceFor(principal);
	}

	get registry(): ReadonlyMap<string, AnySectionDefinition> {
		return this.site.registry.definitions;
	}

	private iso(): string {
		return this.now().toISOString();
	}

	/** Migrate tables, seed blueprints + facts from the site config. Idempotent. */
	async bootstrap(): Promise<void> {
		if (!this.bootstrapState.promise) {
			this.bootstrapState.promise = (async () => {
				await this.repo.init();
				const existing = new Set((await this.repo.listBlueprints()).map((blueprint) => blueprint.slug));
				for (const blueprint of this.site.blueprints) {
					if (!existing.has(blueprint.slug) && !(await this.repo.hasTombstone("blueprint", blueprint.slug))) await this.repo.upsertBlueprint(blueprint);
				}
				const facts = await this.repo.getFacts();
				for (const [key, value] of Object.entries(this.site.seedFacts ?? {})) {
					if (!Object.hasOwn(facts, key)) await this.repo.setFact(key, value, "seed");
				}
				// Seeded/imported entries never fired save hooks: index their fact refs once.
				if ((await this.repo.getMeta("fact_refs_indexed")) === undefined) {
					await this.rebuildFactRefs();
					await this.repo.setMeta("fact_refs_indexed", this.iso());
				}
				if ((await this.repo.getMeta("slug_index_built")) === undefined) {
					await this.listPages();
					await this.repo.setMeta("slug_index_built", this.iso());
				}
			})().catch((error: unknown) => {
				this.bootstrapState.promise = undefined;
				throw error;
			});
		}
		return this.bootstrapState.promise;
	}

	// ------------------------------------------------------------- page access --
	async recordFor(collection: string, itemId: string): Promise<PageRecord | null> {
		const versioned = await this.content.getVersioned(collection, itemId);
		if (!versioned) return null;
		const item = versioned.item;
		const data = await draftData(this.content, collection, item);
		const document = toPageDocument(item, data, sectionsFieldOf(this.site));
		return {
			collection,
			entryId: item.id,
			slug: document.slug,
			status: item.status,
			rev: versioned._rev,
			document,
			item,
			hasLiveRevision: Boolean(item.liveRevisionId) || item.status === "published",
		};
	}

	/**
	 * O(1) slug lookup through `sektor_slug_index`. A miss or a stale row (entry renamed or
	 * created outside Sektor) triggers one lazy self-heal scan that rebuilds the index.
	 */
	async findPage(collection: string, slug: string): Promise<PageRecord | null> {
		const indexed = await this.repo.getSlugIndex(collection, slug);
		if (indexed) {
			const record = await this.recordFor(collection, indexed.entryId);
			if (record && record.slug === slug) {
				this.stats.slugIndexHits++;
				return record;
			}
			await this.repo.deleteSlugIndex(collection, slug);
		}
		this.stats.slugIndexHeals++;
		let found: PageRecord | null = null;
		for (const item of await this.scanCollection(collection)) {
			const record = await this.recordFor(collection, item.id);
			if (!record) continue;
			await this.indexRecord(record);
			if (!found && (item.slug === slug || (item.slug === null && item.id === slug))) found = record;
		}
		return found;
	}

	private async scanCollection(collection: string) {
		this.stats.collectionScans++;
		return listAllEntries(this.content, collection);
	}

	/** Write the slug-index row for a record (live title/description for published pages). */
	async indexRecord(record: PageRecord): Promise<void> {
		let title = record.document.title;
		let description = record.document.seo.description ?? null;
		if (record.hasLiveRevision) {
			const live = await liveData(this.content, record.collection, record.item);
			if (live) {
				const liveDoc = toPageDocument(record.item, live, sectionsFieldOf(this.site));
				title = liveDoc.title;
				description = liveDoc.seo.description ?? null;
			}
		}
		await this.repo.upsertSlugIndex({
			collection: record.collection,
			slug: record.slug,
			entryId: record.entryId,
			status: record.hasLiveRevision ? "published" : record.status,
			title,
			description,
		});
	}

	/**
	 * EmDash skips save hooks for plugin writes, so every Sektor mutation calls this
	 * explicitly: fact re-index (`sektor_facts_refs`) + slug index + L0 brief invalidation.
	 */
	async reindexAfterWrite(collection: string, entryId: string): Promise<PageRecord | null> {
		const record = await this.recordFor(collection, entryId);
		if (record) {
			await this.refreshFactRefs(collection, entryId, record.slug, record.document.sections);
			await this.indexRecord(record);
		}
		await this.cache.invalidate();
		return record;
	}

	async listPages(): Promise<PageRecord[]> {
		const records: PageRecord[] = [];
		for (const collection of collectionsOf(this.site)) {
			for (const item of await this.scanCollection(collection)) {
				const record = await this.recordFor(collection, item.id);
				if (record) {
					records.push(record);
					await this.indexRecord(record);
				}
			}
		}
		return records.sort((a, b) => `${a.collection}/${a.slug}`.localeCompare(`${b.collection}/${b.slug}`));
	}

	/** Published routes from `sektor_slug_index` (no content scan; kept fresh by writes + publish hooks). */
	async publishedPaths(): Promise<string[]> {
		const paths = new Set(this.site.staticPaths ?? ["/"]);
		const collections = collectionsOf(this.site);
		for (const row of await this.repo.listSlugIndex({ status: "published" })) {
			if (collections.includes(row.collection)) paths.add(pathFor(this.site, row.collection, row.slug));
		}
		return [...paths].sort();
	}

	/** EmDash `content:afterDelete`: drop the slug-index row and fact refs of a deleted entry. */
	async onContentDeleted(collection: string, entryId: string): Promise<void> {
		if (!collectionsOf(this.site).includes(collection)) return;
		await this.repo.deleteSlugIndexForEntry(collection, entryId);
		await this.repo.deleteFactRefsForEntry(collection, entryId);
		await this.cache.invalidate();
	}

	async facts(): Promise<Record<string, FactValue>> {
		return { ...(this.site.seedFacts ?? {}), ...(await this.repo.getFacts()) };
	}

	/** Evaluate the policy gate for a document (paths = published routes + static paths). */
	async gate(collection: string, document: PageDocument, cached?: { paths: string[]; facts: Record<string, FactValue> }): Promise<PolicyResult> {
		const paths = cached?.paths ?? (await this.publishedPaths());
		const facts = cached?.facts ?? (await this.facts());
		return evaluatePolicy({
			page: document,
			routes: { paths },
			themeTokens: this.site.themeTokens,
			registry: this.registry,
			facts,
			pagePath: pathFor(this.site, collection, document.slug),
		});
	}

	private legacyCount(sections: readonly Section[]): string[] {
		const ids: string[] = [];
		walkSections(sections, (section) => {
			const definition = this.registry.get(section.type);
			if (definition && section.version < definition.version) ids.push(section.id);
		});
		return ids;
	}

	// ---------------------------------------------------------------- L0 brief --
	async siteBrief(forceRefresh = false): Promise<{ brief: SiteBriefL0; tokens: number; hash: string; cached: boolean; blueprints: string[] }> {
		await this.bootstrap();
		if (!forceRefresh) {
			const cached = await this.cache.get();
			if (cached) return { brief: cached.brief, tokens: cached.tokens, hash: cached.brief.hash, cached: true, blueprints: cached.brief.blueprints };
		}
		const pages = await this.listPages();
		const paths = await this.publishedPaths();
		const facts = await this.facts();
		let policyErrors = 0;
		let legacy = 0;
		for (const record of pages) {
			policyErrors += (await this.gate(record.collection, record.document, { paths, facts })).errors.length;
			legacy += this.legacyCount(record.document.sections).length;
		}
		const blueprints = (await this.repo.listBlueprints()).map((blueprint) => blueprint.slug);
		const openPackets = (await this.repo.listRepairPackets("open")).map((row) => ({ ...row.packet, sectionId: row.packet.sectionId }));
		const branches = (await this.repo.listBranches("active")).length;
		const { brief, tokens } = compileSiteBriefL0({
			site: { name: this.site.site.name, url: this.site.site.url },
			pages: pages.map((record) => ({
				slug: record.slug,
				path: pathFor(this.site, record.collection, record.slug),
				title: record.document.title,
				status: record.status,
			})),
			themeTokens: this.site.themeTokens,
			registry: this.registry,
			factKeys: [...this.site.facts.keys],
			alerts: {
				registryDrift: this.site.registry.drift.filter((alert) => alert.severity === "error").length,
				policyErrors,
				legacySections: legacy,
			},
			blueprints,
			repairAlerts: repairAlertTuples(openPackets, 3),
			branches,
			adapters: this.adapterFlags(),
		});
		await this.cache.set({ brief, tokens, compiledAt: this.iso() });
		return { brief, tokens, hash: brief.hash, cached: false, blueprints };
	}

	/** Compact adapter flags for L0: uppercase = paid binding active. */
	adapterFlags(): string {
		const short: Record<string, string> = { lock: "lock", vectorMemory: "vec", visualOracle: "vis", workflow: "wf", telemetry: "tel" };
		if (this.adapterStatus.length === 0) return "free";
		const paid: Record<string, string> = { "durable-object": "DO", vectorize: "VEC", "browser-rendering": "BR", workflows: "WF", "analytics-engine": "AE" };
		return this.adapterStatus.map((status) => `${short[status.seam] ?? status.seam}=${status.mode === "paid" ? (paid[status.kind] ?? status.kind.toUpperCase()) : status.kind}`).join(" ");
	}

	// -------------------------------------------------------------------- read --
	private jsonSchemaFor(definition: AnySectionDefinition): unknown {
		const key = `${definition.type}@${definition.version}`;
		let schema = this.jsonSchemaCache.get(key);
		if (schema === undefined) {
			const { $schema: _dialect, ...rest } = z.toJSONSchema(definition.schema, { target: "draft-7", unrepresentable: "any" }) as Record<string, unknown>;
			schema = rest;
			this.jsonSchemaCache.set(key, schema);
		}
		return schema;
	}

	async read(args: CmsReadArgs): Promise<Record<string, unknown> | Failure> {
		await this.bootstrap();
		if (args.target === "media") {
			const filter = MediaFilterSchema.parse(args.mediaFilter ?? {});
			const rows = await this.repo.queryMedia({
				...(filter.aspectRatio ? { aspectRatio: filter.aspectRatio } : {}),
				...(filter.tone ? { tone: filter.tone } : {}),
				...(filter.tags ? { tags: filter.tags } : {}),
				...(filter.limit ? { limit: filter.limit } : {}),
			});
			return {
				ok: true,
				target: "media",
				media: rows.map((row) => ({
					id: row.mediaId,
					url: row.url,
					w: row.width,
					h: row.height,
					ar: row.aspectRatio,
					tone: row.tone,
					alt: row.alt,
					tags: row.tags,
				})),
			};
		}
		if (args.target === "schema") {
			const type = args.sectionType;
			const definition = type ? this.registry.get(type) : undefined;
			if (!definition) return fail("NOT_FOUND", `Unknown section type "${type ?? ""}"`, { known: [...this.registry.keys()] });
			return {
				ok: true,
				target: "schema",
				type: definition.type,
				version: definition.version,
				schema: this.jsonSchemaFor(definition),
				allowedTokens: definition.allowedTokens,
				defaults: definition.defaults,
			};
		}
		const collection = args.collection ?? "pages";
		if (!args.slug) return fail("BAD_REQUEST", "slug is required for page/section reads");
		const mainRecord = await this.findPage(collection, args.slug);
		if (!mainRecord) return fail("NOT_FOUND", `No ${collection} entry with slug "${args.slug}"`);
		let record = mainRecord;
		if (args.branch) {
			const overlay = await readBranchDocument(this, args.branch, collection, mainRecord);
			if ("ok" in overlay) return overlay;
			record = overlay;
		}
		const depth = args.depth ?? (args.target === "section" ? "L2" : "L1");

		if (depth === "L1") {
			const outline: Array<Record<string, unknown>> = [];
			walkSections(record.document.sections, (section, pointer, level) => {
				const definition = this.registry.get(section.type);
				outline.push({
					id: section.id,
					type: section.type,
					v: section.version,
					ptr: pointer,
					...(level > 1 ? { depth: level } : {}),
					...(definition ? {} : { unregistered: true }),
					...(definition && section.version < definition.version ? { legacy: true } : {}),
				});
			});
			const schemas: Record<string, unknown> = {};
			for (const type of args.schemas ?? []) {
				const definition = this.registry.get(type);
				if (definition) schemas[type] = { v: definition.version, schema: this.jsonSchemaFor(definition) };
			}
			const unknownTypes = (args.schemas ?? []).filter((type) => !this.registry.has(type));
			return {
				ok: true,
				target: "page",
				depth: "L1",
				collection,
				...(args.schemas && args.schemas.length > 0 ? { schemas } : {}),
				...(unknownTypes.length > 0 ? { unknownTypes } : {}),
				slug: record.slug,
				_rev: record.rev,
				...(args.branch ? { branch: args.branch } : {}),
				status: record.status,
				title: record.document.title,
				seo: {
					title: record.document.seo.title ?? null,
					descriptionChars: (record.document.seo.description ?? "").length,
					canonical: Boolean(record.document.seo.canonical),
					ogImage: Boolean(record.document.seo.ogImage),
				},
				sections: outline,
			};
		}

		const sectionId = args.sectionId;
		if (!sectionId) return fail("BAD_REQUEST", "sectionId is required for L2/L3 reads (get ids from L1)");
		const found = findSection(record.document.sections, sectionId);
		if (!found) return fail("NOT_FOUND", `Section ${sectionId} not found on ${record.slug}`);
		const definition = this.registry.get(found.section.type);
		if (!definition) return fail("UNKNOWN_SECTION_TYPE", `Section type "${found.section.type}" is not registered`);
		const upcast = upcastSection(found.section, definition);
		const base = {
			ok: true,
			target: "section",
			depth,
			collection,
			slug: record.slug,
			_rev: record.rev,
			pointer: found.pointer,
			section: upcast.section,
			...(upcast.upgraded ? { upcastFrom: upcast.fromVersion } : {}),
			schema: this.jsonSchemaFor(definition),
			allowedTokens: definition.allowedTokens,
		};
		if (depth === "L2") return base;

		const facts = await this.facts();
		const keys = referencedFactKeys([upcast.section]);
		const resolved = resolveSectionFacts(upcast.section, facts);
		const query = [args.intent ?? "", found.section.type, record.slug].join(" ").trim();
		const memory = await this.repo.searchMemory(query, { scopeSlug: record.slug, limit: 8 });
		return {
			...base,
			depth: "L3",
			facts: Object.fromEntries(keys.map((key) => [key, facts[key] ?? null])),
			resolvedProps: resolved.section.props,
			memory: memory.map((hit) => ({ kind: hit.kind, id: hit.id, scope: hit.scopeSlug, text: hit.text })),
		};
	}

	// ------------------------------------------------------------------- patch --
	private applyAction(document: PageDocument, action: PatchModeAction): PageDocument {
		switch (action.mode) {
			case "patch":
				return applyPatch<PageDocument>(document, action.ops);
			case "restyle": {
				const next = cloneJson(document);
				const found = findSection(next.sections, action.sectionId);
				if (!found) throw new PatchError("PATCH_PATH_NOT_FOUND", `Section ${action.sectionId} not found`, { opIndex: 0, pointer: "/sections" });
				const section = found.section;
				const styles = section.styles ?? {};
				if (action.tokens) {
					const tokens = { ...(styles.tokens ?? {}) };
					for (const [key, value] of Object.entries(action.tokens)) {
						if (value === "") delete tokens[key];
						else tokens[key] = value;
					}
					styles.tokens = tokens;
				}
				if (action.responsive) {
					const responsive = { ...(styles.responsive ?? {}) };
					for (const [bp, layer] of Object.entries(action.responsive) as Array<["sm" | "md" | "lg", Record<string, string>]>) {
						const merged = { ...(responsive[bp] ?? {}) };
						for (const [key, value] of Object.entries(layer)) {
							if (value === "") delete merged[key];
							else merged[key] = value;
						}
						responsive[bp] = merged;
					}
					styles.responsive = responsive;
				}
				section.styles = styles;
				return next;
			}
			case "reorder": {
				const current = document.sections.map((section) => section.id);
				const ordered = action.orderedIds;
				const sameSet = ordered.length === current.length && new Set(ordered).size === ordered.length && ordered.every((id) => current.includes(id));
				if (!sameSet) {
					throw new PatchError("PATCH_INVALID_OP", `orderedIds must be a permutation of the root section ids: ${current.join(", ")}`, {
						opIndex: 0,
						pointer: "/sections",
					});
				}
				const byId = new Map(document.sections.map((section) => [section.id, section]));
				return { ...cloneJson(document), sections: ordered.map((id) => cloneJson(byId.get(id) as Section)) };
			}
		}
	}

	stampTouched(before: PageDocument | null, after: PageDocument, principal: Principal): string[] {
		const previous = new Map<string, string>();
		if (before) walkSections(before.sections, (section) => previous.set(section.id, canonicalJson({ ...section, meta: null })));
		const touched: string[] = [];
		const at = this.iso();
		walkSections(after.sections, (section) => {
			if (previous.get(section.id) !== canonicalJson({ ...section, meta: null })) {
				touched.push(section.id);
				section.meta = { source: sourceFor(principal), createdBy: principal.id, updatedAt: at };
			}
		});
		return touched;
	}

	/** Apply a patch-mode command to a document (shared by production and branch writes). */
	applyActions(document: PageDocument, args: CmsPatchArgs): PageDocument {
		const command = patchCommand(args);
		if (command.mode === "blueprint") throw new PatchError("PATCH_INVALID_OP", "blueprint mode is applied by expandBlueprint", { opIndex: 0, pointer: "" });
		const actions: PatchModeAction[] = command.mode === "batch" ? command.actions : [command];
		let working = cloneJson(document);
		for (const action of actions) working = this.applyAction(working, action);
		return working;
	}

	/**
	 * Validate a candidate document against the envelope + policy gate. Blocking = new
	 * errors, or pre-existing schema/structure/design/facts errors in touched sections.
	 */
	async evaluateCandidate(
		collection: string,
		before: PageDocument | null,
		after: PageDocument,
		touched: readonly string[],
	): Promise<{ envelopeErrors: Array<{ pointer: string; message: string }>; beforeGate: PolicyResult | null; afterGate: PolicyResult; blocking: PolicyViolation[] }> {
		const envelope = PageDocumentSchema.safeParse(after);
		const envelopeErrors = envelope.success ? [] : envelope.error.issues.slice(0, 10).map((issue) => ({ pointer: `/${issue.path.join("/")}`, message: issue.message }));
		const paths = await this.publishedPaths();
		const facts = await this.facts();
		const beforeGate = before ? await this.gate(collection, before, { paths, facts }) : null;
		const afterGate = await this.gate(collection, after, { paths, facts });
		const preexisting = new Set((beforeGate?.errors ?? []).map(fingerprint));
		const touchedSet = new Set(touched);
		const blocking = afterGate.errors.filter(
			(error) => !preexisting.has(fingerprint(error)) || (BLOCKING_ON_TOUCH.has(error.check) && error.sectionId !== undefined && touchedSet.has(error.sectionId)),
		);
		return { envelopeErrors, beforeGate, afterGate, blocking };
	}

	/** Shadow Dry-Run report (zero persistence) for a candidate transition. */
	async shadowReport(collection: string, before: PageDocument | null, after: PageDocument): Promise<{ reverseOps: Rfc6902Op[]; invertible: boolean; policyScoreBefore: number; policyScoreAfter: number; scoreDelta: number }> {
		const current = before ?? { slug: after.slug, title: "", seo: {}, sections: [] };
		const shadow = simulateShadowPatch({
			currentPage: current,
			ops: diffDocuments(current, after),
			siteContext: { routes: await this.publishedPaths(), themeTokens: this.site.themeTokens, facts: await this.facts(), pagePath: pathFor(this.site, collection, after.slug) },
			registry: this.registry,
		});
		return { reverseOps: shadow.reverseOps, invertible: shadow.invertible, policyScoreBefore: shadow.policyScoreBefore, policyScoreAfter: shadow.policyScoreAfter, scoreDelta: shadow.scoreDelta };
	}

	/** Session blast-radius reservation through the `lock` adapter (DO when bound, D1 counter otherwise). */
	async reserveBlastRadius(principal: Principal, targetRef: string, bytes: number): Promise<Failure | null> {
		const lock = this.adapters.lock.reserveBlastRadius ? this.adapters.lock : createSqlLockAdapter(this.repo.driver);
		await this.repo.init();
		const sessionId = sessionIdFor(principal, this.now());
		const decision = await lock.reserveBlastRadius?.({ sessionId, targetRef, bytes }, this.blastRadius);
		if (!decision || decision.ok) return null;
		return fail(
			"BLAST_RADIUS_EXCEEDED",
			decision.reason === "pages"
				? `Session ${sessionId} already touched ${decision.pagesUsed} page(s); limit is ${decision.limits.maxPagesPerSession}. Start a new session or ask a human.`
				: `Session ${sessionId} already wrote ${decision.bytesUsed} bytes; limit is ${decision.limits.maxBytesPerSession}.`,
			{ sessionId, reason: decision.reason, pagesUsed: decision.pagesUsed, bytesUsed: decision.bytesUsed, limits: decision.limits, attempted: { targetRef, bytes } },
		);
	}

	/** Write a causal flight-recorder snapshot for a committed transition. Stores ops only (no free-text args). */
	async recordSnapshot(input: {
		targetRef: string;
		before: PageState;
		after: PageState;
		principal: Principal;
		toolName: string;
		opKind: SavingsOpKind;
		bytesIn: number;
		bytesOut: number;
		startedAt: number;
		policyScore: number | null;
		commitId?: string | undefined;
		branchSlug?: string | undefined;
	}): Promise<SnapshotRow> {
		const forwardOps = diffDocuments(input.before, input.after);
		const reverseOps = diffDocuments(input.after, input.before);
		const head = await this.repo.headSnapshot(input.targetRef);
		const savings = computeTokenSavings(input.bytesIn, input.bytesOut, input.opKind, utf8ByteLength(canonicalJson(input.before)));
		return this.repo.insertSnapshot({
			id: createId("snap"),
			commitId: input.commitId ?? createId("cmt"),
			sessionId: sessionIdFor(input.principal, this.now()),
			parentSnapshotId: head?.id ?? null,
			branchSlug: input.branchSlug ?? null,
			origin: input.principal.origin,
			principalId: input.principal.id,
			toolName: input.toolName,
			targetRef: input.targetRef,
			forwardOps,
			reverseOps,
			afterHash: hashJson(input.after),
			bytesIn: input.bytesIn,
			bytesOut: input.bytesOut,
			estTokensSaved: savings.estTokensSaved,
			latencyMs: Math.max(0, Date.now() - input.startedAt),
			policyScore: input.policyScore,
			createdAt: this.iso(),
		});
	}

	/**
	 * The single production write path: blast radius -> content write -> explicit re-index
	 * (facts + slug + KV brief) -> causal snapshot. Used by cms_patch, branch_merge,
	 * flight_rollback and bandit_promote.
	 */
	async commitPage(input: {
		collection: string;
		slug: string;
		record: PageRecord | null;
		after: PageState;
		principal: Principal;
		toolName: string;
		opKind: SavingsOpKind;
		bytesIn: number;
		startedAt: number;
		policyScore: number | null;
		commitId?: string | undefined;
		branchSlug?: string | undefined;
		skipBlastRadius?: boolean;
		responseBytes?: number;
	}): Promise<{ ok: true; entryId: string; newRev: string; snapshotId: string; saved: PageRecord } | Failure> {
		const targetRef = `${input.collection}/${input.slug}`;
		const before = input.record ? pageState(input.record.document) : EMPTY_PAGE_STATE;
		if (!input.skipBlastRadius) {
			const bytes = utf8ByteLength(JSON.stringify(diffDocuments(before, input.after)));
			const blocked = await this.reserveBlastRadius(input.principal, targetRef, bytes);
			if (blocked) return blocked;
		}
		const writeInput = toWriteInput({ slug: input.slug, ...input.after }, sectionsFieldOf(this.site));
		const entryId = input.record
			? (await this.content.update(input.collection, input.record.entryId, writeInput)).id
			: (await this.content.create(input.collection, { ...writeInput, slug: input.slug })).id;
		const saved = await this.reindexAfterWrite(input.collection, entryId);
		if (!saved) throw new Error(`Entry ${input.collection}/${entryId} vanished after save`);
		const snapshot = await this.recordSnapshot({
			targetRef,
			before,
			after: pageState(saved.document),
			principal: input.principal,
			toolName: input.toolName,
			opKind: input.opKind,
			bytesIn: input.bytesIn,
			bytesOut: input.responseBytes ?? 0,
			startedAt: input.startedAt,
			policyScore: input.policyScore,
			commitId: input.commitId,
			branchSlug: input.branchSlug,
		});
		return { ok: true, entryId, newRev: saved.rev, snapshotId: snapshot.id, saved };
	}

	async patch(args: CmsPatchArgs, principal: Principal, meta: { bytesIn?: number } = {}): Promise<Record<string, unknown> | Failure> {
		await this.bootstrap();
		if (args.branch) return patchBranch(this, args, principal, meta.bytesIn ?? utf8ByteLength(JSON.stringify(args)));
		const startedAt = Date.now();
		const record = await this.findPage(args.collection, args.slug);
		if (args.mode !== "blueprint" && !record) return fail("NOT_FOUND", `No ${args.collection} entry with slug "${args.slug}"`);
		if (record && args.mode === "blueprint" && !args.expectedRev) {
			return fail("CONFLICT", `Entry "${args.slug}" exists; pass expectedRev to rebuild it from a blueprint`, { currentRev: record.rev });
		}
		if (record && args.expectedRev !== undefined && args.expectedRev !== record.rev) {
			return fail("CONFLICT", "expectedRev is stale; re-read L1 and rebase your ops", { currentRev: record.rev });
		}

		const lease = await this.adapters.lock.acquire(`page:${args.collection}:${args.slug}`, 15_000);
		if (!lease) return fail("LOCKED", "Another write to this page is in progress; retry shortly");
		try {
			const before = record ? { ...record.document, sections: upcastSectionTree(record.document.sections, this.registry).sections } : null;
			let after: PageDocument;
			try {
				const command = patchCommand(args);
				if (command.mode === "blueprint") {
					const blueprint = await this.repo.getBlueprint(command.blueprintSlug);
					if (!blueprint) return fail("BLUEPRINT_NOT_FOUND", `Unknown blueprint "${command.blueprintSlug}"`);
					const expansion = expandBlueprint(blueprint, command.slotValues, this.registry, {
						source: sourceFor(principal),
						createdBy: principal.id,
						now: this.iso(),
					});
					if (expansion.errors.length > 0) return fail("VALIDATION_FAILED", "Blueprint slots are invalid", { errors: expansion.errors });
					after = { slug: args.slug, title: command.title, seo: { ...expansion.seo }, sections: expansion.sections };
				} else {
					after = this.applyActions(before as PageDocument, args);
				}
			} catch (error) {
				if (error instanceof PatchError) {
					return fail("PATCH_FAILED", error.message, { patchCode: error.code, opIndex: error.opIndex, pointer: error.pointer });
				}
				throw error;
			}

			after.slug = args.slug;
			const touched = this.stampTouched(before, after, principal);
			const evaluation = await this.evaluateCandidate(args.collection, before, after, touched);
			if (evaluation.envelopeErrors.length > 0) {
				return fail("VALIDATION_FAILED", "Patched document violates the Section envelope", { errors: evaluation.envelopeErrors });
			}
			const { afterGate, blocking } = evaluation;
			const diffOps = diffDocuments(before ?? { slug: args.slug, title: "", seo: {}, sections: [] }, after);
			const diff = { ops: diffOps.length, lines: summarizeOps(diffOps, before ?? undefined, args.dryRun ? 16 : 6) };
			// Commit replies stay terse (agents pay for every token); dry runs carry the full detail.
			const remaining = args.dryRun
				? { publishBlockers: afterGate.errors.map(compactViolation), warnings: afterGate.warnings.map((warning) => warning.code) }
				: { publishBlockers: afterGate.errors.map(blockerRef), ...(afterGate.warnings.length > 0 ? { warnings: afterGate.warnings.map((warning) => warning.code) } : {}) };
			if (args.dryRun) {
				// Shadow Dry-Run: full evaluation on an immutable clone, exact reverse ops, zero persistence.
				const shadow = await this.shadowReport(args.collection, before, after);
				return {
					ok: true,
					dryRun: true,
					valid: blocking.length === 0 && shadow.invertible,
					diff,
					reverseOpsPreview: shadow.reverseOps.slice(0, 32),
					reverseOpsTotal: shadow.reverseOps.length,
					policyScoreBefore: shadow.policyScoreBefore,
					policyScoreAfter: shadow.policyScoreAfter,
					scoreDelta: shadow.scoreDelta,
					violations: blocking.map(compactViolation),
					...remaining,
				};
			}
			if (blocking.length > 0) {
				return fail("VALIDATION_FAILED", `${blocking.length} assertion(s) failed; nothing was saved`, {
					errors: blocking.map(compactViolation),
				});
			}

			const committed = await this.commitPage({
				collection: args.collection,
				slug: args.slug,
				record,
				after: pageState(after),
				principal,
				toolName: "cms_patch",
				opKind: args.mode,
				bytesIn: meta.bytesIn ?? utf8ByteLength(JSON.stringify(args)),
				startedAt,
				policyScore: afterGate.score,
				responseBytes: utf8ByteLength(JSON.stringify({ diff, ...remaining })),
			});
			if (!committed.ok) return committed;
			await this.repo.addEpisode({
				scopeSlug: args.slug,
				sectionId: touched[0] ?? null,
				summary: truncate(args.reason, 500),
				outcome: `${args.mode}: ${diff.ops} op(s) saved as draft; score ${afterGate.score}`,
			});
			return { ok: true, newRev: committed.newRev, diff, policyScore: afterGate.score, touched, snapshotId: committed.snapshotId, ...remaining };
		} finally {
			await lease.release();
		}
	}

	/** Re-index `sektor_facts_refs` for every Sektor page (also run by weekly maintenance). */
	async rebuildFactRefs(): Promise<number> {
		const pages = await this.listPages();
		for (const record of pages) await this.refreshFactRefs(record.collection, record.entryId, record.slug, record.document.sections);
		return pages.length;
	}

	async refreshFactRefs(collection: string, entryId: string, slug: string, sections: readonly Section[]): Promise<void> {
		const refs = buildFactDependencyIndex([{ collection, entryId, slug, sections }]);
		await this.repo.replaceFactRefs(collection, entryId, refs);
	}

	// ------------------------------------------------------------------ verify --
	async verify(args: CmsVerifyArgs, principal: Principal): Promise<Record<string, unknown> | Failure> {
		await this.bootstrap();
		const startedAt = Date.now();
		const record = await this.findPage(args.collection, args.slug);
		if (!record) return fail("NOT_FOUND", `No ${args.collection} entry with slug "${args.slug}"`);
		const action = args.action ?? "audit";
		if (args.branch) return verifyBranch(this, args, record);
		if (action === "visual_audit") return this.visualAudit(args.collection, record);
		if (args.expectedRev !== undefined && args.expectedRev !== record.rev) {
			return fail("CONFLICT", "expectedRev is stale", { currentRev: record.rev });
		}
		const result = await this.gate(args.collection, record.document);
		if (action === "audit") {
			return {
				ok: true,
				action,
				_rev: record.rev,
				pass: result.pass,
				score: result.score,
				checks: result.checks,
				errors: result.errors.map(compactViolation),
				warnings: result.warnings.map(compactViolation),
			};
		}
		if (action === "preview_diff") {
			const live = await liveData(this.content, args.collection, record.item);
			const liveDoc = live ? toPageDocument(record.item, live, sectionsFieldOf(this.site)) : null;
			const ops = diffDocuments(liveDoc ? { ...liveDoc, status: undefined } : {}, { ...record.document, status: undefined });
			return {
				ok: true,
				action,
				_rev: record.rev,
				hasLive: liveDoc !== null,
				ops: ops.length,
				diff: ops.slice(0, 64),
				lines: summarizeOps(ops, liveDoc ?? undefined, 24),
			};
		}
		if (!result.pass) {
			return fail("POLICY_REJECTED", result.compactReason, { score: result.score, errors: result.errors.map(compactViolation) });
		}
		if (principal.role === null || principal.role < PUBLISH_MIN_ROLE) {
			return fail("FORBIDDEN", "Principal lacks content:publish_any; ask an editor to publish");
		}
		const targetRef = `${args.collection}/${record.slug}`;
		const blocked = await this.reserveBlastRadius(principal, targetRef, 0);
		if (blocked) return blocked;
		const published = await this.content.publish(args.collection, record.entryId, { _rev: record.rev });
		await this.repo.addEpisode({ scopeSlug: record.slug, summary: `Published ${record.slug}`, outcome: `published; score ${result.score}` });
		const saved = await this.reindexAfterWrite(args.collection, record.entryId);
		const state = pageState((saved ?? record).document);
		const snapshot = await this.recordSnapshot({
			targetRef,
			before: state,
			after: state,
			principal,
			toolName: "cms_verify:publish",
			opKind: "verify",
			bytesIn: utf8ByteLength(JSON.stringify(args)),
			bytesOut: 0,
			startedAt,
			policyScore: result.score,
		});
		return { ok: true, action, published: true, newRev: published._rev, score: result.score, snapshotId: snapshot.id };
	}

	/** `cms_verify(visual_audit)`: Browser Rendering when bound, else the exact CLI command. */
	async visualAudit(collection: string, record: PageRecord): Promise<Record<string, unknown> | Failure> {
		const path = pathFor(this.site, collection, record.slug);
		const command = `pnpm --filter @sektor/starter exec sektor verify --routes ${path} --json`;
		const oracle = this.adapters.visualOracle;
		const origin = this.site.site.url ?? (typeof this.env.SEKTOR_SITE_URL === "string" ? this.env.SEKTOR_SITE_URL : undefined);
		if (!oracle.enabled || !oracle.audit || !origin) {
			return { ok: true, action: "visual_audit", mode: "cli", route: path, command, note: oracle.enabled ? "Set site.url or SEKTOR_SITE_URL to audit at the edge." : "Bind BROWSER (Browser Rendering) for edge audits, or run the command locally." };
		}
		try {
			const report = await oracle.audit({ url: new URL(path, origin).toString(), route: path });
			return { ok: true, action: "visual_audit", mode: oracle.kind, report };
		} catch (error) {
			return { ok: true, action: "visual_audit", mode: "cli", route: path, command, note: `Edge audit failed: ${truncate(errorMessage(error), 160)}` };
		}
	}

	// ------------------------------------------------------------------ memory --
	async memory(rawArgs: CmsMemoryArgs, principal: Principal): Promise<Record<string, unknown> | Failure> {
		await this.bootstrap();
		const args = CmsMemoryInput.parse(rawArgs);
		switch (args.action) {
			case "branch_create":
			case "branch_list":
			case "branch_preview_url":
			case "branch_diff":
			case "branch_merge":
			case "branch_discard":
				return branchAction(this, args, principal);
			case "sentinel_list_packets":
			case "sentinel_resolve_packet":
			case "sentinel_open_pr":
				return sentinelAction(this, args, principal);
			case "bandit_create":
			case "bandit_status":
			case "bandit_promote":
				return banditAction(this, args, principal);
			case "flight_sessions":
			case "flight_rollback":
				return flightAction(this, args, principal);
			case "operator_run":
				return operatorAction(this, args, principal);
			case "forget": {
				const payload = ForgetPayload.safeParse(args.payload ?? {});
				if (!payload.success) return fail("BAD_REQUEST", payload.error.issues.map((issue) => issue.message).join("; "));
				const key = payload.data.kind === "decision" ? `${args.scopeSlug ?? "*"}::${payload.data.key}` : payload.data.key;
				const deleted = await this.repo.forget(payload.data.kind, key, principal.id);
				await this.cache.invalidate();
				return { ok: true, kind: payload.data.kind, key, deleted, tombstoned: true };
			}
			case "query": {
				if (!args.query) return fail("BAD_REQUEST", "query is required");
				const hits = await this.repo.searchMemory(args.query, { ...(args.scopeSlug ? { scopeSlug: args.scopeSlug } : {}), limit: 10 });
				const vector = this.adapters.vectorMemory;
				const semantic =
					vector.kind !== "fts5" && vector.enabled
						? (await vector.query(args.query, { topK: 5, ...(args.scopeSlug ? { filter: { scope: args.scopeSlug } } : {}) })).map((match) => ({ id: match.id, score: Math.round(match.score * 1000) / 1000, ...match.metadata }))
						: undefined;
				return { ok: true, mode: this.repo.searchMode, hits: hits.map((hit) => ({ kind: hit.kind, id: hit.id, scope: hit.scopeSlug, text: hit.text })), ...(semantic ? { semantic, vector: vector.kind } : {}) };
			}
			case "write_decision": {
				const payload = DecisionPayload.safeParse(args.payload ?? {});
				if (!payload.success) return fail("BAD_REQUEST", payload.error.issues.map((issue) => issue.message).join("; "));
				const row = await this.repo.upsertDecision({
					scopeSlug: args.scopeSlug ?? "*",
					ruleKey: payload.data.ruleKey,
					content: payload.data.content,
					sectionType: payload.data.sectionType ?? null,
					pinned: payload.data.pinned ?? false,
					source: sourceFor(principal),
				});
				await this.indexVector(row.id, `${row.ruleKey} ${row.content}`, { kind: "decision", scope: row.scopeSlug });
				await this.cache.invalidate();
				return { ok: true, id: row.id, ruleKey: row.ruleKey, scope: row.scopeSlug };
			}
			case "write_playbook": {
				const payload = PlaybookPayload.safeParse(args.payload ?? {});
				if (!payload.success) return fail("BAD_REQUEST", payload.error.issues.map((issue) => issue.message).join("; "));
				const row = await this.repo.upsertPlaybook(payload.data);
				await this.indexVector(row.id, `${row.title} ${row.steps.join(" ")}`, { kind: "playbook", scope: "*" });
				return { ok: true, id: row.id, slug: row.slug, steps: row.steps.length };
			}
			case "list_facts": {
				const facts = await this.facts();
				const refs = await this.repo.listFactRefs();
				return {
					ok: true,
					facts: this.site.facts.keys.map((key) => ({
						key,
						value: facts[key] ?? null,
						refs: refs.filter((ref) => ref.factKey === key).length,
					})),
				};
			}
			case "update_fact": {
				const payload = UpdateFactPayload.safeParse(args.payload ?? {});
				if (!payload.success) return fail("BAD_REQUEST", payload.error.issues.map((issue) => issue.message).join("; "));
				const validated = this.site.facts.validateFact(payload.data.key, payload.data.value);
				if (!validated.ok) return fail("FACT_INVALID", validated.message);
				return this.updateFact(payload.data.key, validated.value, payload.data.applyCascade ?? false, principal);
			}
		}
	}

	/** Semantic memory upsert (paid Vectorize seam). FTS5 indexes via triggers, so the free seam is a no-op. */
	private async indexVector(id: string, text: string, metadata: Record<string, string>): Promise<void> {
		try {
			await this.adapters.vectorMemory.upsert([{ id, text, metadata }]);
		} catch (error) {
			this.log.warn("[sektor] vector upsert failed; FTS5 remains authoritative", { error: errorMessage(error) });
		}
	}

	async updateFact(key: string, value: FactValue, applyCascade: boolean, principal: Principal): Promise<Record<string, unknown>> {
		const { previous } = await this.repo.setFact(key, value, principal.id);
		const refs = await this.repo.listFactRefs(key);
		const entries = [...new Set(refs.map((ref) => `${ref.collection}\u0000${ref.entryId}`))];
		const dependentPages: Array<{ collection: string; entryId: string; slug: string; sections: Section[]; rev: string }> = [];
		for (const entry of entries) {
			const [collection, entryId] = entry.split("\u0000") as [string, string];
			const record = await this.recordFor(collection, entryId);
			if (!record) continue;
			dependentPages.push({
				collection,
				entryId,
				slug: record.slug,
				sections: upcastSectionTree(record.document.sections, this.registry).sections,
				rev: record.rev,
			});
		}
		const cascade = computeFactCascadePatches(key, previous, value, dependentPages);
		const applied: Array<{ slug: string; ok: boolean; newRev?: unknown; code?: unknown }> = [];
		if (applyCascade) {
			for (const bundle of cascade.bundles) {
				const page = dependentPages.find((candidate) => candidate.entryId === bundle.entryId);
				if (!page) continue;
				const result = await this.patch(
					{
						mode: "patch",
						collection: bundle.collection,
						slug: bundle.slug,
						expectedRev: page.rev,
						ops: bundle.ops,
						reason: `Fact cascade: ${key} ${String(previous)} -> ${String(value)}`,
					},
					{ ...principal, origin: principal.origin === "admin" ? "admin" : "cron" },
				);
				applied.push(result.ok === true ? { slug: bundle.slug, ok: true, newRev: result.newRev } : { slug: bundle.slug, ok: false, code: result.code });
			}
		}
		await this.cache.invalidate();
		return {
			ok: true,
			updatedKey: key,
			previous: previous ?? null,
			value,
			affectedPages: cascade.affectedPages,
			// Applied cascades only report outcomes; unapplied ones return the guarded patches to apply.
			...(applyCascade
				? { applied }
				: {
						cascadePatches: cascade.bundles.map((bundle) => ({
							...bundle,
							expectedRev: dependentPages.find((page) => page.entryId === bundle.entryId)?.rev ?? null,
						})),
					}),
			staleReferences: cascade.staleReferences,
		};
	}

	// ------------------------------------------------------------ hook helpers --
	/** Policy decision for EmDash `content:beforePublish` / `content:beforeSchedule`. */
	async policyDecision(collection: string, content: Record<string, unknown>): Promise<{ cancel: true; reason: string } | undefined> {
		if (!collectionsOf(this.site).includes(collection)) return undefined;
		const field = sectionsFieldOf(this.site);
		const data = (content.data !== null && typeof content.data === "object" ? content.data : content) as Record<string, unknown>;
		if (!Object.hasOwn(data, field)) return undefined;
		await this.bootstrap();
		const id = typeof content.id === "string" ? content.id : undefined;
		const stored = id ? await this.content.get(collection, id) : null;
		const item = stored ?? {
			id: id ?? "unsaved",
			type: collection,
			slug: typeof content.slug === "string" ? content.slug : null,
			status: "draft",
			locale: null,
			data,
			createdAt: this.iso(),
			updatedAt: this.iso(),
			publishedAt: null,
		};
		const slug = typeof content.slug === "string" && content.slug.length > 0 ? content.slug : item.slug ?? item.id;
		const document = toPageDocument({ ...item, slug }, data, field);
		const result = await this.gate(collection, document);
		if (result.pass) return undefined;
		const reason = result.compactReason.trim();
		return { cancel: true, reason: reason.length > 0 ? reason.slice(0, 500) : "Sektor policy gate rejected this entry." };
	}

	async onContentSaved(collection: string, content: Record<string, unknown>): Promise<void> {
		if (!collectionsOf(this.site).includes(collection)) return;
		const id = typeof content.id === "string" ? content.id : undefined;
		if (!id) return;
		const record = await this.recordFor(collection, id);
		if (record) {
			await this.refreshFactRefs(collection, id, record.slug, record.document.sections);
			await this.indexRecord(record);
		}
		await this.cache.invalidate();
	}

	async indexMedia(item: MediaItemLike): Promise<void> {
		await this.bootstrap();
		await this.repo.upsertMedia(mediaIndexRow(item, this.iso()));
		await this.cache.invalidate();
	}

	/** Helper fallback: rebuild the media index from the EmDash media library. */
	async syncMediaIndex(): Promise<number> {
		if (!this.media) return 0;
		let cursor: string | undefined;
		let count = 0;
		for (let page = 0; page < 100; page++) {
			const result = await this.media.list({ limit: 100, mimeType: "image/", ...(cursor ? { cursor } : {}) });
			for (const item of result.items) {
				await this.repo.upsertMedia(mediaIndexRow(item, this.iso()));
				count++;
			}
			if (!result.hasMore || !result.cursor) break;
			cursor = result.cursor;
		}
		return count;
	}

	// ------------------------------------------------------------- maintenance --
	async compactEpisodes(options: { keepRecent?: number } = {}): Promise<{ compacted: number; pruned: number }> {
		await this.bootstrap();
		const keepRecent = options.keepRecent ?? 5;
		const pages = await this.listPages();
		const sectionIdsBySlug = new Map<string, Set<string>>();
		for (const record of pages) {
			const ids = new Set<string>();
			walkSections(record.document.sections, (section) => ids.add(section.id));
			sectionIdsBySlug.set(record.slug, ids);
		}
		const episodes = await this.repo.listEpisodes(undefined, { includeCompacted: true });
		const prune = episodes.filter((episode) => {
			if (episode.scopeSlug === "*") return false;
			const ids = sectionIdsBySlug.get(episode.scopeSlug);
			if (!ids) return true;
			return episode.sectionId !== null && !ids.has(episode.sectionId);
		});
		const pruned = await this.repo.deleteEpisodes(prune.map((episode) => episode.id));
		const pruneIds = new Set(prune.map((episode) => episode.id));
		const bySlug = new Map<string, typeof episodes>();
		for (const episode of episodes) {
			if (pruneIds.has(episode.id) || episode.compacted) continue;
			const list = bySlug.get(episode.scopeSlug) ?? [];
			list.push(episode);
			bySlug.set(episode.scopeSlug, list);
		}
		let compacted = 0;
		for (const [slug, list] of [...bySlug.entries()].sort(([a], [b]) => a.localeCompare(b))) {
			if (list.length <= keepRecent) continue;
			const old = list.slice(0, list.length - keepRecent);
			const first = old[0];
			const last = old[old.length - 1];
			if (!first || !last) continue;
			const reasons = [...new Set(old.map((episode) => episode.summary))];
			await this.repo.addEpisode({
				scopeSlug: slug,
				summary: truncate(`Rationale (${old.length} edits ${first.createdAt.slice(0, 10)}..${last.createdAt.slice(0, 10)}): ${reasons.join("; ")}`, 500),
				outcome: "compacted",
				createdAt: last.createdAt,
				compacted: true,
			});
			compacted += await this.repo.deleteEpisodes(old.map((episode) => episode.id));
		}
		return { compacted, pruned };
	}

	/** Persist upcasted payloads for every page holding legacy section versions. */
	async sweepLegacySections(): Promise<{ pages: number; sections: number; failures: Array<{ slug: string; error: string }> }> {
		await this.bootstrap();
		let pagesTouched = 0;
		let sections = 0;
		const failures: Array<{ slug: string; error: string }> = [];
		for (const record of await this.listPages()) {
			if (this.legacyCount(record.document.sections).length === 0) continue;
			const lease = await this.adapters.lock.acquire(`page:${record.collection}:${record.slug}`, 15_000);
			if (!lease) {
				failures.push({ slug: record.slug, error: "locked" });
				continue;
			}
			try {
				const upcast = upcastSectionTree(record.document.sections, this.registry);
				const at = this.iso();
				walkSections(upcast.sections, (section) => {
					if (upcast.upgradedIds.includes(section.id)) section.meta = { ...section.meta, source: "plugin", updatedAt: at };
				});
				await this.content.update(record.collection, record.entryId, toWriteInput({ ...record.document, sections: upcast.sections }, sectionsFieldOf(this.site)));
				await this.reindexAfterWrite(record.collection, record.entryId);
				pagesTouched++;
				sections += upcast.upgradedIds.length;
				await this.repo.addEpisode({
					scopeSlug: record.slug,
					summary: `Lazy upcaster sweep persisted ${upcast.upgradedIds.length} section(s)`,
					outcome: "swept",
				});
			} catch (error) {
				failures.push({ slug: record.slug, error: errorMessage(error) });
				this.log.error("[sektor] legacy sweep failed", { slug: record.slug, error: errorMessage(error) });
			} finally {
				await lease.release();
			}
		}
		if (pagesTouched > 0) await this.cache.invalidate();
		return { pages: pagesTouched, sections, failures };
	}

	// ------------------------------------------------------------------ health --
	async health(): Promise<Record<string, unknown>> {
		await this.bootstrap();
		const pages = await this.listPages();
		const paths = await this.publishedPaths();
		const facts = await this.facts();
		const alerts: SelfHealAlert[] = [];
		for (const drift of this.site.registry.drift) {
			alerts.push({
				id: `drift:${drift.sectionType}:${drift.code}`,
				kind: "registry",
				severity: drift.severity,
				title: `${drift.code}: ${drift.message}`,
				packet: {
					filePath: drift.filePath,
					sectionType: drift.sectionType,
					expectedSchemaDiff: drift.message,
					failingSlug: null,
					reproPayload: { code: drift.code, files: this.site.registry.files[drift.sectionType] ?? null },
					exactCommandToVerify: "pnpm --filter @sektor/starter exec sektor validate --json",
				},
			});
		}
		const legacy: Array<{ slug: string; sectionIds: string[] }> = [];
		const policy: Array<{ slug: string; score: number; errors: number }> = [];
		for (const record of pages) {
			const legacyIds = this.legacyCount(record.document.sections);
			if (legacyIds.length > 0) legacy.push({ slug: record.slug, sectionIds: legacyIds });
			const result = await this.gate(record.collection, record.document, { paths, facts });
			policy.push({ slug: record.slug, score: result.score, errors: result.errors.length });
			for (const error of result.errors.filter((candidate) => candidate.check === "schema")) {
				const section = error.sectionId ? findSection(record.document.sections, error.sectionId)?.section : undefined;
				alerts.push({
					id: `policy:${record.slug}:${error.sectionId ?? ""}:${error.code}`,
					kind: "policy",
					severity: "error",
					title: `${error.code} on ${record.slug}: ${error.message}`,
					packet: {
						filePath: section ? `src/sections/${section.type}/schema.ts` : "src/sections",
						sectionType: section?.type ?? "unknown",
						expectedSchemaDiff: error.message,
						failingSlug: record.slug,
						reproPayload: section ?? null,
						exactCommandToVerify: "pnpm --filter @sektor/starter exec sektor validate --json",
					},
				});
			}
		}
		const refs = await this.repo.listFactRefs();
		return {
			ok: true,
			registry: {
				sections: [...this.registry.values()].map((definition) => ({
					type: definition.type,
					version: definition.version,
					summary: definition.summary,
					files: this.site.registry.files[definition.type] ?? null,
				})),
				drift: this.site.registry.drift,
			},
			legacy: { total: legacy.reduce((sum, entry) => sum + entry.sectionIds.length, 0), pages: legacy },
			policy,
			facts: this.site.facts.keys.map((key) => ({
				key,
				value: facts[key] ?? null,
				refs: refs.filter((ref) => ref.factKey === key).map((ref) => ({ slug: ref.slug, sectionId: ref.sectionId, propPath: ref.propPath })),
			})),
			audit: await this.repo.listAudit(50),
			alerts,
			searchMode: this.repo.searchMode ?? null,
			cache: this.cache.storeKind,
		};
	}

	/** Policy score for an unsaved composer draft (admin live indicator). */
	async scoreDraft(collection: string, document: PageDocument): Promise<PolicyResult> {
		await this.bootstrap();
		return this.gate(collection, document);
	}

	/** Facts-resolved published sections for Markdown/JSON negotiation. */
	async resolvedDocument(document: PageDocument): Promise<{ sections: Section[]; missing: string[] }> {
		const upcast = upcastSectionTree(document.sections, this.registry).sections;
		return resolvePageFacts(upcast, await this.facts());
	}

	estimateTokens(payload: unknown): number {
		return estimateTokens(payload);
	}
}
