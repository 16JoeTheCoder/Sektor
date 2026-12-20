/**
 * `sektor adopt [--dir <path>] [--images-only] [--db <sqlitePath>] [--dry-run] [--json]`
 *
 * Safe, non-destructive legacy EmDash site adoption helper:
 *  1. Rescues local `public/` images via `sektor media ingest --rewrite-public`
 *     (gracefully skips media ingest if the default `public/` dir does not exist).
 *  2. Unless `--images-only`, scans hardcoded static `.astro` pages in `src/pages/`
 *     using `extractStaticAstroPage()`, rewrites their proposal sections with any newly
 *     ingested media URLs, and writes draft `Section[]` proposals into
 *     `.sektor-adopt/draft-pages.json` without modifying or deleting any `.astro` file.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import {
	detectStaticPublicImageRefs,
	errorMessage,
	extractStaticAstroPage,
	rewriteMediaPathsInSections,
	type AdoptedPageProposal,
	type MediaPathTarget,
} from "@sektor/core";

import { scanAstroPages } from "../lib/static-pages.js";
import { runMediaIngest, type MediaIngestReport } from "./media.js";

export interface AdoptOptions {
	root: string;
	dir?: string;
	imagesOnly?: boolean;
	db?: string;
	url?: string;
	token?: string;
	dryRun?: boolean;
}

export interface AdoptReport {
	ok: boolean;
	root: string;
	dryRun: boolean;
	imagesOnly: boolean;
	media: MediaIngestReport;
	proposals: AdoptedPageProposal[];
	outputFile: string | null;
	nextSteps: string[];
	errors: string[];
}

const ADOPT_OUT_REL = ".sektor-adopt/draft-pages.json";

export async function runAdopt(options: AdoptOptions): Promise<AdoptReport> {
	const root = resolve(options.root);
	const dryRun = options.dryRun === true;
	const imagesOnly = options.imagesOnly === true;
	const explicitDir = options.dir !== undefined;
	const mediaDir = options.dir ?? "public";
	const absMediaDir = resolve(root, mediaDir);
	const errors: string[] = [];

	let media: MediaIngestReport;
	if (!explicitDir && !existsSync(absMediaDir)) {
		media = {
			ok: true,
			mode: options.url ? "remote" : "local",
			dir: absMediaDir,
			dryRun,
			uploaded: 0,
			deduplicated: 0,
			skipped: [],
			rewrittenRefs: [],
			items: [],
			errors: [],
		};
	} else {
		media = await runMediaIngest({
			root,
			dir: mediaDir,
			rewritePublic: true,
			dryRun,
			...(options.db ? { db: options.db } : {}),
			...(options.url ? { url: options.url } : {}),
			...(options.token ? { token: options.token } : {}),
		});
		if (!media.ok) errors.push(...media.errors);
	}

	const pathToMediaMap: Record<string, MediaPathTarget> = {};
	for (const item of media.items) {
		pathToMediaMap[item.publicPath] = { id: item.mediaId, url: item.url };
	}

	const proposals: AdoptedPageProposal[] = [];
	let outputFile: string | null = null;

	if (!imagesOnly) {
		try {
			const pages = scanAstroPages(root).filter((entry) => entry.kind === "hardcoded");
			const nowIso = new Date().toISOString();
			for (const page of pages) {
				const source = readFileSync(page.absPath, "utf8");
				const rawProposal = extractStaticAstroPage(source, page.relPath, nowIso);
				// Apply newly ingested media URLs straight into the generated proposal sections
				const rewritten =
					Object.keys(pathToMediaMap).length > 0
						? rewriteMediaPathsInSections(rawProposal.sections, pathToMediaMap)
						: { sections: rawProposal.sections, rewrittenRefs: [] };
				const remainingLocalRefs = detectStaticPublicImageRefs(rewritten.sections);
				const warnings =
					remainingLocalRefs.length === 0
						? rawProposal.warnings.filter((w) => !w.includes("sektor media ingest"))
						: rawProposal.warnings;

				proposals.push({
					...rawProposal,
					sections: rewritten.sections,
					warnings,
				});
			}

			if (proposals.length > 0) {
				outputFile = ADOPT_OUT_REL;
				if (!dryRun) {
					const outPath = join(root, ADOPT_OUT_REL);
					mkdirSync(resolve(outPath, ".."), { recursive: true });
					const payload = {
						generatedAt: nowIso,
						note: "Non-destructive draft Section[] proposals extracted from static .astro files. Original .astro files were NOT modified.",
						pages: proposals.map((p) => ({
							id: p.slug,
							slug: p.slug,
							status: p.status,
							sourceFile: p.sourceFile,
							warnings: p.warnings,
							images: p.images,
							data: {
								title: p.title,
								excerpt: p.description,
								sections: p.sections,
							},
						})),
					};
					writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`);
				}
			}
		} catch (error) {
			errors.push(errorMessage(error));
		}
	}

	const nextSteps: string[] = [];
	if (proposals.length > 0) {
		nextSteps.push(`Review draft proposals in ${ADOPT_OUT_REL} (source .astro files were left untouched).`);
		nextSteps.push("Merge approved page entries into seed/seed.json under content.pages[].");
		nextSteps.push("Run `sektor sync push` to persist pages and refresh sektor_slug_index + sektor_facts_refs.");
		nextSteps.push("Remove or replace adopted static src/pages/*.astro files once served via [slug].astro, then verify with `sektor doctor`.");
	} else if (imagesOnly) {
		nextSteps.push("Run `sektor doctor` to verify all public/ images are registered in EmDash Media.");
	} else {
		nextSteps.push("No hardcoded static .astro bypass pages found. Run `sektor doctor` to verify full site health.");
	}

	return {
		ok: errors.length === 0,
		root,
		dryRun,
		imagesOnly,
		media,
		proposals,
		outputFile,
		nextSteps,
		errors,
	};
}

export function formatAdoptReport(report: AdoptReport): string {
	const lines = [
		`sektor adopt (${report.imagesOnly ? "images-only" : "full"}${report.dryRun ? ", dry-run" : ""}) — ${report.root}`,
		`media: uploaded ${report.media.uploaded}, deduplicated ${report.media.deduplicated}, skipped ${report.media.skipped.length}, rewrittenRefs ${report.media.rewrittenRefs.length}`,
	];
	if (!report.imagesOnly) {
		lines.push(`static .astro proposals: ${report.proposals.length}${report.outputFile ? ` -> ${report.outputFile}` : ""}`);
		for (const proposal of report.proposals) {
			lines.push(`  [draft] ${proposal.sourceFile} -> slug "${proposal.slug}" ("${proposal.title}")`);
		}
	}
	if (report.nextSteps.length > 0) {
		lines.push("", "Next steps:");
		for (const step of report.nextSteps) lines.push(`  - ${step}`);
	}
	for (const err of report.errors) lines.push(`error: ${err}`);
	lines.push(report.ok ? "sektor adopt: OK" : "sektor adopt: FAILED");
	return lines.join("\n");
}
