/**
 * Pass 4 private remote sync & media-index helpers for `sektor sync` and `sektor media ingest`.
 * Exposed ONLY via private EmDash-authenticated plugin routes (`plugins:manage`), never as MCP tools.
 * Strictly conforms to EmDash 1.8.0's `pluginContentCreate` / `pluginContentUpdate` contract:
 *  - Validates & applies theme BEFORE mutating pages/facts so invalid themes never leave partial writes.
 *  - NEVER passes `status` to `create()` or `update()` (`refusePluginStatusWrite`).
 *  - NEVER passes `slug` to `create()` (sets `slug` via follow-up `update()` when needed).
 *  - Transitions to `published` explicitly via `getVersioned()` + `publish()`, returning blocked slugs in `publishBlockedSlugs`.
 */
import {
	SectionSchema,
	buildFactDependencyIndex,
	errorMessage,
	type FactValue,
	type Section,
	type SyncPageRecord,
	type SyncThemeRecord,
} from "@sektor/core";
import { z } from "zod";

import { draftData, listAllEntries, liveData, toPageDocument } from "../content/pages.js";
import { mediaIndexRow, type MediaItemLike } from "../engine/media.js";
import type { Principal, SektorService } from "../engine/service.js";
import { collectionsOf, sectionsFieldOf } from "../site-config.js";
import { getActiveThemeState, updateActiveThemeState } from "../theme/service.js";

const FactValueSchema = z.union([z.string(), z.number(), z.boolean()]);

export interface RemoteSyncSnapshot {
	pages: SyncPageRecord[];
	facts: Record<string, FactValue>;
	theme: SyncThemeRecord | null;
}

export const SyncApplyPayloadSchema = z
	.object({
		pages: z
			.array(
				z.object({
					id: z.string().min(1).optional(),
					slug: z.string().min(1),
					status: z.string().min(1).default("draft"),
					title: z.string(),
					excerpt: z.string().optional(),
					ogImage: z.string().optional(),
					sections: z.array(SectionSchema),
				}),
			)
			.default([]),
		facts: z.record(z.string(), FactValueSchema).default({}),
		theme: z
			.object({
				presetId: z.string().min(1).max(64),
				tokens: z.record(z.string(), z.string()),
			})
			.nullable()
			.optional(),
	})
	.strict();

export type SyncApplyPayload = z.infer<typeof SyncApplyPayloadSchema>;

export const SyncMediaIndexPayloadSchema = z
	.object({
		id: z.string().min(1),
		filename: z.string().min(1),
		mimeType: z.string().min(1),
		url: z.string().min(1),
		width: z.number().int().positive().nullable().optional(),
		height: z.number().int().positive().nullable().optional(),
		alt: z.string().nullable().optional(),
		caption: z.string().nullable().optional(),
		r2Key: z.string().nullable().optional(),
	})
	.strict();

export type SyncMediaIndexPayload = z.infer<typeof SyncMediaIndexPayloadSchema>;

export type RemoteSyncApplyResult =
	| {
			ok: true;
			pagesCreated: number;
			pagesUpdated: number;
			pagesPublished: number;
			factsUpdated: number;
			themeUpdated: boolean;
			publishBlockedSlugs: string[];
			warnings: string[];
	  }
	| {
			ok: false;
			code: string;
			message: string;
	  };

export async function exportRemoteSyncSnapshot(service: SektorService): Promise<RemoteSyncSnapshot> {
	await service.bootstrap();
	const collection = collectionsOf(service.siteConfig)[0] ?? "pages";
	const sectionsField = sectionsFieldOf(service.siteConfig);
	const entries = await listAllEntries(service.contentHost, collection);
	const pages: SyncPageRecord[] = [];
	for (const item of entries) {
		const data = await draftData(service.contentHost, collection, item);
		const doc = toPageDocument(item, data, sectionsField);
		pages.push({
			id: item.id,
			slug: doc.slug,
			status: item.status,
			title: doc.title,
			...(doc.seo.description ? { excerpt: doc.seo.description } : {}),
			...(doc.seo.ogImage ? { ogImage: doc.seo.ogImage } : {}),
			sections: doc.sections as Section[],
		});
	}
	pages.sort((a, b) => a.slug.localeCompare(b.slug));

	const facts = await service.repository.getFacts();
	const activeTheme = await getActiveThemeState(service.repository, service.siteConfig);
	const theme: SyncThemeRecord | null = activeTheme.updatedAt
		? { presetId: activeTheme.presetId, tokens: activeTheme.tokens }
		: null;
	return { pages, facts, theme };
}

export async function applyRemoteSync(
	service: SektorService,
	payload: SyncApplyPayload,
	principal: Principal,
	now: () => Date,
): Promise<RemoteSyncApplyResult> {
	await service.bootstrap();

	// Validate and apply theme FIRST (before mutating pages/facts) so preset/APCA/lock rejections leave zero partial page writes.
	let themeUpdated = false;
	if (payload.theme) {
		const themeRes = await updateActiveThemeState(
			service,
			{ presetId: payload.theme.presetId, tokens: payload.theme.tokens },
			principal,
			now,
		);
		if (!themeRes.ok) {
			return {
				ok: false,
				code: themeRes.code,
				message: themeRes.message,
			};
		}
		themeUpdated = true;
	}

	const collection = collectionsOf(service.siteConfig)[0] ?? "pages";
	const sectionsField = sectionsFieldOf(service.siteConfig);
	const existing = await listAllEntries(service.contentHost, collection);
	const bySlug = new Map(existing.map((item) => [item.slug ?? item.id, item]));

	let pagesCreated = 0;
	let pagesUpdated = 0;
	let pagesPublished = 0;
	const publishBlockedSlugs: string[] = [];
	const warnings: string[] = [];
	const nowIso = now().toISOString();
	let mutated = themeUpdated;

	try {
		for (const page of payload.pages) {
			// EmDash 1.8.0 `pluginContentCreate` forbids `status` AND rejects `slug` as an unknown field.
			const writeData: Record<string, unknown> = {
				title: page.title,
				...(page.excerpt !== undefined ? { excerpt: page.excerpt } : {}),
				...(page.ogImage !== undefined ? { og_image: page.ogImage } : {}),
				[sectionsField]: page.sections,
			};
			const current = bySlug.get(page.slug);
			let entryId: string;
			let itemStatus: string;
			let hasLive = false;
			let indexTitle = page.title;
			let indexDesc: string | null = page.excerpt ?? null;

			if (current) {
				const updated = await service.contentHost.update(collection, current.id, writeData);
				entryId = updated.id;
				itemStatus = updated.status;
				pagesUpdated++;
				mutated = true;
			} else {
				let created = await service.contentHost.create(collection, writeData);
				// Assign target slug via `pluginContentUpdate` (which explicitly supports `{ slug }`)
				if (created.slug !== page.slug) {
					created = await service.contentHost.update(collection, created.id, { slug: page.slug });
				}
				entryId = created.id;
				itemStatus = created.status;
				pagesCreated++;
				mutated = true;
			}

			// Explicitly publish via EmDash's versioned publish API if target status is "published".
			if (page.status === "published") {
				try {
					const versioned = await service.contentHost.getVersioned(collection, entryId);
					if (versioned) {
						await service.contentHost.publish(collection, entryId, { _rev: versioned._rev });
						itemStatus = "published";
						hasLive = true;
						pagesPublished++;
					}
				} catch (error) {
					publishBlockedSlugs.push(page.slug);
					warnings.push(`Page "${page.slug}" saved as draft (publish blocked: ${errorMessage(error)})`);
				}
			}

			// Keep sektor_slug_index aligned with live revision so drafts never leak into /llms.txt
			const refreshed = await service.contentHost.get(collection, entryId);
			if (refreshed) {
				const live = await liveData(service.contentHost, collection, refreshed);
				if (live) {
					hasLive = true;
					try {
						const liveDoc = toPageDocument(refreshed, live, sectionsField);
						indexTitle = liveDoc.title;
						indexDesc = liveDoc.seo.description ?? null;
					} catch {
						// fallback to page title/excerpt
					}
				}
			}

			await service.repository.upsertSlugIndex({
				collection,
				slug: page.slug,
				entryId,
				status: hasLive ? "published" : itemStatus,
				title: indexTitle,
				description: indexDesc,
				updatedAt: nowIso,
			});
			const refs = buildFactDependencyIndex([
				{ collection, entryId, slug: page.slug, sections: page.sections },
			]);
			await service.repository.replaceFactRefs(collection, entryId, refs);
		}

		let factsUpdated = 0;
		for (const [key, value] of Object.entries(payload.facts)) {
			await service.repository.setFact(key, value, principal.id, nowIso);
			factsUpdated++;
			mutated = true;
		}

		return {
			ok: true,
			pagesCreated,
			pagesUpdated,
			pagesPublished,
			factsUpdated,
			themeUpdated,
			publishBlockedSlugs,
			warnings,
		};
	} finally {
		if (mutated) {
			await service.briefCache.invalidate();
		}
	}
}

export async function upsertRemoteMediaIndex(
	service: SektorService,
	payload: SyncMediaIndexPayload,
	now: () => Date,
): Promise<{ ok: true; mediaId: string; url: string }> {
	await service.bootstrap();
	const item: MediaItemLike = {
		id: payload.id,
		filename: payload.filename,
		mimeType: payload.mimeType,
		url: payload.url,
		width: payload.width ?? null,
		height: payload.height ?? null,
		alt: payload.alt ?? null,
		caption: payload.caption ?? null,
	};
	const row = mediaIndexRow(item, now().toISOString());
	if (payload.r2Key) row.r2Key = payload.r2Key;
	await service.repository.upsertMedia(row);
	await service.briefCache.invalidate();
	return { ok: true, mediaId: row.mediaId, url: row.url };
}
