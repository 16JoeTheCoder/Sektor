/**
 * Flight Recorder + Time-Travel Rollback. Snapshots are written by the service's single
 * write path (`commitPage` / `recordSnapshot`); this module reads sessions and executes
 * `buildCausalRollbackPlan()` atomically: every step is validated (head hash, inverse
 * replay, restored hash, envelope + hard policy invariants) before anything is written,
 * then pages are restored through the same write path, which re-indexes facts + slugs +
 * the KV brief and records a new rollback snapshot.
 */
import {
	INVERSE_APPLY_LIMITS,
	PageDocumentSchema,
	PatchError,
	applyPatch,
	buildCausalRollbackPlan,
	createId,
	diffDocuments,
	hashJson,
	utf8ByteLength,
	validateThemePreset,
	type CausalSnapshot,
	type TokenMap,
} from "@sektor/core";

import type { PageRecord } from "../content/pages.js";
import type { BranchEntryRow, SnapshotRow } from "../db/repository.js";
import { fail, pageState, sessionIdFor, type Failure, type PageState, type Principal, type SektorService } from "../engine/service.js";
import { FlightRollbackPayload, FlightSessionsPayload, type CmsMemoryArgs } from "../mcp/schemas.js";
import { persistThemeSnapshotState, readThemeSnapshotState, type ThemeSnapshotState } from "../theme/service.js";

type Result = Record<string, unknown> | Failure;

const HARD_CHECKS = new Set(["schema", "structure"]);

export function toCausal(row: SnapshotRow): CausalSnapshot {
	return {
		id: row.id,
		seq: row.seq,
		commitId: row.commitId,
		parentSnapshotId: row.parentSnapshotId,
		targetRef: row.targetRef,
		forwardOps: row.forwardOps,
		reverseOps: row.reverseOps,
		afterHash: row.afterHash,
		createdAt: row.createdAt,
	};
}

export function compactSnapshot(row: SnapshotRow): Record<string, unknown> {
	return {
		id: row.id,
		seq: row.seq,
		tool: row.toolName,
		target: row.targetRef,
		parent: row.parentSnapshotId,
		ops: row.forwardOps.length,
		reverseOps: row.reverseOps.length,
		score: row.policyScore,
		estTokensSaved: row.estTokensSaved,
		latencyMs: row.latencyMs,
		at: row.createdAt,
		...(row.branchSlug ? { branch: row.branchSlug } : {}),
	};
}

interface ParsedRef {
	branch: string | null;
	collection: string;
	slug: string;
}

export function parseTargetRef(ref: string): ParsedRef | null {
	const branchMatch = /^branch:([a-z0-9][a-z0-9-]{1,47})\/([^/]+)\/(.+)$/.exec(ref);
	if (branchMatch) return { branch: branchMatch[1] ?? null, collection: branchMatch[2] ?? "", slug: branchMatch[3] ?? "" };
	const index = ref.indexOf("/");
	if (index <= 0) return null;
	return { branch: null, collection: ref.slice(0, index), slug: ref.slice(index + 1) };
}

type PreparedStep =
	| {
			kind: "page";
			ref: string;
			parsed: ParsedRef;
			record: PageRecord | null;
			entry: BranchEntryRow | null;
			current: PageState;
			restored: PageState;
			undone: string[];
	  }
	| {
			kind: "theme";
			ref: string;
			current: ThemeSnapshotState;
			restored: ThemeSnapshotState;
			undone: string[];
	  };

async function rollback(svc: SektorService, snapshotId: string, dryRun: boolean, principal: Principal): Promise<Result> {
	const repo = svc.repository;
	const startedAt = Date.now();
	const target = await repo.getSnapshot(snapshotId);
	if (!target) return fail("SNAPSHOT_NOT_FOUND", `Snapshot ${snapshotId} does not exist`);
	const later = await repo.listSnapshots({ sinceSeq: target.seq, limit: 10_000 });
	const byId = new Map(later.map((row) => [row.id, row]));
	const minSeq = new Map<string, number>();
	for (const row of later) minSeq.set(row.targetRef, Math.min(minSeq.get(row.targetRef) ?? Number.POSITIVE_INFINITY, row.seq));
	for (const [ref, seq] of minSeq) {
		const boundary = await repo.snapshotBefore(ref, seq);
		if (boundary) byId.set(boundary.id, boundary);
	}
	const plan = buildCausalRollbackPlan([...byId.values()].map(toCausal), snapshotId);
	if (!plan.ok) return fail(plan.code, plan.message);

	const prepared: PreparedStep[] = [];
	for (const step of plan.steps) {
		if (step.targetRef === "theme/active") {
			const current = await readThemeSnapshotState(repo, svc.siteConfig);
			if (hashJson(current) !== step.expectedHeadHash) {
				return fail("ROLLBACK_CONFLICT", `${step.targetRef} changed outside the flight recorder since its last snapshot`, { targetRef: step.targetRef });
			}
			let restored: ThemeSnapshotState;
			try {
				restored = applyPatch<ThemeSnapshotState>(current, step.reverseOps, INVERSE_APPLY_LIMITS);
			} catch (error) {
				if (error instanceof PatchError) return fail("ROLLBACK_CORRUPT", `Reverse ops for ${step.targetRef} no longer apply: ${error.message}`);
				throw error;
			}
			if (step.restoredHash !== null && hashJson(restored) !== step.restoredHash) {
				return fail("ROLLBACK_CORRUPT", `Restored ${step.targetRef} does not match snapshot ${snapshotId}`, { targetRef: step.targetRef });
			}
			const tokensObj: TokenMap = restored.tokens && typeof restored.tokens === "object" ? restored.tokens : {};
			const validation = validateThemePreset(tokensObj, svc.siteConfig.themeTokens);
			if (!validation.ok) {
				return fail("POLICY_REJECTED", `Restored theme fails APCA validation: ${validation.issues.map((i) => i.message).join("; ")}`);
			}
			prepared.push({ kind: "theme", ref: step.targetRef, current, restored: { presetId: String(restored.presetId || "custom"), tokens: tokensObj }, undone: step.undoneSnapshotIds });
			continue;
		}
		const parsed = parseTargetRef(step.targetRef);
		if (!parsed) return fail("CAUSAL_GAP", `Unrecognised snapshot target ${step.targetRef}`);
		let record: PageRecord | null = null;
		let entry: BranchEntryRow | null = null;
		let current: PageState;
		if (parsed.branch) {
			entry = (await repo.getBranchEntry(parsed.branch, parsed.collection, parsed.slug)) ?? null;
			if (!entry) return fail("ROLLBACK_CONFLICT", `Branch entry ${step.targetRef} no longer exists`);
			current = { title: entry.tokens.title, seo: entry.seo, sections: entry.sections };
		} else {
			record = await svc.findPage(parsed.collection, parsed.slug);
			if (!record) return fail("ROLLBACK_CONFLICT", `${step.targetRef} no longer exists`);
			current = pageState(record.document);
		}
		if (hashJson(current) !== step.expectedHeadHash) {
			return fail("ROLLBACK_CONFLICT", `${step.targetRef} changed outside the flight recorder since its last snapshot; re-read and patch instead`, { targetRef: step.targetRef });
		}
		let restored: PageState;
		try {
			restored = applyPatch<PageState>(current, step.reverseOps, INVERSE_APPLY_LIMITS);
		} catch (error) {
			if (error instanceof PatchError) return fail("ROLLBACK_CORRUPT", `Reverse ops for ${step.targetRef} no longer apply: ${error.message}`);
			throw error;
		}
		if (step.restoredHash !== null && hashJson(restored) !== step.restoredHash) {
			return fail("ROLLBACK_CORRUPT", `Restored ${step.targetRef} does not match snapshot ${snapshotId}`, { targetRef: step.targetRef });
		}
		const document = { slug: parsed.slug, ...restored };
		const envelope = PageDocumentSchema.safeParse(document);
		if (!envelope.success) return fail("VALIDATION_FAILED", `Restored ${step.targetRef} violates the Section envelope`);
		const gate = await svc.gate(parsed.collection, document);
		const hard = gate.errors.filter((error) => HARD_CHECKS.has(error.check));
		if (hard.length > 0) return fail("POLICY_REJECTED", `Restored ${step.targetRef} fails hard policy invariants`, { errors: hard.map((error) => ({ code: error.code, sectionId: error.sectionId, message: error.message })) });
		prepared.push({ kind: "page", ref: step.targetRef, parsed, record, entry, current, restored, undone: step.undoneSnapshotIds });
	}

	const summary = prepared.map((step) => ({ targetRef: step.ref, undo: step.undone.length }));
	if (dryRun) return { ok: true, dryRun: true, restoreTo: snapshotId, undone: plan.undone, steps: summary };

	const commitId = createId("cmt");
	const pages: Array<Record<string, unknown>> = [];
	for (const step of prepared) {
		if (step.kind === "theme") {
			const at = new Date().toISOString();
			await persistThemeSnapshotState(repo, step.restored, principal.id, at);
			const parent = await repo.headSnapshot("theme/active");
			const snapshot = await repo.insertSnapshot({
				id: createId("snp"),
				commitId,
				sessionId: sessionIdFor(principal, new Date()),
				parentSnapshotId: parent?.id ?? null,
				branchSlug: null,
				origin: principal.origin,
				principalId: principal.id,
				toolName: "flight_rollback",
				targetRef: "theme/active",
				forwardOps: diffDocuments(step.current, step.restored),
				reverseOps: diffDocuments(step.restored, step.current),
				afterHash: hashJson(step.restored),
				bytesIn: utf8ByteLength(snapshotId),
				bytesOut: 0,
				estTokensSaved: 0,
				latencyMs: Date.now() - startedAt,
				policyScore: 100,
			});
			await svc.briefCache.invalidate();
			pages.push({ targetRef: step.ref, snapshotId: snapshot.id, policyScore: 100 });
			continue;
		}
		const score = (await svc.gate(step.parsed.collection, { slug: step.parsed.slug, ...step.restored })).score;
		if (step.parsed.branch && step.entry) {
			await repo.upsertBranchEntry({
				branchSlug: step.parsed.branch,
				collection: step.parsed.collection,
				entrySlug: step.parsed.slug,
				base: step.entry.base,
				sections: step.restored.sections,
				seo: step.restored.seo,
				tokens: { ...step.entry.tokens, title: step.restored.title },
			});
			const snapshot = await svc.recordSnapshot({
				targetRef: step.ref,
				before: step.current,
				after: step.restored,
				principal,
				toolName: "flight_rollback",
				opKind: "rollback",
				bytesIn: utf8ByteLength(snapshotId),
				bytesOut: 0,
				startedAt,
				policyScore: score,
				commitId,
				branchSlug: step.parsed.branch,
			});
			pages.push({ targetRef: step.ref, snapshotId: snapshot.id, policyScore: score });
			continue;
		}
		const committed = await svc.commitPage({
			collection: step.parsed.collection,
			slug: step.parsed.slug,
			record: step.record,
			after: step.restored,
			principal,
			toolName: "flight_rollback",
			opKind: "rollback",
			bytesIn: utf8ByteLength(snapshotId),
			startedAt,
			policyScore: score,
			commitId,
			skipBlastRadius: true,
		});
		if (!committed.ok) return committed;
		pages.push({ targetRef: step.ref, newRev: committed.newRev, snapshotId: committed.snapshotId, policyScore: score });
	}
	await repo.addEpisode({ scopeSlug: "*", summary: `Rolled back to snapshot ${snapshotId}`, outcome: `${plan.undone} snapshot(s) undone` });
	return { ok: true, restoredTo: snapshotId, undone: plan.undone, commitId, pages };
}

export async function flightAction(svc: SektorService, args: CmsMemoryArgs, principal: Principal): Promise<Result> {
	const repo = svc.repository;
	if (args.action === "flight_sessions") {
		const payload = FlightSessionsPayload.safeParse(args.payload ?? {});
		if (!payload.success) return fail("BAD_REQUEST", payload.error.issues.map((issue) => issue.message).join("; "));
		if (payload.data.sessionId || payload.data.targetRef) {
			const rows = await repo.listSnapshots({
				...(payload.data.sessionId ? { sessionId: payload.data.sessionId } : {}),
				...(payload.data.targetRef ? { targetRef: payload.data.targetRef } : {}),
				limit: payload.data.limit ?? 50,
			});
			return { ok: true, snapshots: rows.map(compactSnapshot) };
		}
		return { ok: true, sessions: await repo.listSessions(payload.data.limit ?? 20), estTokensSavedTotal: await repo.totalTokensSaved() };
	}
	if (args.action === "flight_rollback") {
		const payload = FlightRollbackPayload.safeParse(args.payload ?? {});
		if (!payload.success) return fail("BAD_REQUEST", payload.error.issues.map((issue) => issue.message).join("; "));
		const lease = await svc.adapterRegistry.lock.acquire("flight-rollback", 60_000);
		if (!lease) return fail("LOCKED", "Another rollback is in progress; retry shortly");
		try {
			return await rollback(svc, payload.data.snapshotId, payload.data.dryRun ?? false, principal);
		} finally {
			await lease.release();
		}
	}
	return fail("BAD_REQUEST", `Unsupported flight action ${args.action}`);
}
