/**
 * Declarative safe operators. Each produces reviewable proposals in `sektor_proposals`
 * and NEVER mutates live or draft entries. They run inline (free Cron / on demand) or,
 * when `SEKTOR_WORKFLOW` is bound and `durable: true`, as a Cloudflare Workflow instance.
 *  - onBlogPublishLinkDrafts: internal-link patch suggestions on older related pages.
 *  - weekly404ToRedirectDrafts: recurring 404s -> 301 redirect drafts to the closest route.
 */
import {
	escapePointerSegment,
	isPlainObject,
	simulateShadowPatch,
	truncate,
	upcastSectionTree,
	walkSections,
	type PageDocument,
	type Rfc6902Op,
} from "@sektor/core";

import type { PageRecord } from "../content/pages.js";
import { fail, type Failure, type Principal, type SektorService } from "../engine/service.js";
import { OperatorRunPayload, type CmsMemoryArgs } from "../mcp/schemas.js";
import { pathFor } from "../site-config.js";

type Result = Record<string, unknown> | Failure;

export const OPERATORS = ["onBlogPublishLinkDrafts", "weekly404ToRedirectDrafts"] as const;
export type OperatorName = (typeof OPERATORS)[number];

const STOP = new Set(["the", "and", "for", "with", "that", "this", "your", "you", "are", "from", "into", "sektor", "page", "our", "more", "how"]);
const TEXT_PROP = /^(intro|subheadline|body|description|summary|note)$/;

function keywords(document: PageDocument): Set<string> {
	const text = [document.title, document.seo.description ?? ""];
	walkSections(document.sections, (section) => {
		for (const key of ["headline", "heading", "eyebrow"]) {
			const value = section.props[key];
			if (typeof value === "string") text.push(value);
		}
	});
	return new Set((text.join(" ").toLowerCase().match(/[a-z][a-z0-9-]{2,}/g) ?? []).filter((word) => !STOP.has(word)));
}

function firstTextProp(document: PageDocument): { pointer: string; value: string } | null {
	let found: { pointer: string; value: string } | null = null;
	walkSections(document.sections, (section, pointer) => {
		if (found) return;
		for (const [key, value] of Object.entries(section.props)) {
			if (TEXT_PROP.test(key) && typeof value === "string" && value.length > 0) {
				found = { pointer: `${pointer}/props/${escapePointerSegment(key)}`, value };
				return;
			}
		}
	});
	return found;
}

function levenshtein(a: string, b: string): number {
	const row = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		let prev = row[0] ?? 0;
		row[0] = i;
		for (let j = 1; j <= b.length; j++) {
			const temp = row[j] ?? 0;
			row[j] = Math.min((row[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
			prev = temp;
		}
	}
	return row[b.length] ?? 0;
}

export async function onBlogPublishLinkDrafts(svc: SektorService, slug: string): Promise<Result> {
	const source = await svc.findPage("pages", slug);
	if (!source) return fail("NOT_FOUND", `No page "${slug}"`);
	const sourcePath = pathFor(svc.siteConfig, source.collection, source.slug);
	const sourceWords = keywords(source.document);
	const routes = await svc.publishedPaths();
	const facts = await svc.facts();
	const proposals: Array<Record<string, unknown>> = [];
	const candidates: Array<{ record: PageRecord; score: number }> = [];
	for (const record of await svc.listPages()) {
		if (record.entryId === source.entryId || !record.hasLiveRevision) continue;
		const born = (item: PageRecord["item"]) => item.publishedAt ?? item.createdAt;
		if (born(record.item) > born(source.item)) continue; // only pages published before the source
		const overlap = [...keywords(record.document)].filter((word) => sourceWords.has(word)).length;
		if (overlap > 0) candidates.push({ record, score: overlap });
	}
	candidates.sort((a, b) => b.score - a.score || a.record.slug.localeCompare(b.record.slug));
	for (const { record, score } of candidates.slice(0, 5)) {
		const document = { ...record.document, sections: upcastSectionTree(record.document.sections, svc.registry).sections };
		const target = firstTextProp(document);
		if (!target || target.value.includes(sourcePath)) continue;
		const suffix = ` See also: ${truncate(source.document.title, 60)} (${sourcePath}).`;
		const ops: Rfc6902Op[] = [
			{ op: "test", path: target.pointer, value: target.value },
			{ op: "replace", path: target.pointer, value: truncate(`${target.value}${suffix}`, 280) },
		];
		const shadow = simulateShadowPatch({ currentPage: document, ops, siteContext: { routes, themeTokens: svc.siteConfig.themeTokens, facts, pagePath: pathFor(svc.siteConfig, record.collection, record.slug) }, registry: svc.registry });
		const proposal = await svc.repository.upsertProposal({
			operator: "onBlogPublishLinkDrafts",
			kind: "internal_link",
			targetRef: `${record.collection}/${record.slug}`,
			payload: { linkTo: sourcePath, anchor: source.document.title, relevance: score, expectedRev: record.rev, valid: shadow.valid, scoreDelta: shadow.scoreDelta, ops, apply: { tool: "cms_patch", mode: "patch", slug: record.slug, expectedRev: record.rev } },
		});
		proposals.push({ id: proposal.id, target: proposal.targetRef, linkTo: sourcePath, valid: shadow.valid, relevance: score });
	}
	return { ok: true, operator: "onBlogPublishLinkDrafts", source: sourcePath, proposals, mutated: 0 };
}

export async function weekly404ToRedirectDrafts(svc: SektorService, options: { days?: number; minHits?: number } = {}): Promise<Result> {
	const days = options.days ?? 7;
	const minHits = options.minHits ?? 3;
	const since = new Date(Date.parse(svc.nowIso()) - days * 86_400_000).toISOString();
	const events = await svc.repository.listSentinelEvents({ kind: "http_404", sinceIso: since, limit: 5000 });
	const hits = new Map<string, number>();
	for (const event of events) hits.set(event.route, (hits.get(event.route) ?? 0) + 1);
	const routes = (await svc.publishedPaths()).filter((path) => !path.endsWith(".txt"));
	const proposals: Array<Record<string, unknown>> = [];
	for (const [from, count] of [...hits.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
		if (count < minHits || routes.includes(from)) continue;
		let to = "/";
		let best = Number.POSITIVE_INFINITY;
		for (const candidate of [...routes].sort()) {
			const distance = levenshtein(from, candidate);
			if (distance < best) {
				best = distance;
				to = candidate;
			}
		}
		const proposal = await svc.repository.upsertProposal({
			operator: "weekly404ToRedirectDrafts",
			kind: "redirect_301",
			targetRef: from,
			payload: { from, to, status: 301, hits: count, windowDays: days, confidence: Math.max(0, Math.round((1 - best / Math.max(from.length, to.length, 1)) * 100) / 100) },
		});
		proposals.push({ id: proposal.id, from, to, status: 301, hits: count });
	}
	return { ok: true, operator: "weekly404ToRedirectDrafts", windowDays: days, proposals, mutated: 0 };
}

export async function runOperator(svc: SektorService, name: OperatorName, params: { slug?: string | undefined; days?: number | undefined; minHits?: number | undefined }): Promise<Result> {
	if (name === "onBlogPublishLinkDrafts") {
		if (!params.slug) return fail("BAD_REQUEST", "onBlogPublishLinkDrafts needs payload.slug (the newly published page)");
		return onBlogPublishLinkDrafts(svc, params.slug);
	}
	return weekly404ToRedirectDrafts(svc, { ...(params.days ? { days: params.days } : {}), ...(params.minHits ? { minHits: params.minHits } : {}) });
}

export async function operatorAction(svc: SektorService, args: CmsMemoryArgs, _principal: Principal): Promise<Result> {
	const payload = OperatorRunPayload.safeParse(args.payload ?? {});
	if (!payload.success) return fail("BAD_REQUEST", payload.error.issues.map((issue) => issue.message).join("; "));
	const { operator, durable, ...params } = payload.data;
	const workflow = svc.adapterRegistry.workflow;
	if (durable && workflow.trigger) {
		const run = await workflow.trigger(operator, Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string | number] => entry[1] !== undefined)));
		return { ok: true, operator, mode: workflow.kind, run };
	}
	const run = await workflow.run(operator, () => runOperator(svc, operator, params));
	const output = run.output;
	return isPlainObject(output) ? { ...(output as Record<string, unknown>), run: { id: run.id, status: run.status, mode: workflow.kind } } : { ok: false, code: "OPERATOR_FAILED", message: `Operator ${operator} produced no result` };
}
