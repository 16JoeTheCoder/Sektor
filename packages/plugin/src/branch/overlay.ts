/**
 * Branch overlay primitives shared by the service and the edge middleware (which has no
 * plugin context): preview-secret resolution and overlay reads from `sektor_branch_entries`.
 */
import { randomHex, type PageDocument } from "@sektor/core";

import type { SektorRepository } from "../db/repository.js";

const PREVIEW_SECRET_META = "preview_secret";

/** `SEKTOR_PREVIEW_SECRET` (>= 16 chars) when set, else a per-site random secret stored once in `sektor_meta`. */
export async function resolvePreviewSecret(repo: SektorRepository, env: Readonly<Record<string, unknown>>): Promise<string> {
	const configured = env.SEKTOR_PREVIEW_SECRET;
	if (typeof configured === "string" && configured.length >= 16) return configured;
	const stored = await repo.getMeta(PREVIEW_SECRET_META);
	if (stored && stored.length >= 32) return stored;
	const generated = randomHex(32);
	await repo.driver.run(`INSERT OR IGNORE INTO sektor_meta (key, value) VALUES (?, ?)`, [PREVIEW_SECRET_META, generated]);
	return (await repo.getMeta(PREVIEW_SECRET_META)) ?? generated;
}

export interface BranchOverlay {
	branch: string;
	title: string;
	seo: PageDocument["seo"];
	sections: PageDocument["sections"];
}

/** Overlay for one entry, or `null` when the branch did not modify it (serve live). */
export async function loadBranchOverlay(repo: SektorRepository, branch: string, collection: string, slug: string): Promise<BranchOverlay | null> {
	const row = await repo.getBranch(branch);
	if (!row || row.status !== "active") return null;
	const entry = await repo.getBranchEntry(branch, collection, slug);
	if (!entry) return null;
	return { branch, title: entry.tokens.title, seo: entry.seo, sections: entry.sections };
}
