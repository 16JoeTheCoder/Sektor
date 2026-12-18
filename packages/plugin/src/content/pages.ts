/**
 * Bridge between EmDash content entries and Sektor `PageDocument`s.
 * The host is described structurally (the EmDash `ContentAccess` surface Sektor uses)
 * so the same code runs against `ctx.content` and against the conformance host in tests.
 */
import { SectionSchema, type PageDocument, type Section } from "@sektor/core";
import type { PaginatedResult, PluginContentItem, PluginContext, VersionedContentItem } from "emdash";
import { z } from "zod";

export interface ContentRevisionLike {
	id: string;
	data: Record<string, unknown>;
}

export interface SektorContentHost {
	get(collection: string, id: string): Promise<PluginContentItem | null>;
	list(collection: string, options?: { limit?: number; cursor?: string }): Promise<PaginatedResult<PluginContentItem>>;
	getVersioned(collection: string, id: string): Promise<VersionedContentItem | null>;
	update(collection: string, id: string, data: Record<string, unknown>): Promise<PluginContentItem>;
	create(collection: string, data: Record<string, unknown>): Promise<PluginContentItem>;
	publish(collection: string, id: string, options: { _rev: string }): Promise<VersionedContentItem>;
	getRevision(collection: string, id: string, revisionId: string): Promise<ContentRevisionLike | null>;
}

/** Narrow the capability-gated `ctx.content` into the full surface Sektor needs. */
export function contentHostFromContext(ctx: Pick<PluginContext, "content">): SektorContentHost {
	const content = ctx.content;
	if (!content) throw new Error("Sektor requires the content:read capability (ctx.content missing)");
	const { update, create, getVersioned, publish, getRevision } = content;
	if (!update || !create) throw new Error("Sektor requires the content:write capability (ctx.content.update/create missing)");
	if (!getVersioned || !publish) throw new Error("Sektor requires the content:publish capability (ctx.content.publish missing)");
	if (!getRevision) throw new Error("Sektor requires the content:revisions:read capability (ctx.content.getRevision missing)");
	return {
		get: (collection, id) => content.get(collection, id),
		list: (collection, options) => content.list(collection, options),
		getVersioned: (collection, id) => getVersioned.call(content, collection, id),
		update: (collection, id, data) => update.call(content, collection, id, data),
		create: (collection, data) => create.call(content, collection, data),
		publish: (collection, id, options) => publish.call(content, collection, id, options),
		getRevision: (collection, id, revisionId) => getRevision.call(content, collection, id, revisionId),
	};
}

const SectionsArraySchema = z.array(SectionSchema);

export class PageSectionsError extends Error {
	constructor(
		readonly collection: string,
		readonly entryId: string,
		readonly issues: string[],
	) {
		super(`Entry ${collection}/${entryId} has an invalid sections field: ${issues.join("; ")}`);
		this.name = "PageSectionsError";
	}
}

export function readSections(raw: unknown, collection: string, entryId: string): Section[] {
	if (raw === undefined || raw === null) return [];
	let value: unknown = raw;
	if (typeof raw === "string") {
		try {
			value = JSON.parse(raw);
		} catch (error) {
			throw new PageSectionsError(collection, entryId, [`not valid JSON (${error instanceof Error ? error.message : String(error)})`]);
		}
	}
	const parsed = SectionsArraySchema.safeParse(value);
	if (!parsed.success) {
		throw new PageSectionsError(
			collection,
			entryId,
			parsed.error.issues.slice(0, 5).map((issue) => `/${issue.path.join("/")}: ${issue.message}`),
		);
	}
	return parsed.data;
}

export interface PageRecord {
	collection: string;
	entryId: string;
	slug: string;
	status: string;
	rev: string;
	document: PageDocument;
	item: PluginContentItem;
	hasLiveRevision: boolean;
}

function seoOf(item: PluginContentItem, data: Record<string, unknown>): PageDocument["seo"] {
	const seo = item.seo;
	const dataSeo = data.seo !== null && typeof data.seo === "object" ? (data.seo as Record<string, unknown>) : undefined;
	const pick = (key: string, value: string | null | undefined): Record<string, string> => {
		const fromData = dataSeo?.[key];
		const resolved = typeof value === "string" && value.length > 0 ? value : typeof fromData === "string" ? fromData : undefined;
		return resolved !== undefined ? { [key]: resolved } : {};
	};
	// Seeds cannot write EmDash's SEO table, so starter pages carry `excerpt` / `og_image`
	// fields; EmDash's own getSeoMeta() falls back to `data.excerpt` the same way.
	const field = (key: string): Record<string, string> => (typeof data[key] === "string" && (data[key] as string).length > 0 ? { [key]: data[key] as string } : {});
	const description = pick("description", seo?.description);
	const ogImage = typeof seo?.image === "string" && seo.image.length > 0 ? { ogImage: seo.image } : pick("ogImage", undefined);
	return {
		...pick("title", seo?.title),
		...(Object.keys(description).length > 0 ? description : field("excerpt").excerpt ? { description: field("excerpt").excerpt as string } : {}),
		...pick("canonical", seo?.canonical),
		...(Object.keys(ogImage).length > 0 ? ogImage : field("og_image").og_image ? { ogImage: field("og_image").og_image as string } : {}),
	};
}

export function toPageDocument(item: PluginContentItem, data: Record<string, unknown>, sectionsField: string): PageDocument {
	const title = typeof data.title === "string" ? data.title : "";
	return {
		slug: item.slug ?? item.id,
		title,
		status: item.status,
		seo: seoOf(item, data),
		sections: readSections(data[sectionsField], item.type, item.id),
	};
}

/** Effective draft data: the draft revision when one is staged, else the entry row. */
export async function draftData(host: SektorContentHost, collection: string, item: PluginContentItem): Promise<Record<string, unknown>> {
	if (item.draftRevisionId) {
		const revision = await host.getRevision(collection, item.id, item.draftRevisionId);
		if (revision) return revision.data;
	}
	return item.data;
}

export async function liveData(host: SektorContentHost, collection: string, item: PluginContentItem): Promise<Record<string, unknown> | null> {
	if (!item.liveRevisionId) return item.status === "published" ? item.data : null;
	const revision = await host.getRevision(collection, item.id, item.liveRevisionId);
	return revision?.data ?? null;
}

export function toWriteInput(document: PageDocument, sectionsField: string): Record<string, unknown> {
	const seo: Record<string, string | null> = {
		title: document.seo.title ?? null,
		description: document.seo.description ?? null,
		canonical: document.seo.canonical ?? null,
		image: document.seo.ogImage ?? null,
	};
	return { title: document.title, [sectionsField]: document.sections, seo };
}

export async function listAllEntries(host: SektorContentHost, collection: string): Promise<PluginContentItem[]> {
	const items: PluginContentItem[] = [];
	let cursor: string | undefined;
	for (let page = 0; page < 200; page++) {
		const result = await host.list(collection, { limit: 100, ...(cursor ? { cursor } : {}) });
		items.push(...result.items);
		if (!result.hasMore || !result.cursor) break;
		cursor = result.cursor;
	}
	return items;
}
