/**
 * Deterministic, section-ID-aware 3-way merge for Sektor pages plus HMAC-SHA256 branch
 * preview tokens (Web Crypto, so it runs the same in Workers and Node).
 *
 * Merge rules:
 *  - a value changed on one side only wins (pointer-level, recursively through objects);
 *  - section arrays (`sections`, `children`) merge by section id: additions from either
 *    side are kept, deletions apply when the other side left the section untouched, and
 *    a reorder on one side is kept;
 *  - the same pointer changed on both sides to different values is a `MergeConflict`
 *    and main's value is kept (never silently overwritten);
 *  - section `meta` (updatedAt/source) never conflicts: the later `updatedAt` wins.
 */
import type { PageDocument } from "../contracts/section.js";
import { escapePointerSegment } from "../patch/pointer.js";
import { bytesToBase64Url, hmacSha256, timingSafeEqual } from "../util/crypto.js";
import { cloneJson, deepEqual, isPlainObject } from "../util/json.js";
import type { MergeConflict, MergeResult, PreviewTokenCheck } from "../pass2/contracts.js";

export const BRANCH_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,47}$/;

const ABSENT: unique symbol = Symbol("absent");
type Node = unknown;

interface MergeContext {
	conflicts: MergeConflict[];
	sectionId: string | null;
	applied: MergeResult["applied"];
}

function same(a: Node, b: Node): boolean {
	if (a === ABSENT || b === ABSENT) return a === b;
	return deepEqual(a, b);
}

function jsonOf(value: Node): unknown {
	return value === ABSENT ? null : cloneJson(value);
}

function child(value: Node, key: string): Node {
	if (value === ABSENT || !isPlainObject(value)) return ABSENT;
	return Object.hasOwn(value, key) && value[key] !== undefined ? value[key] : ABSENT;
}

function isSectionLike(value: unknown): value is Record<string, unknown> & { id: string } {
	return isPlainObject(value) && typeof value.id === "string" && typeof value.type === "string";
}

function isSectionArray(value: Node): value is Array<Record<string, unknown> & { id: string }> {
	return Array.isArray(value) && value.every(isSectionLike);
}

function hintFor(base: Node, main: Node, branch: Node): string {
	if (main === ABSENT) return "Removed on main but edited on the branch: re-add it on main, or drop the branch edit, then merge again.";
	if (branch === ABSENT) return "Edited on main but removed on the branch: restore it on the branch, or remove it on main, then merge again.";
	if (base === ABSENT) return "Added on both sides with different values: make the branch value match main (or the reverse), then merge again.";
	return "Changed on both sides: patch the branch to keep main's value, or re-apply the branch value on main after merging.";
}

function conflict(ctx: MergeContext, pointer: string, base: Node, main: Node, branch: Node, hint?: string): void {
	ctx.conflicts.push({
		sectionId: ctx.sectionId,
		pointer: pointer === "" ? "/" : pointer,
		baseValue: jsonOf(base),
		mainValue: jsonOf(main),
		branchValue: jsonOf(branch),
		resolutionHint: hint ?? hintFor(base, main, branch),
	});
}

function laterMeta(main: Node, branch: Node): Node {
	const at = (value: Node) => (isPlainObject(value) && typeof value.updatedAt === "string" ? value.updatedAt : "");
	return at(branch) > at(main) ? branch : main;
}

function mergeNode(base: Node, main: Node, branch: Node, pointer: string, ctx: MergeContext): Node {
	if (same(main, branch)) return main;
	if (same(base, main)) {
		ctx.applied.fromBranch++;
		return branch;
	}
	if (same(base, branch)) {
		ctx.applied.fromMain++;
		return main;
	}
	if (isSectionArray(main) && isSectionArray(branch) && (base === ABSENT || isSectionArray(base))) {
		return mergeSectionArray(base === ABSENT ? [] : base, main, branch, pointer, ctx);
	}
	if (isPlainObject(main) && isPlainObject(branch) && (base === ABSENT || isPlainObject(base))) {
		const out: Record<string, unknown> = {};
		const keys = [...new Set([...Object.keys(main), ...Object.keys(branch), ...(base === ABSENT ? [] : Object.keys(base))])].sort();
		for (const key of keys) {
			const merged = mergeNode(child(base, key), child(main, key), child(branch, key), `${pointer}/${escapePointerSegment(key)}`, ctx);
			if (merged !== ABSENT) out[key] = merged;
		}
		return out;
	}
	conflict(ctx, pointer, base, main, branch);
	return main;
}

function mergeSection(base: Node, main: Node, branch: Node, sectionId: string, ctx: MergeContext): Node {
	const outer = ctx.sectionId;
	ctx.sectionId = sectionId;
	try {
		if (same(main, branch)) return main;
		if (!isPlainObject(main) || !isPlainObject(branch)) return mergeNode(base, main, branch, "", ctx);
		const out: Record<string, unknown> = {};
		const keys = [...new Set([...Object.keys(main), ...Object.keys(branch), ...(isPlainObject(base) ? Object.keys(base) : [])])].sort();
		for (const key of keys) {
			const b = child(base, key);
			const m = child(main, key);
			const r = child(branch, key);
			const merged = key === "meta" ? laterMeta(m, r) : mergeNode(b, m, r, `/${escapePointerSegment(key)}`, ctx);
			if (merged !== ABSENT) out[key] = merged;
		}
		return out;
	} finally {
		ctx.sectionId = outer;
	}
}

function mergeSectionArray(
	base: Array<Record<string, unknown> & { id: string }>,
	main: Array<Record<string, unknown> & { id: string }>,
	branch: Array<Record<string, unknown> & { id: string }>,
	pointer: string,
	ctx: MergeContext,
): Node {
	const baseMap = new Map(base.map((section) => [section.id, section]));
	const mainMap = new Map(main.map((section) => [section.id, section]));
	const branchMap = new Map(branch.map((section) => [section.id, section]));
	const ids = [...new Set([...main.map((s) => s.id), ...branch.map((s) => s.id), ...base.map((s) => s.id)])];
	const survivors = new Map<string, unknown>();

	for (const id of ids) {
		const b: Node = baseMap.get(id) ?? ABSENT;
		const m: Node = mainMap.get(id) ?? ABSENT;
		const r: Node = branchMap.get(id) ?? ABSENT;
		const outer = ctx.sectionId;
		if (b !== ABSENT && m === ABSENT && r === ABSENT) continue;
		if (b !== ABSENT && m === ABSENT) {
			if (!same(b, r)) {
				ctx.sectionId = id;
				conflict(ctx, "", b, m, r);
				ctx.sectionId = outer;
			}
			continue;
		}
		if (b !== ABSENT && r === ABSENT) {
			if (same(b, m)) {
				ctx.applied.sectionsRemoved++;
				continue;
			}
			ctx.sectionId = id;
			conflict(ctx, "", b, m, r);
			ctx.sectionId = outer;
			survivors.set(id, m);
			continue;
		}
		if (b === ABSENT && m === ABSENT) {
			ctx.applied.sectionsAdded++;
			survivors.set(id, r);
			continue;
		}
		if (b === ABSENT && r === ABSENT) {
			survivors.set(id, m);
			continue;
		}
		survivors.set(id, mergeSection(b, m, r, id, ctx));
	}

	// Ordering: keep the side that reordered the shared sections; both reordering differently conflicts.
	const shared = (order: readonly string[]) => order.filter((id) => survivors.has(id) && baseMap.has(id) && mainMap.has(id) && branchMap.has(id));
	const baseRel = shared(base.map((s) => s.id));
	const mainRel = shared(main.map((s) => s.id));
	const branchRel = shared(branch.map((s) => s.id));
	const mainReordered = !deepEqual(baseRel, mainRel);
	const branchReordered = !deepEqual(baseRel, branchRel);
	if (mainReordered && branchReordered && !deepEqual(mainRel, branchRel)) {
		conflict(ctx, pointer, baseRel, mainRel, branchRel, "Both sides reordered the same sections differently: reorder the branch to match main, then merge again.");
	}
	const primaryIsBranch = branchReordered && !mainReordered;
	if (primaryIsBranch) ctx.applied.reordered = true;
	const primary = (primaryIsBranch ? branch : main).map((s) => s.id).filter((id) => survivors.has(id));
	const secondary = (primaryIsBranch ? main : branch).map((s) => s.id);
	const order = [...primary];
	secondary.forEach((id, index) => {
		if (!survivors.has(id) || order.includes(id)) return;
		let anchor = -1;
		for (let i = index - 1; i >= 0; i--) {
			const candidate = secondary[i];
			if (candidate !== undefined && order.includes(candidate)) {
				anchor = order.indexOf(candidate);
				break;
			}
		}
		order.splice(anchor + 1, 0, id);
	});
	for (const id of survivors.keys()) if (!order.includes(id)) order.push(id);
	return order.map((id) => survivors.get(id));
}

/** Merge `branch` into `main`, both descended from `base`. Pure and deterministic. */
export function threeWayMergePage(base: PageDocument, main: PageDocument, branch: PageDocument): MergeResult {
	const ctx: MergeContext = {
		conflicts: [],
		sectionId: null,
		applied: { fromBranch: 0, fromMain: 0, sectionsAdded: 0, sectionsRemoved: 0, reordered: false },
	};
	const pick = (doc: PageDocument) => ({ title: doc.title, seo: doc.seo, sections: doc.sections });
	const merged = mergeNode(pick(base), pick(main), pick(branch), "", ctx) as { title: string; seo: PageDocument["seo"]; sections: PageDocument["sections"] };
	return {
		clean: ctx.conflicts.length === 0,
		merged: cloneJson({ ...main, title: merged.title, seo: merged.seo, sections: merged.sections }),
		conflicts: ctx.conflicts,
		applied: ctx.applied,
	};
}

// --------------------------------------------------------------------- preview tokens --
function previewMessage(branchSlug: string, expEpoch: number): string {
	return `sektor-preview:v1:${branchSlug}:${expEpoch}`;
}

export function previewExpiryEpoch(expiresAtIso: string): number {
	const ms = Date.parse(expiresAtIso);
	if (!Number.isFinite(ms)) throw new Error(`Invalid preview expiry "${expiresAtIso}"`);
	return Math.floor(ms / 1000);
}

/** HMAC-SHA256 token (base64url) binding a branch slug to an expiry. */
export async function signBranchPreviewToken(branchSlug: string, expiresAtIso: string, secret: string): Promise<string> {
	if (!BRANCH_SLUG_PATTERN.test(branchSlug)) throw new Error(`Invalid branch slug "${branchSlug}"`);
	return bytesToBase64Url(await hmacSha256(secret, previewMessage(branchSlug, previewExpiryEpoch(expiresAtIso))));
}

/** `exp` accepts epoch seconds (number or numeric string) or an ISO timestamp. */
export async function verifyBranchPreviewToken(
	branchSlug: string,
	exp: string | number,
	token: string,
	secret: string,
	nowMs: number = Date.now(),
): Promise<PreviewTokenCheck> {
	if (!BRANCH_SLUG_PATTERN.test(branchSlug) || token.length === 0 || token.length > 128) return { ok: false, reason: "malformed" };
	let expEpoch: number;
	if (typeof exp === "number") expEpoch = Math.floor(exp);
	else if (/^\d{1,12}$/.test(exp)) expEpoch = Number(exp);
	else {
		const ms = Date.parse(exp);
		if (!Number.isFinite(ms)) return { ok: false, reason: "malformed" };
		expEpoch = Math.floor(ms / 1000);
	}
	if (!Number.isFinite(expEpoch) || expEpoch <= 0) return { ok: false, reason: "malformed" };
	const expected = bytesToBase64Url(await hmacSha256(secret, previewMessage(branchSlug, expEpoch)));
	if (!timingSafeEqual(expected, token)) return { ok: false, reason: "bad_signature" };
	if (expEpoch * 1000 <= nowMs) return { ok: false, reason: "expired" };
	return { ok: true };
}

/** Query string (`branch=…&exp=…&sig=…`) for a signed preview URL. */
export async function buildBranchPreviewQuery(branchSlug: string, expiresAtIso: string, secret: string): Promise<string> {
	const sig = await signBranchPreviewToken(branchSlug, expiresAtIso, secret);
	const params = new URLSearchParams({ branch: branchSlug, exp: String(previewExpiryEpoch(expiresAtIso)), sig });
	return params.toString();
}
