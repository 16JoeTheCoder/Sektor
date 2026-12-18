import type { Section } from "@sektor/core";
import { getEmDashEntry, getSeoMeta } from "emdash";
import { loadPreviewOverlay, loadSiteFacts, readSections, sectionsForVisitor, type SektorLocals } from "@sektor/plugin/edge";

import site from "../sektor/site";

export interface LoadedPage {
	id: string;
	slug: string;
	title: string;
	sections: Section[];
	facts: Record<string, string | number | boolean>;
	seo: { title: string; description: string | null; canonical: string | null; image: string | null };
	bandit: { experimentId: string; variantId: string; sectionId: string } | null;
	branch: string | null;
}

type CacheHint = Awaited<ReturnType<typeof getEmDashEntry>>["cacheHint"];

export async function loadPage(
	slug: string,
	url: URL,
	locals: { sektor?: SektorLocals | undefined } = {},
): Promise<{ page: LoadedPage | null; cacheHint: CacheHint }> {
	const { entry, error, cacheHint } = await getEmDashEntry("pages", slug);
	if (error) throw error;
	if (!entry) return { page: null, cacheHint };
	const data = entry.data;
	const id = data.id;
	const branch = locals.sektor?.branch ?? null;
	const overlay = branch ? await loadPreviewOverlay(branch, "pages", slug) : null;
	const title = overlay?.title || (data.title.length > 0 ? data.title : site.site.name);
	const seo = getSeoMeta(entry, {
		siteTitle: site.site.name,
		siteUrl: url.origin,
		path: url.pathname.replace(/\/$/, "") || "/",
		...(typeof data.og_image === "string" && data.og_image.length > 0
			? { defaultOgImage: new URL(data.og_image, url.origin).toString() }
			: { defaultOgImage: new URL("/og-sektor.png", url.origin).toString() }),
	});
	const bandit = overlay ? null : (locals.sektor?.bandit ?? null);
	const sections = overlay ? overlay.sections : readSections(data.sections, "pages", id);
	return {
		cacheHint,
		page: {
			id,
			slug,
			title,
			sections: sectionsForVisitor(sections, bandit),
			facts: await loadSiteFacts(site),
			seo: {
				title: overlay?.seo.title ?? (seo.title || title),
				description: overlay?.seo.description ?? seo.description ?? null,
				canonical: seo.canonical ?? new URL(url.pathname.replace(/\/$/, "") || "/", url.origin).toString(),
				image: seo.ogImage ?? null,
			},
			bandit: bandit ? { experimentId: bandit.experimentId, variantId: bandit.variantId, sectionId: bandit.sectionId } : null,
			branch,
		},
	};
}
