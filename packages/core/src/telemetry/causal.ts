/**
 * Shadow Dry-Run simulator + Causal Undo graph. Pure: no I/O, no clocks.
 *  - `simulateShadowPatch` applies candidate ops to an immutable clone, runs the full
 *    schema + APCA + policy evaluation and returns exact, verified reverse ops.
 *  - `buildCausalRollbackPlan` walks `parentSnapshotId` links (per page, across
 *    multi-page commits) and emits an ordered, atomic undo plan.
 */
import { PageDocumentSchema, type PageDocument } from "../contracts/section.js";
import { errorMessage, PatchError } from "../errors.js";
import { applyPatch, diffDocuments, summarizeOps, type Rfc6902Op } from "../patch/rfc6902.js";
import { evaluatePolicy, type PolicyResult, type PolicyViolation } from "../policy/gate.js";
import { cloneJson, deepEqual } from "../util/json.js";
import type {
	CausalSnapshot,
	RollbackPlan,
	RollbackStep,
	SavingsOpKind,
	ShadowPatchInput,
	ShadowPatchResult,
} from "../pass2/contracts.js";

/** Limits used when replaying machine-generated inverse ops (bounded by document size, not agent input). */
export const INVERSE_APPLY_LIMITS = { maxOps: 100_000, maxPayloadBytes: 16 * 1024 * 1024 } as const;

function violationKey(violation: PolicyViolation): string {
	return `${violation.code}|${violation.sectionId ?? ""}|${violation.pointer ?? ""}`;
}

/** Exact inverse of `before -> after`: applying the result to `after` yields `before`. */
export function invertOps(before: unknown, after: unknown): { ops: Rfc6902Op[]; verified: boolean } {
	const ops = diffDocuments(after, before);
	try {
		const restored = applyPatch(after, ops, INVERSE_APPLY_LIMITS);
		return { ops, verified: deepEqual(restored, before) };
	} catch (error) {
		if (error instanceof PatchError) return { ops, verified: false };
		throw error;
	}
}

export function simulateShadowPatch(input: ShadowPatchInput): ShadowPatchResult {
	const before = cloneJson(input.currentPage);
	const forwardOps = cloneJson([...input.ops]);
	const ctx = input.siteContext;
	const gate = (page: PageDocument): PolicyResult =>
		evaluatePolicy({
			page,
			routes: { paths: ctx.routes },
			themeTokens: ctx.themeTokens,
			registry: input.registry,
			facts: ctx.facts,
			...(ctx.pagePath ? { pagePath: ctx.pagePath } : {}),
			...(ctx.contrastPairs ? { contrastPairs: ctx.contrastPairs } : {}),
		});
	const beforeGate = gate(before);

	let next: PageDocument;
	try {
		next = applyPatch<PageDocument>(before, forwardOps);
	} catch (error) {
		if (!(error instanceof PatchError)) throw error;
		return {
			valid: false,
			patchError: { code: error.code, message: error.message, opIndex: error.opIndex, pointer: error.pointer },
			nextPage: null,
			forwardOps,
			reverseOps: [],
			invertible: false,
			policyScoreBefore: beforeGate.score,
			policyScoreAfter: beforeGate.score,
			scoreDelta: 0,
			policyViolations: [],
			diff: { ops: 0, lines: [] },
		};
	}

	const envelope = PageDocumentSchema.safeParse(next);
	const envelopeViolations: PolicyViolation[] = envelope.success
		? []
		: envelope.error.issues.slice(0, 10).map((issue) => ({
				code: "SCHEMA_INVALID",
				check: "schema",
				pointer: `/${issue.path.map(String).join("/")}`,
				message: issue.message,
			}));
	let afterGate: PolicyResult;
	try {
		afterGate = gate(next);
	} catch (error) {
		// A malformed envelope can make section walking throw; report it instead of crashing.
		envelopeViolations.push({ code: "SCHEMA_INVALID", check: "schema", pointer: "/sections", message: errorMessage(error) });
		afterGate = { ...beforeGate, pass: false, score: 0, errors: [], warnings: [] };
	}
	const preexisting = new Set(beforeGate.errors.map(violationKey));
	const policyViolations = [...envelopeViolations, ...afterGate.errors.filter((violation) => !preexisting.has(violationKey(violation)))];
	const inverse = invertOps(before, next);
	const forwardDiff = diffDocuments(before, next);
	return {
		valid: policyViolations.length === 0 && inverse.verified,
		patchError: null,
		nextPage: next,
		forwardOps,
		reverseOps: inverse.ops,
		invertible: inverse.verified,
		policyScoreBefore: beforeGate.score,
		policyScoreAfter: afterGate.score,
		scoreDelta: afterGate.score - beforeGate.score,
		policyViolations,
		diff: { ops: forwardDiff.length, lines: summarizeOps(forwardDiff, before, 16) },
	};
}

/**
 * Plan an atomic rollback to the state right after `targetSnapshotId`. Every later
 * snapshot on the same page is undone; snapshots sharing a `commitId` with an undone
 * snapshot (multi-page commits) are undone too, together with their own descendants.
 */
export function buildCausalRollbackPlan(snapshots: readonly CausalSnapshot[], targetSnapshotId: string): RollbackPlan {
	const target = snapshots.find((snapshot) => snapshot.id === targetSnapshotId);
	if (!target) return { ok: false, code: "SNAPSHOT_NOT_FOUND", message: `Snapshot ${targetSnapshotId} does not exist` };
	const byRef = new Map<string, CausalSnapshot[]>();
	for (const snapshot of [...snapshots].sort((a, b) => a.seq - b.seq)) {
		const list = byRef.get(snapshot.targetRef) ?? [];
		list.push(snapshot);
		byRef.set(snapshot.targetRef, list);
	}
	const included = new Map<string, CausalSnapshot>();
	const queue: CausalSnapshot[] = (byRef.get(target.targetRef) ?? []).filter((snapshot) => snapshot.seq > target.seq);
	while (queue.length > 0) {
		const snapshot = queue.shift() as CausalSnapshot;
		if (included.has(snapshot.id)) continue;
		included.set(snapshot.id, snapshot);
		for (const later of byRef.get(snapshot.targetRef) ?? []) if (later.seq > snapshot.seq && !included.has(later.id)) queue.push(later);
		for (const sibling of snapshots) if (sibling.commitId === snapshot.commitId && !included.has(sibling.id)) queue.push(sibling);
	}
	if (included.has(target.id)) {
		return { ok: false, code: "CAUSAL_GAP", message: `Snapshot ${target.id} is part of a later commit that must be undone first` };
	}
	if (included.size === 0) return { ok: false, code: "NOTHING_TO_UNDO", message: `Snapshot ${target.id} is already the latest state of ${target.targetRef}` };

	const steps: RollbackStep[] = [];
	for (const [ref, list] of [...byRef.entries()].sort(([a], [b]) => a.localeCompare(b))) {
		const chain = list.filter((snapshot) => included.has(snapshot.id)).sort((a, b) => b.seq - a.seq);
		if (chain.length === 0) continue;
		const oldest = chain[chain.length - 1] as CausalSnapshot;
		const boundary = [...list].filter((snapshot) => snapshot.seq < oldest.seq).sort((a, b) => b.seq - a.seq)[0];
		for (let i = 0; i < chain.length; i++) {
			const current = chain[i] as CausalSnapshot;
			const expectedParent = i + 1 < chain.length ? (chain[i + 1] as CausalSnapshot).id : (boundary?.id ?? null);
			if (current.parentSnapshotId !== expectedParent) {
				return {
					ok: false,
					code: "CAUSAL_GAP",
					message: `Snapshot ${current.id} on ${ref} links to ${current.parentSnapshotId ?? "∅"}, expected ${expectedParent ?? "∅"}`,
				};
			}
		}
		steps.push({
			targetRef: ref,
			reverseOps: chain.flatMap((snapshot) => snapshot.reverseOps),
			undoneSnapshotIds: chain.map((snapshot) => snapshot.id),
			expectedHeadHash: (chain[0] as CausalSnapshot).afterHash,
			restoredHash: boundary?.afterHash ?? null,
		});
	}
	return { ok: true, targetSnapshotId: target.id, steps, undone: included.size };
}

/** Naive-CRUD round trips (full-document reads/writes) each Sektor operation replaces. */
export const NAIVE_ROUND_TRIPS: Readonly<Record<SavingsOpKind, number>> = {
	patch: 3, // read page + rewrite page + separate validation read
	restyle: 3,
	reorder: 3,
	blueprint: 3, // schemas list + create + validation
	batch: 4,
	merge: 4,
	rollback: 3,
	read: 1,
	verify: 2,
	memory: 1,
};

export interface TokenSavingsEstimate {
	naiveBytes: number;
	actualBytes: number;
	savedBytes: number;
	estTokensSaved: number;
}

/**
 * Deterministic estimate of payload saved versus naive CRUD (bytes / 4 ≈ tokens). When the
 * full document size is known, naive cost = documentBytes × round trips; otherwise a
 * conservative 2× of the actual payload. `apps/benchmark` measures the real numbers.
 */
export function computeTokenSavings(bytesIn: number, bytesOut: number, opKind: SavingsOpKind, documentBytes?: number): TokenSavingsEstimate {
	const actualBytes = Math.max(0, Math.round(bytesIn) + Math.round(bytesOut));
	const naiveBytes = documentBytes !== undefined && documentBytes > 0 ? Math.round(documentBytes) * NAIVE_ROUND_TRIPS[opKind] : actualBytes * 2;
	const savedBytes = Math.max(0, naiveBytes - actualBytes);
	return { naiveBytes, actualBytes, savedBytes, estTokensSaved: Math.ceil(savedBytes / 4) };
}
