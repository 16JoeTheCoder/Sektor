/**
 * Pass 4 Frontend–Backend Drift Detection & Repair Service.
 * Kept cleanly separated from `db/repository.ts` and `engine/service.ts`.
 * All sample arrays are strictly bounded (`sampleLimit <= 50`).
 */
import {
	buildFactDependencyIndex,
	detectMediaIdRefs,
	detectStaticPublicImageRefs,
	type Section,
} from "@sektor/core";

import { draftData, listAllEntries, liveData, PageSectionsError, toPageDocument } from "../content/pages.js";
import type { SqlDriver } from "../db/driver.js";
import { SektorRepository } from "../db/repository.js";
import type { SektorService } from "../engine/service.js";
import { collectionsOf, sectionsFieldOf } from "../site-config.js";

export const MAX_DRIFT_SAMPLE_LIMIT = 50;

export interface DriftPageInput {
	collection: string;
	entryId: string;
	slug: string;
	/** Effective index status (`published` when live revision exists, else entry status). */
	status: string;
	/** Public/live title for `sektor_slug_index` (never leaks pending draft titles). */
	title?: string;
	/** Public/live description for `sektor_slug_index` (never leaks pending draft descriptions). */
	description?: string | null;
	sections: readonly Section[];
}

export interface DriftStaticImageSample {
	collection: string;
	entryId: string;
	slug: string;
	sectionId: string;
	propPath: string;
	path: string;
}

export interface DriftBrokenMediaSample {
	collection: string;
	entryId: string;
	slug: string;
	sectionId: string;
	propPath: string;
	mediaId: string | null;
	url: string | null;
}

export interface DriftSlugSample {
	collection: string;
	slug: string;
	entryId: string;
	expectedStatus: string | null;
	indexedStatus: string | null;
	reason: "missing" | "status_mismatch" | "entry_mismatch" | "orphaned";
}

export interface DriftFactRefSample {
	factKey: string;
	collection: string;
	entryId: string;
	slug: string;
	sectionId: string;
	propPath: string;
	reason: "missing" | "orphaned";
}

export interface DriftAuditReport {
	ok: true;
	healthy: boolean;
	scannedPages: number;
	sampleLimit: number;
	counts: {
		staticPublicImageRefs: number;
		brokenMediaIds: number;
		unindexedSlugs: number;
		staleFactRefs: number;
	};
	samples: {
		staticPublicImageRefs: DriftStaticImageSample[];
		brokenMediaIds: DriftBrokenMediaSample[];
		unindexedSlugs: DriftSlugSample[];
		staleFactRefs: DriftFactRefSample[];
	};
	truncated: {
		staticPublicImageRefs: boolean;
		brokenMediaIds: boolean;
		unindexedSlugs: boolean;
		staleFactRefs: boolean;
	};
}

export interface DriftRepairReport {
	ok: true;
	repairedSlugs: number;
	repairedFactRefs: number;
	prunedOrphanSlugs: number;
	prunedOrphanFactRefs: number;
	remainingStaticImages: number;
	remainingBrokenMedia: number;
	audit: DriftAuditReport;
}

export interface DriftAuditOptions {
	sampleLimit?: number | undefined;
}

export interface DriftRepairOptions extends DriftAuditOptions {
	invalidateBrief?: (() => Promise<void>) | undefined;
	now?: (() => Date) | undefined;
}

function asRepository(db: SqlDriver | SektorRepository, now?: () => Date): SektorRepository {
	if (db instanceof SektorRepository) return db;
	return new SektorRepository(db, now);
}

function clampSampleLimit(limit: number | undefined): number {
	if (limit === undefined || !Number.isFinite(limit)) return MAX_DRIFT_SAMPLE_LIMIT;
	return Math.max(1, Math.min(Math.trunc(limit), MAX_DRIFT_SAMPLE_LIMIT));
}

function factRefSignature(ref: { factKey: string; collection: string; entryId: string; slug: string; sectionId: string; propPath: string }): string {
	return `${ref.factKey}\u0000${ref.collection}\u0000${ref.entryId}\u0000${ref.slug}\u0000${ref.sectionId}\u0000${ref.propPath}`;
}

function stripUrlQuery(url: string): string {
	return url.split(/[?#]/, 1)[0] ?? url;
}

/**
 * Collect all pages across configured collections:
 * - Sections come from `draftData` (so drift auditing catches draft-staged media/facts).
 * - Slug index metadata (`title`, `description`, `status`) comes from `liveData` when a live
 *   revision exists (mirroring `SektorService.indexRecord`), so unpublished draft edits NEVER
 *   leak into `sektor_slug_index` / `/llms.txt`.
 */
export async function collectDriftPages(service: SektorService): Promise<DriftPageInput[]> {
	await service.bootstrap();
	const sectionsField = sectionsFieldOf(service.siteConfig);
	const pages: DriftPageInput[] = [];
	for (const collection of collectionsOf(service.siteConfig)) {
		const entries = await listAllEntries(service.contentHost, collection);
		for (const item of entries) {
			const draft = await draftData(service.contentHost, collection, item);
			const live = await liveData(service.contentHost, collection, item);
			const hasLive = live !== null;
			const slug = item.slug ?? item.id;

			let sections: Section[] = [];
			let draftTitle = typeof draft.title === "string" ? draft.title : "";
			let draftDesc: string | null = typeof draft.excerpt === "string" ? draft.excerpt : null;
			try {
				const draftDoc = toPageDocument(item, draft, sectionsField);
				sections = draftDoc.sections;
				draftTitle = draftDoc.title;
				draftDesc = draftDoc.seo.description ?? null;
			} catch (error) {
				if (error instanceof PageSectionsError) {
					service.logger.warn(`[sektor] drift audit skipped malformed sections on ${collection}/${item.id}: ${error.message}`);
				} else {
					throw error;
				}
			}

			let indexTitle = draftTitle;
			let indexDesc = draftDesc;
			if (live) {
				try {
					const liveDoc = toPageDocument(item, live, sectionsField);
					indexTitle = liveDoc.title;
					indexDesc = liveDoc.seo.description ?? null;
				} catch {
					indexTitle = typeof live.title === "string" ? live.title : draftTitle;
					indexDesc = typeof live.excerpt === "string" ? live.excerpt : draftDesc;
				}
			}

			pages.push({
				collection,
				entryId: item.id,
				slug,
				status: hasLive ? "published" : item.status,
				title: indexTitle,
				description: indexDesc,
				sections,
			});
		}
	}
	return pages;
}

interface MediaLookupRow extends Record<string, unknown> {
	media_id: string;
	url: string;
}

interface SlugLookupRow extends Record<string, unknown> {
	collection: string;
	slug: string;
	entry_id: string;
	status: string;
}

interface FactRefLookupRow extends Record<string, unknown> {
	fact_key: string;
	collection: string;
	entry_id: string;
	slug: string;
	section_id: string;
	prop_path: string;
}

/**
 * Inspects live/draft pages against `sektor_media_index`, `sektor_slug_index`, and
 * `sektor_facts_refs`. Returns exact counts + bounded sample arrays (<= 50 items each).
 */
export async function auditFrontendBackendDrift(
	db: SqlDriver | SektorRepository,
	pages: readonly DriftPageInput[],
	options: DriftAuditOptions = {},
): Promise<DriftAuditReport> {
	const repo = asRepository(db);
	await repo.init();
	const sampleLimit = clampSampleLimit(options.sampleLimit);

	const mediaRows = await repo.driver.all<MediaLookupRow>(`SELECT media_id, url FROM sektor_media_index`);
	const knownMediaIds = new Set(mediaRows.map((row) => String(row.media_id)));
	const knownMediaUrls = new Set(mediaRows.map((row) => stripUrlQuery(String(row.url))));

	const slugRows = await repo.driver.all<SlugLookupRow>(`SELECT collection, slug, entry_id, status FROM sektor_slug_index`);
	const slugMap = new Map<string, SlugLookupRow>();
	for (const row of slugRows) {
		slugMap.set(`${row.collection}:${row.slug}`, row);
	}

	const factRows = await repo.driver.all<FactRefLookupRow>(
		`SELECT fact_key, collection, entry_id, slug, section_id, prop_path FROM sektor_facts_refs`,
	);
	const actualFactSet = new Set<string>();
	for (const row of factRows) {
		actualFactSet.add(
			factRefSignature({
				factKey: String(row.fact_key),
				collection: String(row.collection),
				entryId: String(row.entry_id),
				slug: String(row.slug),
				sectionId: String(row.section_id),
				propPath: String(row.prop_path),
			}),
		);
	}

	const staticSamples: DriftStaticImageSample[] = [];
	let staticCount = 0;

	const brokenSamples: DriftBrokenMediaSample[] = [];
	let brokenCount = 0;

	const slugSamples: DriftSlugSample[] = [];
	let slugCount = 0;

	const factSamples: DriftFactRefSample[] = [];
	let factCount = 0;

	const seenSlugKeys = new Set<string>();
	const expectedFactSet = new Set<string>();

	for (const page of pages) {
		// 1. Static /images/* or /assets/* image references
		for (const ref of detectStaticPublicImageRefs(page.sections)) {
			if (knownMediaUrls.has(stripUrlQuery(ref.path))) continue;
			staticCount++;
			if (staticSamples.length < sampleLimit) {
				staticSamples.push({
					collection: page.collection,
					entryId: page.entryId,
					slug: page.slug,
					sectionId: ref.sectionId,
					propPath: ref.propPath,
					path: ref.path,
				});
			}
		}

		// 2. Broken mediaId / EmDash media file references
		for (const ref of detectMediaIdRefs(page.sections)) {
			const missingById = ref.mediaId !== undefined && !knownMediaIds.has(ref.mediaId);
			const missingByUrl = ref.url !== undefined && !knownMediaUrls.has(stripUrlQuery(ref.url));
			if (missingById || missingByUrl) {
				brokenCount++;
				if (brokenSamples.length < sampleLimit) {
					brokenSamples.push({
						collection: page.collection,
						entryId: page.entryId,
						slug: page.slug,
						sectionId: ref.sectionId,
						propPath: ref.propPath,
						mediaId: ref.mediaId ?? null,
						url: ref.url ?? null,
					});
				}
			}
		}

		// 3. Slug index parity
		const slugKey = `${page.collection}:${page.slug}`;
		seenSlugKeys.add(slugKey);
		const indexed = slugMap.get(slugKey);
		if (!indexed) {
			slugCount++;
			if (slugSamples.length < sampleLimit) {
				slugSamples.push({
					collection: page.collection,
					slug: page.slug,
					entryId: page.entryId,
					expectedStatus: page.status,
					indexedStatus: null,
					reason: "missing",
				});
			}
		} else if (indexed.entry_id !== page.entryId) {
			slugCount++;
			if (slugSamples.length < sampleLimit) {
				slugSamples.push({
					collection: page.collection,
					slug: page.slug,
					entryId: page.entryId,
					expectedStatus: page.status,
					indexedStatus: String(indexed.status),
					reason: "entry_mismatch",
				});
			}
		} else if (indexed.status !== page.status) {
			slugCount++;
			if (slugSamples.length < sampleLimit) {
				slugSamples.push({
					collection: page.collection,
					slug: page.slug,
					entryId: page.entryId,
					expectedStatus: page.status,
					indexedStatus: String(indexed.status),
					reason: "status_mismatch",
				});
			}
		}

		// 4. Fact binding index parity
		const expectedRefs = buildFactDependencyIndex([
			{ collection: page.collection, entryId: page.entryId, slug: page.slug, sections: page.sections },
		]);
		for (const ref of expectedRefs) {
			const sig = factRefSignature(ref);
			expectedFactSet.add(sig);
			if (!actualFactSet.has(sig)) {
				factCount++;
				if (factSamples.length < sampleLimit) {
					factSamples.push({
						factKey: ref.factKey,
						collection: ref.collection,
						entryId: ref.entryId,
						slug: ref.slug,
						sectionId: ref.sectionId,
						propPath: ref.propPath,
						reason: "missing",
					});
				}
			}
		}
	}

	// Detect orphaned slug index rows
	for (const row of slugRows) {
		const slugKey = `${row.collection}:${row.slug}`;
		if (!seenSlugKeys.has(slugKey)) {
			slugCount++;
			if (slugSamples.length < sampleLimit) {
				slugSamples.push({
					collection: String(row.collection),
					slug: String(row.slug),
					entryId: String(row.entry_id),
					expectedStatus: null,
					indexedStatus: String(row.status),
					reason: "orphaned",
				});
			}
		}
	}

	// Detect orphaned fact ref rows
	for (const row of factRows) {
		const sig = factRefSignature({
			factKey: String(row.fact_key),
			collection: String(row.collection),
			entryId: String(row.entry_id),
			slug: String(row.slug),
			sectionId: String(row.section_id),
			propPath: String(row.prop_path),
		});
		if (!expectedFactSet.has(sig)) {
			factCount++;
			if (factSamples.length < sampleLimit) {
				factSamples.push({
					factKey: String(row.fact_key),
					collection: String(row.collection),
					entryId: String(row.entry_id),
					slug: String(row.slug),
					sectionId: String(row.section_id),
					propPath: String(row.prop_path),
					reason: "orphaned",
				});
			}
		}
	}

	const healthy = staticCount === 0 && brokenCount === 0 && slugCount === 0 && factCount === 0;
	return {
		ok: true,
		healthy,
		scannedPages: pages.length,
		sampleLimit,
		counts: {
			staticPublicImageRefs: staticCount,
			brokenMediaIds: brokenCount,
			unindexedSlugs: slugCount,
			staleFactRefs: factCount,
		},
		samples: {
			staticPublicImageRefs: staticSamples,
			brokenMediaIds: brokenSamples,
			unindexedSlugs: slugSamples,
			staleFactRefs: factSamples,
		},
		truncated: {
			staticPublicImageRefs: staticCount > staticSamples.length,
			brokenMediaIds: brokenCount > brokenSamples.length,
			unindexedSlugs: slugCount > slugSamples.length,
			staleFactRefs: factCount > factSamples.length,
		},
	};
}

/**
 * Rebuilds drifted `sektor_slug_index` and `sektor_facts_refs` entries, prunes orphaned index rows,
 * invalidates KV `L0` brief, and returns exact repair counts and post-repair audit report.
 */
export async function repairFrontendBackendDrift(
	db: SqlDriver | SektorRepository,
	pages: readonly DriftPageInput[],
	options: DriftRepairOptions = {},
): Promise<DriftRepairReport> {
	const repo = asRepository(db, options.now);
	await repo.init();

	const nowIso = (options.now ? options.now() : new Date()).toISOString();

	const existingSlugs = await repo.driver.all<SlugLookupRow>(`SELECT collection, slug, entry_id, status FROM sektor_slug_index`);
	const slugMap = new Map<string, SlugLookupRow>(existingSlugs.map((row) => [`${row.collection}:${row.slug}`, row]));

	const existingFactRows = await repo.driver.all<FactRefLookupRow>(
		`SELECT fact_key, collection, entry_id, slug, section_id, prop_path FROM sektor_facts_refs`,
	);
	const existingFactSigsByEntry = new Map<string, Set<string>>();
	for (const row of existingFactRows) {
		const entryKey = `${row.collection}:${row.entry_id}`;
		let set = existingFactSigsByEntry.get(entryKey);
		if (!set) {
			set = new Set();
			existingFactSigsByEntry.set(entryKey, set);
		}
		set.add(
			factRefSignature({
				factKey: String(row.fact_key),
				collection: String(row.collection),
				entryId: String(row.entry_id),
				slug: String(row.slug),
				sectionId: String(row.section_id),
				propPath: String(row.prop_path),
			}),
		);
	}

	const liveSlugKeys = new Set<string>();
	const liveEntryKeys = new Set<string>();
	let repairedSlugs = 0;
	let repairedFactRefs = 0;

	for (const page of pages) {
		const slugKey = `${page.collection}:${page.slug}`;
		const entryKey = `${page.collection}:${page.entryId}`;
		liveSlugKeys.add(slugKey);
		liveEntryKeys.add(entryKey);

		const currentSlug = slugMap.get(slugKey);
		const slugDrifted = !currentSlug || currentSlug.entry_id !== page.entryId || currentSlug.status !== page.status;
		await repo.upsertSlugIndex({
			collection: page.collection,
			slug: page.slug,
			entryId: page.entryId,
			status: page.status,
			title: page.title ?? "",
			description: page.description ?? null,
			updatedAt: nowIso,
		});
		if (slugDrifted) repairedSlugs++;

		const refs = buildFactDependencyIndex([
			{ collection: page.collection, entryId: page.entryId, slug: page.slug, sections: page.sections },
		]);
		const prevSigs = existingFactSigsByEntry.get(entryKey) ?? new Set<string>();
		const nextSigs = new Set(refs.map((ref) => factRefSignature(ref)));
		let entryFactDiff = 0;
		for (const sig of nextSigs) {
			if (!prevSigs.has(sig)) entryFactDiff++;
		}
		for (const sig of prevSigs) {
			if (!nextSigs.has(sig)) entryFactDiff++;
		}
		if (entryFactDiff > 0) {
			await repo.replaceFactRefs(page.collection, page.entryId, refs);
			repairedFactRefs += entryFactDiff;
		}
	}

	// Prune orphaned slug rows
	let prunedOrphanSlugs = 0;
	for (const row of existingSlugs) {
		if (!liveSlugKeys.has(`${row.collection}:${row.slug}`)) {
			await repo.deleteSlugIndex(String(row.collection), String(row.slug));
			prunedOrphanSlugs++;
		}
	}

	// Prune orphaned fact ref rows (counting actual pruned fact-ref rows, not just entry count)
	let prunedOrphanFactRefs = 0;
	for (const [entryKey, sigs] of existingFactSigsByEntry.entries()) {
		if (!liveEntryKeys.has(entryKey)) {
			const sep = entryKey.indexOf(":");
			const collection = entryKey.slice(0, sep);
			const entryId = entryKey.slice(sep + 1);
			await repo.deleteFactRefsForEntry(collection, entryId);
			prunedOrphanFactRefs += sigs.size;
		}
	}

	await repo.setMeta("slug_index_built", nowIso);
	await repo.setMeta("fact_refs_indexed", nowIso);
	await options.invalidateBrief?.();

	const audit = await auditFrontendBackendDrift(repo, pages, { sampleLimit: options.sampleLimit });
	return {
		ok: true,
		repairedSlugs,
		repairedFactRefs,
		prunedOrphanSlugs,
		prunedOrphanFactRefs,
		remainingStaticImages: audit.counts.staticPublicImageRefs,
		remainingBrokenMedia: audit.counts.brokenMediaIds,
		audit,
	};
}
