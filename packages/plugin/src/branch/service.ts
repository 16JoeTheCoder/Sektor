/**
 * D1 copy-on-write site branching. A branch row holds metadata; entries are forked lazily
 * on first write (or eagerly on create) into `sektor_branch_entries` with the main
 * document captured as the 3-way merge base. Production rows are never touched until
 * `branch_merge`, which validates every page, then commits through the single write path
 * (blast radius -> write -> facts/slug/KV re-index -> causal snapshot).
 */
import {
	PatchError,
	buildBranchPreviewQuery,
	diffDocuments,
	hashJson,
	summarizeOps,
	threeWayMergePage,
	upcastSectionTree,
	utf8ByteLength,
	createId,
	type MergeConflict,
	type PageDocument,
} from "@sektor/core";

import type { PageRecord } from "../content/pages.js";
import type { BranchEntryRow } from "../db/repository.js";
import { fail, pageState, type Failure, type PageState, type Principal, type SektorService } from "../engine/service.js";
import {
	BranchCreatePayload,
	BranchPreviewPayload,
	BranchRefPayload,
	type CmsMemoryArgs,
	type CmsPatchArgs,
	type CmsVerifyArgs,
} from "../mcp/schemas.js";
import { pathFor } from "../site-config.js";
import { resolvePreviewSecret } from "./overlay.js";

type Result = Record<string, unknown> | Failure;

function issues(error: { issues: Array<{ message: string }> }): string {
	return error.issues.map((issue) => issue.message).join("; ");
}

export function branchRev(state: PageState): string {
	return `br_${hashJson(state)}`;
}

function asDocument(slug: string, state: PageState, status?: string): PageDocument {
	return { slug, title: state.title, seo: state.seo, sections: state.sections, ...(status ? { status } : {}) };
}

function entryState(entry: BranchEntryRow): PageState {
	return { title: entry.tokens.title, seo: entry.seo, sections: entry.sections };
}

async function activeBranch(svc: SektorService, branch: string): Promise<Failure | null> {
	const row = await svc.repository.getBranch(branch);
	if (!row) return fail("BRANCH_NOT_FOUND", `No branch "${branch}"; create it with cms_memory branch_create`);
	if (row.status !== "active") return fail("BRANCH_CLOSED", `Branch "${branch}" is ${row.status}`);
	return null;
}

/** The overlay as a PageRecord (main record when the branch never touched the entry). */
export async function readBranchDocument(svc: SektorService, branch: string, collection: string, main: PageRecord): Promise<PageRecord | Failure> {
	const closed = await activeBranch(svc, branch);
	if (closed) return closed;
	const entry = await svc.repository.getBranchEntry(branch, collection, main.slug);
	if (!entry) return main;
	const state = entryState(entry);
	return { ...main, rev: branchRev(state), document: asDocument(main.slug, state, main.status) };
}

async function forkEntry(svc: SektorService, branch: string, collection: string, main: PageRecord): Promise<BranchEntryRow> {
	const base = pageState(main.document);
	await svc.repository.upsertBranchEntry({ branchSlug: branch, collection, entrySlug: main.slug, base, sections: base.sections, seo: base.seo, tokens: { title: base.title } });
	const row = await svc.repository.getBranch(branch);
	if (row) await svc.repository.setBranchStatus(branch, row.status, { ...row.baseRevMap, [`${collection}/${main.slug}`]: main.rev });
	const entry = await svc.repository.getBranchEntry(branch, collection, main.slug);
	if (!entry) throw new Error(`Branch entry ${branch}/${collection}/${main.slug} was not persisted`);
	return entry;
}

/** `cms_patch { branch }`: validate exactly like production, write only the overlay row. */
export async function patchBranch(svc: SektorService, args: CmsPatchArgs, principal: Principal, bytesIn: number): Promise<Result> {
	const branch = args.branch as string;
	const startedAt = Date.now();
	const closed = await activeBranch(svc, branch);
	if (closed) return closed;
	if (args.mode === "blueprint") return fail("BAD_REQUEST", "blueprint mode is not supported on branches; create the page on main first");
	const main = await svc.findPage(args.collection, args.slug);
	if (!main) return fail("NOT_FOUND", `No ${args.collection} entry with slug "${args.slug}"`);
	const lease = await svc.adapterRegistry.lock.acquire(`branch:${branch}:${args.collection}:${args.slug}`, 15_000);
	if (!lease) return fail("LOCKED", "Another write to this branch page is in progress; retry shortly");
	try {
		const existing = await svc.repository.getBranchEntry(branch, args.collection, args.slug);
		const currentState = existing ? entryState(existing) : pageState(main.document);
		const currentRev = existing ? branchRev(currentState) : main.rev;
		if (args.expectedRev !== currentRev) return fail("CONFLICT", "expectedRev is stale for this branch; re-read with cms_read { branch }", { currentRev });
		const before: PageDocument = { ...asDocument(args.slug, currentState), sections: upcastSectionTree(currentState.sections, svc.registry).sections };
		let after: PageDocument;
		try {
			after = svc.applyActions(before, args);
		} catch (error) {
			if (error instanceof PatchError) return fail("PATCH_FAILED", error.message, { patchCode: error.code, opIndex: error.opIndex, pointer: error.pointer });
			throw error;
		}
		after.slug = args.slug;
		const touched = svc.stampTouched(before, after, principal);
		const evaluation = await svc.evaluateCandidate(args.collection, before, after, touched);
		if (evaluation.envelopeErrors.length > 0) return fail("VALIDATION_FAILED", "Patched document violates the Section envelope", { errors: evaluation.envelopeErrors });
		const diffOps = diffDocuments(before, after);
		const diff = { ops: diffOps.length, lines: summarizeOps(diffOps, before, 16) };
		const compact = evaluation.blocking.map((violation) => ({ code: violation.code, ...(violation.sectionId ? { sectionId: violation.sectionId } : {}), ...(violation.pointer ? { pointer: violation.pointer } : {}), message: violation.message }));
		if (args.dryRun) {
			const shadow = await svc.shadowReport(args.collection, before, after);
			return { ok: true, dryRun: true, branch, valid: compact.length === 0 && shadow.invertible, diff, reverseOpsPreview: shadow.reverseOps.slice(0, 32), reverseOpsTotal: shadow.reverseOps.length, policyScoreBefore: shadow.policyScoreBefore, policyScoreAfter: shadow.policyScoreAfter, scoreDelta: shadow.scoreDelta, violations: compact };
		}
		if (compact.length > 0) return fail("VALIDATION_FAILED", `${compact.length} assertion(s) failed; nothing was saved`, { errors: compact });
		const targetRef = `branch:${branch}/${args.collection}/${args.slug}`;
		const nextState = pageState(after);
		const blocked = await svc.reserveBlastRadius(principal, targetRef, utf8ByteLength(JSON.stringify(diffOps)));
		if (blocked) return blocked;
		const entry = existing ?? (await forkEntry(svc, branch, args.collection, main));
		await svc.repository.upsertBranchEntry({ branchSlug: branch, collection: args.collection, entrySlug: args.slug, base: entry.base, sections: nextState.sections, seo: nextState.seo, tokens: { ...entry.tokens, title: nextState.title } });
		const snapshot = await svc.recordSnapshot({
			targetRef,
			before: currentState,
			after: nextState,
			principal,
			toolName: "cms_patch",
			opKind: args.mode,
			bytesIn,
			bytesOut: utf8ByteLength(JSON.stringify(diff)),
			startedAt,
			policyScore: evaluation.afterGate.score,
			branchSlug: branch,
		});
		await svc.repository.addEpisode({ scopeSlug: args.slug, sectionId: touched[0] ?? null, summary: args.reason.slice(0, 500), outcome: `branch ${branch}: ${diff.ops} op(s); production untouched` });
		return { ok: true, branch, newRev: branchRev(nextState), diff, policyScore: evaluation.afterGate.score, touched, snapshotId: snapshot.id, production: "untouched" };
	} finally {
		await lease.release();
	}
}

export async function verifyBranch(svc: SektorService, args: CmsVerifyArgs, main: PageRecord): Promise<Result> {
	const branch = args.branch as string;
	const overlay = await readBranchDocument(svc, branch, args.collection, main);
	if ("ok" in overlay) return overlay;
	const action = args.action ?? "audit";
	if (action === "publish") return fail("BRANCH_PUBLISH_UNSUPPORTED", `Merge branch "${branch}" (cms_memory branch_merge) before publishing`);
	if (action === "visual_audit") {
		const path = pathFor(svc.siteConfig, args.collection, main.slug);
		return { ok: true, action, mode: "cli", branch, route: path, command: `pnpm --filter @sektor/starter exec sektor verify --routes ${path} --json`, note: "Append the signed query from branch_preview_url to --url to audit the branch overlay." };
	}
	if (action === "preview_diff") {
		const ops = diffDocuments(pageState(main.document), pageState(overlay.document));
		return { ok: true, action, branch, ops: ops.length, diff: ops.slice(0, 64), lines: summarizeOps(ops, pageState(main.document), 24) };
	}
	const result = await svc.gate(args.collection, overlay.document);
	return { ok: true, action, branch, _rev: overlay.rev, pass: result.pass, score: result.score, checks: result.checks, errors: result.errors.map((error) => ({ code: error.code, sectionId: error.sectionId, pointer: error.pointer, message: error.message })) };
}

interface PlannedMerge {
	entry: BranchEntryRow;
	main: PageRecord;
	merged: PageDocument;
	conflicts: MergeConflict[];
	applied: ReturnType<typeof threeWayMergePage>["applied"];
}

async function planMerges(svc: SektorService, branch: string): Promise<PlannedMerge[] | Failure> {
	const planned: PlannedMerge[] = [];
	for (const entry of await svc.repository.listBranchEntries(branch)) {
		const main = await svc.findPage(entry.collection, entry.entrySlug);
		if (!main) return fail("NOT_FOUND", `Branch entry ${entry.collection}/${entry.entrySlug} no longer exists on main`);
		const result = threeWayMergePage(asDocument(entry.entrySlug, entry.base), asDocument(entry.entrySlug, pageState(main.document)), asDocument(entry.entrySlug, entryState(entry)));
		planned.push({ entry, main, merged: result.merged, conflicts: result.conflicts, applied: result.applied });
	}
	return planned;
}

export async function branchAction(svc: SektorService, args: CmsMemoryArgs, principal: Principal): Promise<Result> {
	const repo = svc.repository;
	switch (args.action) {
		case "branch_create": {
			const payload = BranchCreatePayload.safeParse(args.payload ?? {});
			if (!payload.success) return fail("BAD_REQUEST", issues(payload.error));
			if (await repo.getBranch(payload.data.branch)) return fail("CONFLICT", `Branch "${payload.data.branch}" already exists`);
			await repo.createBranch({ slug: payload.data.branch, baseRevMap: {}, description: payload.data.description ?? "", createdBy: principal.id });
			const collection = payload.data.collection ?? "pages";
			const forked: string[] = [];
			for (const slug of payload.data.pages ?? []) {
				const main = await svc.findPage(collection, slug);
				if (!main) return fail("NOT_FOUND", `No ${collection} entry with slug "${slug}"`);
				await forkEntry(svc, payload.data.branch, collection, main);
				forked.push(slug);
			}
			await svc.briefCache.invalidate();
			return { ok: true, branch: payload.data.branch, status: "active", forked };
		}
		case "branch_list": {
			const rows = await repo.listBranches();
			const out = [];
			for (const row of rows) {
				const entries = await repo.listBranchEntries(row.slug);
				out.push({ branch: row.slug, status: row.status, pages: entries.map((entry) => `${entry.collection}/${entry.entrySlug}`), createdAt: row.createdAt });
			}
			return { ok: true, branches: out };
		}
		case "branch_preview_url": {
			const payload = BranchPreviewPayload.safeParse(args.payload ?? {});
			if (!payload.success) return fail("BAD_REQUEST", issues(payload.error));
			const closed = await activeBranch(svc, payload.data.branch);
			if (closed) return closed;
			const expiresAt = new Date(Date.parse(svc.nowIso()) + (payload.data.ttlSeconds ?? 86_400) * 1000).toISOString();
			const query = await buildBranchPreviewQuery(payload.data.branch, expiresAt, await resolvePreviewSecret(repo, svc.env));
			const path = payload.data.slug ? pathFor(svc.siteConfig, payload.data.collection ?? "pages", payload.data.slug) : "/";
			const origin = svc.siteConfig.site.url ?? "";
			return { ok: true, branch: payload.data.branch, path, url: `${origin}${path}?${query}`, query, expiresAt, headers: { "x-robots-tag": "noindex, nofollow" } };
		}
		case "branch_diff": {
			const payload = BranchRefPayload.safeParse(args.payload ?? {});
			if (!payload.success) return fail("BAD_REQUEST", issues(payload.error));
			if (!(await repo.getBranch(payload.data.branch))) return fail("BRANCH_NOT_FOUND", `No branch "${payload.data.branch}"`);
			const planned = await planMerges(svc, payload.data.branch);
			if (!Array.isArray(planned)) return planned;
			return {
				ok: true,
				branch: payload.data.branch,
				clean: planned.every((plan) => plan.conflicts.length === 0),
				pages: planned.map((plan) => {
					const ops = diffDocuments(pageState(plan.main.document), pageState(plan.merged));
					return { slug: plan.entry.entrySlug, collection: plan.entry.collection, clean: plan.conflicts.length === 0, conflicts: plan.conflicts, ops: ops.length, lines: summarizeOps(ops, pageState(plan.main.document), 16), applied: plan.applied };
				}),
			};
		}
		case "branch_merge": {
			const payload = BranchRefPayload.safeParse(args.payload ?? {});
			if (!payload.success) return fail("BAD_REQUEST", issues(payload.error));
			const branch = payload.data.branch;
			const closed = await activeBranch(svc, branch);
			if (closed) return closed;
			const lease = await svc.adapterRegistry.lock.acquire(`branch-merge:${branch}`, 60_000);
			if (!lease) return fail("LOCKED", `Branch "${branch}" is being merged by another session`);
			try {
				const startedAt = Date.now();
				const planned = await planMerges(svc, branch);
				if (!Array.isArray(planned)) return planned;
				const conflicts = planned.flatMap((plan) => plan.conflicts.map((conflict) => ({ slug: plan.entry.entrySlug, ...conflict })));
				if (conflicts.length > 0) return fail("MERGE_CONFLICT", `${conflicts.length} conflict(s); nothing was merged. Patch the branch, then merge again.`, { conflicts });
				// Validate every page before writing any (all-or-nothing).
				for (const plan of planned) {
					const before = { ...plan.main.document, sections: upcastSectionTree(plan.main.document.sections, svc.registry).sections };
					const touched = svc.stampTouched(before, plan.merged, principal);
					const evaluation = await svc.evaluateCandidate(plan.entry.collection, before, plan.merged, touched);
					if (evaluation.envelopeErrors.length > 0 || evaluation.blocking.length > 0) {
						return fail("POLICY_REJECTED", `Merged ${plan.entry.entrySlug} fails the policy gate; nothing was merged`, {
							slug: plan.entry.entrySlug,
							errors: [...evaluation.envelopeErrors, ...evaluation.blocking.map((violation) => ({ code: violation.code, sectionId: violation.sectionId, pointer: violation.pointer, message: violation.message }))],
						});
					}
				}
				for (const plan of planned) {
					const bytes = utf8ByteLength(JSON.stringify(diffDocuments(pageState(plan.main.document), pageState(plan.merged))));
					const blocked = await svc.reserveBlastRadius(principal, `${plan.entry.collection}/${plan.entry.entrySlug}`, bytes);
					if (blocked) return blocked;
				}
				const commitId = createId("cmt");
				const merged: Array<Record<string, unknown>> = [];
				for (const plan of planned) {
					const committed = await svc.commitPage({
						collection: plan.entry.collection,
						slug: plan.entry.entrySlug,
						record: plan.main,
						after: pageState(plan.merged),
						principal,
						toolName: "branch_merge",
						opKind: "merge",
						bytesIn: utf8ByteLength(JSON.stringify(args)),
						startedAt,
						policyScore: (await svc.gate(plan.entry.collection, plan.merged)).score,
						commitId,
						branchSlug: branch,
						skipBlastRadius: true,
					});
					if (!committed.ok) return committed;
					merged.push({ slug: plan.entry.entrySlug, newRev: committed.newRev, snapshotId: committed.snapshotId, applied: plan.applied });
				}
				await repo.setBranchStatus(branch, "merged");
				await svc.briefCache.invalidate();
				await repo.addEpisode({ scopeSlug: "*", summary: `Merged branch ${branch}`, outcome: `${merged.length} page(s) merged` });
				return { ok: true, branch, status: "merged", commitId, merged };
			} finally {
				await lease.release();
			}
		}
		case "branch_discard": {
			const payload = BranchRefPayload.safeParse(args.payload ?? {});
			if (!payload.success) return fail("BAD_REQUEST", issues(payload.error));
			const closed = await activeBranch(svc, payload.data.branch);
			if (closed) return closed;
			const removed = await repo.deleteBranchEntries(payload.data.branch);
			await repo.setBranchStatus(payload.data.branch, "discarded");
			await svc.briefCache.invalidate();
			return { ok: true, branch: payload.data.branch, status: "discarded", removedEntries: removed };
		}
		default:
			return fail("BAD_REQUEST", `Unsupported branch action ${args.action}`);
	}
}
