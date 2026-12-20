/**
 * Pass 4 deterministic two-way sync planning (`seed/seed.json` <-> D1 / SQLite).
 * Pure, conflict-safe: never silently overwrites concurrent mutations.
 */
import type { Section } from "../contracts/section.js";
import type { FactValue } from "../facts/graph.js";
import { hashJson } from "../util/json.js";

export type Pass4SyncDirection = "push" | "pull";
export type SyncEntityKind = "page" | "fact" | "theme";
export type SyncActionOp = "create" | "update" | "unchanged";

export interface SyncPageRecord {
	id?: string;
	slug: string;
	status: string;
	title: string;
	excerpt?: string;
	ogImage?: string;
	sections: Section[];
	/** Extra fields preserved from EmDash seed/content entries. */
	extra?: Record<string, unknown>;
}

export interface SyncThemeRecord {
	presetId: string;
	tokens: Record<string, string>;
}

export interface SyncBaseHashes {
	pages?: Readonly<Record<string, string>>;
	facts?: Readonly<Record<string, string>>;
	theme?: string | null;
}

export interface SyncAction {
	kind: SyncEntityKind;
	key: string;
	op: SyncActionOp;
	target: "remote" | "local" | "none";
	localHash: string | null;
	remoteHash: string | null;
	reason: string;
}

export interface Pass4SyncConflict {
	kind: SyncEntityKind;
	key: string;
	localHash: string;
	remoteHash: string;
	baseHash: string | null;
	reason: string;
}

export interface ComputeSyncPlanInput {
	localPages: readonly SyncPageRecord[];
	remotePages: readonly SyncPageRecord[];
	localFacts: Readonly<Record<string, FactValue>>;
	remoteFacts: Readonly<Record<string, FactValue>>;
	localTheme: SyncThemeRecord | null;
	remoteTheme: SyncThemeRecord | null;
	direction: Pass4SyncDirection;
	base?: SyncBaseHashes;
	force?: boolean;
}

export interface SyncPlan {
	direction: Pass4SyncDirection;
	actions: SyncAction[];
	conflicts: Pass4SyncConflict[];
	nextBase: {
		pages: Record<string, string>;
		facts: Record<string, string>;
		theme: string | null;
	};
	summary: {
		create: number;
		update: number;
		unchanged: number;
		conflicts: number;
	};
}

/** Canonical fingerprint of a page for deterministic drift detection. */
export function hashSyncPage(page: SyncPageRecord): string {
	return hashJson({
		slug: page.slug,
		status: page.status,
		title: page.title,
		excerpt: page.excerpt ?? null,
		ogImage: page.ogImage ?? null,
		sections: page.sections,
	});
}

export function hashSyncFact(value: FactValue): string {
	return hashJson(value);
}

export function hashSyncTheme(theme: SyncThemeRecord | null): string | null {
	if (!theme) return null;
	return hashJson({ presetId: theme.presetId, tokens: theme.tokens });
}

function reconcileEntity(
	kind: SyncEntityKind,
	key: string,
	localHash: string | null,
	remoteHash: string | null,
	baseHash: string | null,
	direction: Pass4SyncDirection,
	force: boolean,
	actions: SyncAction[],
	conflicts: Pass4SyncConflict[],
): string | null {
	if (localHash === remoteHash) {
		actions.push({
			kind,
			key,
			op: "unchanged",
			target: "none",
			localHash,
			remoteHash,
			reason: "local and remote match",
		});
		return localHash;
	}

	// Only exists locally.
	if (localHash !== null && remoteHash === null) {
		if (direction === "push") {
			actions.push({
				kind,
				key,
				op: "create",
				target: "remote",
				localHash,
				remoteHash: null,
				reason: "present locally, missing remotely",
			});
			return localHash;
		}
		actions.push({
			kind,
			key,
			op: "unchanged",
			target: "none",
			localHash,
			remoteHash: null,
			reason: "local-only entry preserved on pull",
		});
		return baseHash;
	}

	// Only exists remotely.
	if (localHash === null && remoteHash !== null) {
		if (direction === "pull") {
			actions.push({
				kind,
				key,
				op: "create",
				target: "local",
				localHash: null,
				remoteHash,
				reason: "present remotely, missing locally",
			});
			return remoteHash;
		}
		actions.push({
			kind,
			key,
			op: "unchanged",
			target: "none",
			localHash: null,
			remoteHash,
			reason: "remote-only entry preserved on push",
		});
		return baseHash;
	}

	// Both exist and differ (localHash !== null && remoteHash !== null && localHash !== remoteHash).
	const localChanged = baseHash === null || localHash !== baseHash;
	const remoteChanged = baseHash === null || remoteHash !== baseHash;

	if (localChanged && remoteChanged) {
		if (!force) {
			conflicts.push({
				kind,
				key,
				localHash: localHash!,
				remoteHash: remoteHash!,
				baseHash,
				reason:
					baseHash === null
						? `Both local and remote define ${kind} "${key}" with divergent content and no prior sync base`
						: `Both local and remote modified ${kind} "${key}" since last sync`,
			});
			return baseHash;
		}
		const target = direction === "push" ? "remote" : "local";
		actions.push({
			kind,
			key,
			op: "update",
			target,
			localHash,
			remoteHash,
			reason: `forced ${direction} override on conflicting ${kind}`,
		});
		return direction === "push" ? localHash : remoteHash;
	}

	if (localChanged && !remoteChanged) {
		if (direction === "push") {
			actions.push({
				kind,
				key,
				op: "update",
				target: "remote",
				localHash,
				remoteHash,
				reason: "local changed since last sync",
			});
			return localHash;
		}
		if (force) {
			actions.push({
				kind,
				key,
				op: "update",
				target: "local",
				localHash,
				remoteHash,
				reason: "forced pull reverting local change",
			});
			return remoteHash;
		}
		actions.push({
			kind,
			key,
			op: "unchanged",
			target: "none",
			localHash,
			remoteHash,
			reason: "remote unchanged since last sync; local edits preserved",
		});
		return baseHash;
	}

	// !localChanged && remoteChanged
	if (direction === "pull") {
		actions.push({
			kind,
			key,
			op: "update",
			target: "local",
			localHash,
			remoteHash,
			reason: "remote changed since last sync",
		});
		return remoteHash;
	}
	if (force) {
		actions.push({
			kind,
			key,
			op: "update",
			target: "remote",
			localHash,
			remoteHash,
			reason: "forced push reverting remote change",
		});
		return localHash;
	}
	actions.push({
		kind,
		key,
		op: "unchanged",
		target: "none",
		localHash,
		remoteHash,
		reason: "local unchanged since last sync; remote edits preserved",
	});
	return baseHash;
}

/** Compute a deterministic sync plan across pages, facts, and theme state. */
export function computeSyncPlan(input: ComputeSyncPlanInput): SyncPlan {
	const force = input.force === true;
	const actions: SyncAction[] = [];
	const conflicts: Pass4SyncConflict[] = [];
	const nextBasePages: Record<string, string> = {};
	const nextBaseFacts: Record<string, string> = {};

	// 1. Pages (sorted deterministically by slug).
	const localPageMap = new Map(input.localPages.map((page) => [page.slug, page]));
	const remotePageMap = new Map(input.remotePages.map((page) => [page.slug, page]));
	const pageSlugs = [...new Set([...localPageMap.keys(), ...remotePageMap.keys()])].sort();

	for (const slug of pageSlugs) {
		const local = localPageMap.get(slug);
		const remote = remotePageMap.get(slug);
		const localHash = local ? hashSyncPage(local) : null;
		const remoteHash = remote ? hashSyncPage(remote) : null;
		const baseHash = input.base?.pages && Object.hasOwn(input.base.pages, slug) ? (input.base.pages[slug] ?? null) : null;
		const resolved = reconcileEntity("page", slug, localHash, remoteHash, baseHash, input.direction, force, actions, conflicts);
		if (resolved !== null) nextBasePages[slug] = resolved;
	}

	// 2. Facts (sorted deterministically by key).
	const factKeys = [...new Set([...Object.keys(input.localFacts), ...Object.keys(input.remoteFacts)])].sort();
	for (const key of factKeys) {
		const hasLocal = Object.hasOwn(input.localFacts, key);
		const hasRemote = Object.hasOwn(input.remoteFacts, key);
		const localHash = hasLocal ? hashSyncFact(input.localFacts[key]!) : null;
		const remoteHash = hasRemote ? hashSyncFact(input.remoteFacts[key]!) : null;
		const baseHash = input.base?.facts && Object.hasOwn(input.base.facts, key) ? (input.base.facts[key] ?? null) : null;
		const resolved = reconcileEntity("fact", key, localHash, remoteHash, baseHash, input.direction, force, actions, conflicts);
		if (resolved !== null) nextBaseFacts[key] = resolved;
	}

	// 3. Theme state (singleton "active").
	const localThemeHash = hashSyncTheme(input.localTheme);
	const remoteThemeHash = hashSyncTheme(input.remoteTheme);
	const baseThemeHash = input.base?.theme ?? null;
	let nextBaseTheme: string | null = baseThemeHash;
	if (localThemeHash !== null || remoteThemeHash !== null) {
		nextBaseTheme = reconcileEntity(
			"theme",
			"active",
			localThemeHash,
			remoteThemeHash,
			baseThemeHash,
			input.direction,
			force,
			actions,
			conflicts,
		);
	}

	let create = 0;
	let update = 0;
	let unchanged = 0;
	for (const action of actions) {
		if (action.op === "create") create++;
		else if (action.op === "update") update++;
		else unchanged++;
	}

	return {
		direction: input.direction,
		actions,
		conflicts,
		nextBase: {
			pages: nextBasePages,
			facts: nextBaseFacts,
			theme: nextBaseTheme,
		},
		summary: {
			create,
			update,
			unchanged,
			conflicts: conflicts.length,
		},
	};
}
