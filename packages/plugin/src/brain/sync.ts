/**
 * Offline brain sync engine (`.cms-brain/` <-> Sektor tables). Deterministic 3-way merge:
 * each entity is compared with the hash recorded at the last successful sync, so a side
 * is only overwritten when it did not change since then. Conflicts never resolve
 * silently (unless `force`).
 *
 * Deletes propagate through timestamped tombstones (`.cms-brain/tombstones.json` <->
 * `sektor_brain_tombstones`). A delete on one side is applied to the other side only
 * when the other side did not edit the entity since the last sync (or, before any sync,
 * since the tombstone's `deletedAt`); otherwise it is an edit-vs-delete conflict.
 * Facts are schema-defined keys and stay additive.
 */
import {
	BlueprintDefinitionSchema,
	canonicalJson,
	hashJson,
	type BlueprintDefinition,
	type FactValue,
} from "@sektor/core";
import { z } from "zod";

import type { SektorRepository } from "../db/repository.js";

export const BrainDecisionSchema = z
	.object({
		ruleKey: z.string().min(1),
		scopeSlug: z.string().min(1),
		sectionType: z.string().nullable(),
		content: z.string().min(1),
		pinned: z.boolean(),
		source: z.string().min(1),
		updatedAt: z.string(),
	})
	.strict();

export const BrainPlaybookSchema = z
	.object({
		slug: z.string().min(1),
		title: z.string().min(1),
		steps: z.array(z.string().min(1)).min(1),
		updatedAt: z.string(),
	})
	.strict();

export const BrainTombstoneSchema = z
	.object({
		kind: z.enum(["decision", "playbook", "blueprint"]),
		key: z.string().min(1),
		deletedAt: z.string().min(1),
	})
	.strict();

export const BrainSnapshotSchema = z
	.object({
		decisions: z.array(BrainDecisionSchema),
		playbooks: z.array(BrainPlaybookSchema),
		blueprints: z.array(BlueprintDefinitionSchema),
		facts: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
		tombstones: z.array(BrainTombstoneSchema).default([]),
	})
	.strict();

export type BrainDecision = z.infer<typeof BrainDecisionSchema>;
export type BrainPlaybook = z.infer<typeof BrainPlaybookSchema>;
export type BrainTombstone = z.infer<typeof BrainTombstoneSchema>;
export type BrainSnapshot = z.output<typeof BrainSnapshotSchema>;

export const BrainSyncStateSchema = z
	.object({
		version: z.literal(1),
		hashes: z.record(z.string(), z.string()),
	})
	.strict();
export type BrainSyncState = z.infer<typeof BrainSyncStateSchema>;

export type SyncDirection = "push" | "pull" | "both";
type Kind = "decision" | "playbook" | "blueprint" | "fact";

export interface SyncConflict {
	kind: Kind;
	key: string;
	reason: string;
}

export interface SyncPlan {
	toDb: BrainSnapshot;
	file: BrainSnapshot;
	conflicts: SyncConflict[];
	changes: { toDb: number; toFile: number };
	state: BrainSyncState;
}

export const BRAIN_FILES = {
	decisions: "decisions.json",
	playbooks: "playbooks.json",
	blueprints: "blueprints.json",
	facts: "facts.snapshot.json",
	tombstones: "tombstones.json",
	state: "sync-state.json",
} as const;

export function decisionKey(decision: Pick<BrainDecision, "scopeSlug" | "ruleKey">): string {
	return `${decision.scopeSlug}::${decision.ruleKey}`;
}

/** Stable ordering so files diff cleanly in Git. */
export function normaliseSnapshot(snapshot: BrainSnapshot): BrainSnapshot {
	return {
		decisions: [...snapshot.decisions].sort((a, b) => decisionKey(a).localeCompare(decisionKey(b))),
		playbooks: [...snapshot.playbooks].sort((a, b) => a.slug.localeCompare(b.slug)),
		blueprints: [...snapshot.blueprints].sort((a, b) => a.slug.localeCompare(b.slug)),
		facts: Object.fromEntries(Object.entries(snapshot.facts).sort(([a], [b]) => a.localeCompare(b))),
		tombstones: [...snapshot.tombstones].sort((a, b) => `${a.kind}:${a.key}`.localeCompare(`${b.kind}:${b.key}`)),
	};
}

/** Canonical file bodies (sorted keys, 2-space indent, trailing newline). */
export function serialiseBrainFiles(snapshot: BrainSnapshot): Record<keyof typeof BRAIN_FILES, string> {
	const normal = normaliseSnapshot(snapshot);
	return {
		decisions: `${canonicalJson(normal.decisions, 2)}\n`,
		playbooks: `${canonicalJson(normal.playbooks, 2)}\n`,
		blueprints: `${canonicalJson(normal.blueprints, 2)}\n`,
		facts: `${canonicalJson(normal.facts, 2)}\n`,
		tombstones: `${canonicalJson(normal.tombstones, 2)}\n`,
		state: "",
	};
}

export async function exportBrain(repo: SektorRepository): Promise<BrainSnapshot> {
	const decisions = (await repo.listDecisions()).map((row) => ({
		ruleKey: row.ruleKey,
		scopeSlug: row.scopeSlug,
		sectionType: row.sectionType,
		content: row.content,
		pinned: row.pinned,
		source: row.source,
		updatedAt: row.updatedAt,
	}));
	const playbooks = (await repo.listPlaybooks()).map((row) => ({ slug: row.slug, title: row.title, steps: row.steps, updatedAt: row.updatedAt }));
	const blueprints = (await repo.listBlueprints()).map(({ updatedAt: _updatedAt, ...blueprint }) => blueprint);
	const tombstones = (await repo.listTombstones()).map((row) => ({ kind: row.kind, key: row.key, deletedAt: row.deletedAt }));
	return normaliseSnapshot({ decisions, playbooks, blueprints, facts: await repo.getFacts(), tombstones });
}

export async function importBrain(repo: SektorRepository, snapshot: BrainSnapshot, updatedBy = "brain-sync"): Promise<void> {
	for (const decision of snapshot.decisions) {
		await repo.upsertDecision({
			scopeSlug: decision.scopeSlug,
			ruleKey: decision.ruleKey,
			sectionType: decision.sectionType,
			content: decision.content,
			pinned: decision.pinned,
			source: decision.source,
			updatedAt: decision.updatedAt,
		});
	}
	for (const playbook of snapshot.playbooks) await repo.upsertPlaybook(playbook);
	for (const blueprint of snapshot.blueprints) await repo.upsertBlueprint(blueprint);
	for (const [key, value] of Object.entries(snapshot.facts)) await repo.setFact(key, value, updatedBy);
	// Tombstones last: delete the entity (if present) and record when it was deleted.
	for (const tombstone of snapshot.tombstones) await repo.forget(tombstone.kind, tombstone.key, updatedBy, tombstone.deletedAt);
}

interface Entity<T> {
	kind: Kind;
	key: string;
	value: T;
	updatedAt?: string | undefined;
}

function entities(snapshot: BrainSnapshot): Map<string, Entity<unknown>> {
	const map = new Map<string, Entity<unknown>>();
	for (const decision of snapshot.decisions) map.set(`decision:${decisionKey(decision)}`, { kind: "decision", key: decisionKey(decision), value: decision, updatedAt: decision.updatedAt });
	for (const playbook of snapshot.playbooks) map.set(`playbook:${playbook.slug}`, { kind: "playbook", key: playbook.slug, value: playbook, updatedAt: playbook.updatedAt });
	for (const blueprint of snapshot.blueprints) map.set(`blueprint:${blueprint.slug}`, { kind: "blueprint", key: blueprint.slug, value: blueprint });
	for (const [key, value] of Object.entries(snapshot.facts)) map.set(`fact:${key}`, { kind: "fact", key, value });
	return map;
}

function tombstoneMap(snapshot: BrainSnapshot): Map<string, BrainTombstone> {
	const map = new Map<string, BrainTombstone>();
	for (const tombstone of snapshot.tombstones) {
		const id = `${tombstone.kind}:${tombstone.key}`;
		const existing = map.get(id);
		if (!existing || tombstone.deletedAt > existing.deletedAt) map.set(id, tombstone);
	}
	return map;
}

function rebuild(map: Map<string, Entity<unknown>>, tombstones: Iterable<BrainTombstone> = []): BrainSnapshot {
	const snapshot: BrainSnapshot = { decisions: [], playbooks: [], blueprints: [], facts: {}, tombstones: [...tombstones] };
	for (const entity of map.values()) {
		if (entity.kind === "decision") snapshot.decisions.push(entity.value as BrainDecision);
		else if (entity.kind === "playbook") snapshot.playbooks.push(entity.value as BrainPlaybook);
		else if (entity.kind === "blueprint") snapshot.blueprints.push(entity.value as BlueprintDefinition);
		else snapshot.facts[entity.key] = entity.value as FactValue;
	}
	return normaliseSnapshot(snapshot);
}

function latest(a: BrainTombstone | undefined, b: BrainTombstone | undefined): BrainTombstone | undefined {
	if (!a) return b;
	if (!b) return a;
	return b.deletedAt > a.deletedAt ? b : a;
}

/** Plan a sync. Pure: callers apply `toDb` via `importBrain` and write `file` + `state`. */
export function planBrainSync(
	direction: SyncDirection,
	fileSnapshot: BrainSnapshot,
	dbSnapshot: BrainSnapshot,
	base: BrainSyncState | undefined,
	force: boolean,
	nowIso: string = new Date().toISOString(),
): SyncPlan {
	const fileMap = entities(fileSnapshot);
	const dbMap = entities(dbSnapshot);
	const fileTombs = tombstoneMap(fileSnapshot);
	const dbTombs = tombstoneMap(dbSnapshot);
	const toDb = new Map<string, Entity<unknown>>();
	const toDbTombs = new Map<string, BrainTombstone>();
	const merged = new Map(fileMap);
	const mergedTombs = new Map(fileTombs);
	const conflicts: SyncConflict[] = [];
	const pushes = direction === "push" || direction === "both";
	const pulls = direction === "pull" || direction === "both";
	const kindOf = (id: string) => id.slice(0, id.indexOf(":")) as Kind;
	const keyOf = (id: string) => id.slice(id.indexOf(":") + 1);

	const ids = [...new Set([...fileMap.keys(), ...dbMap.keys(), ...fileTombs.keys(), ...dbTombs.keys()])].sort();
	for (const id of ids) {
		const file = fileMap.get(id);
		const db = dbMap.get(id);
		const kind = kindOf(id);
		const baseHash = base?.hashes[id];
		const fileHash = file ? hashJson(file.value) : "∅";
		const dbHash = db ? hashJson(db.value) : "∅";
		const fileTomb = fileTombs.get(id);
		const dbTomb = dbTombs.get(id);

		if (kind !== "fact" && (!file || !db) && (file || db)) {
			// Exactly one side holds the entity: is the other side's absence a deliberate delete?
			// DB deletes always go through `forget` and leave a tombstone; Git deletes are either
			// tombstoned or inferred from the last-sync hash (the file had it, the DB is unchanged).
			const present = (file ?? db) as Entity<unknown>;
			const presentHash = file ? fileHash : dbHash;
			const absentTomb = file ? dbTomb : fileTomb;
			const inferredGitDelete = !file && absentTomb === undefined && baseHash !== undefined;
			if (absentTomb !== undefined || inferredGitDelete) {
				const editedAfterDelete =
					baseHash !== undefined
						? presentHash !== baseHash
						: absentTomb !== undefined && present.updatedAt !== undefined && present.updatedAt > absentTomb.deletedAt;
				const tomb: BrainTombstone = absentTomb ?? { kind: kind as BrainTombstone["kind"], key: keyOf(id), deletedAt: nowIso };
				let winner: "delete" | "keep" | "conflict" = editedAfterDelete ? "conflict" : "delete";
				if (winner === "conflict") {
					if (!force) {
						conflicts.push({ kind, key: present.key, reason: file ? "edited in files but deleted in the database since last sync" : "edited in the database but deleted in files since last sync" });
						continue;
					}
					winner = direction === "pull" ? (file ? "delete" : "keep") : file ? "keep" : "delete";
				}
				if (winner === "delete") {
					if (file && pulls) {
						merged.delete(id);
						mergedTombs.set(id, tomb);
					}
					if (db && pushes) {
						toDbTombs.set(id, tomb);
						mergedTombs.set(id, tomb);
					}
				} else {
					// Resurrect over a stale tombstone.
					if (file && pushes) toDb.set(id, file);
					if (db && pulls) merged.set(id, db);
					mergedTombs.delete(id);
				}
				continue;
			}
		}
		if (!file && !db) {
			const tomb = latest(fileTomb, pulls ? dbTomb : undefined);
			if (tomb) mergedTombs.set(id, tomb);
			if (pushes && fileTomb && (!dbTomb || fileTomb.deletedAt > dbTomb.deletedAt)) toDbTombs.set(id, fileTomb);
			continue;
		}
		if (file && db) mergedTombs.delete(id);
		if (fileHash === dbHash) continue;
		const fileChanged = baseHash === undefined ? true : fileHash !== baseHash;
		const dbChanged = baseHash === undefined ? true : dbHash !== baseHash;
		const entity = (file ?? db) as Entity<unknown>;

		let winner: "file" | "db" | "conflict";
		if (!file) winner = "db";
		else if (!db) winner = "file";
		else if (fileChanged && !dbChanged) winner = "file";
		else if (dbChanged && !fileChanged) winner = "db";
		else if (file.updatedAt && db.updatedAt && file.updatedAt !== db.updatedAt && baseHash === undefined) {
			winner = file.updatedAt > db.updatedAt ? "file" : "db";
		} else winner = "conflict";

		if (winner === "conflict") {
			if (!force) {
				conflicts.push({ kind: entity.kind, key: entity.key, reason: "changed on both sides since last sync" });
				continue;
			}
			winner = direction === "pull" ? "db" : "file";
		}
		// Apply only in the requested direction; the older side is never written back over the newer one.
		if (winner === "file" && pushes && file) toDb.set(id, file);
		if (winner === "db" && pulls && db) merged.set(id, db);
	}

	for (const id of merged.keys()) mergedTombs.delete(id);
	const file = rebuild(merged, mergedTombs.values());
	const finalDb = new Map(dbMap);
	for (const [id, entity] of toDb) finalDb.set(id, entity);
	for (const id of toDbTombs.keys()) finalDb.delete(id);
	const hashes: Record<string, string> = {};
	for (const [id, entity] of entities(file)) {
		const dbEntity = finalDb.get(id);
		if (dbEntity && hashJson(dbEntity.value) === hashJson(entity.value)) hashes[id] = hashJson(entity.value);
	}
	const fileEntities = entities(file);
	const changedToFile = [...fileEntities.entries()].filter(([id, entity]) => hashJson(fileMap.get(id)?.value ?? null) !== hashJson(entity.value)).length;
	const removedFromFile = [...fileMap.keys()].filter((id) => !fileEntities.has(id)).length;
	return {
		toDb: rebuild(toDb, toDbTombs.values()),
		file,
		conflicts,
		changes: { toDb: toDb.size + toDbTombs.size, toFile: changedToFile + removedFromFile },
		state: { version: 1, hashes: Object.fromEntries(Object.entries(hashes).sort(([a], [b]) => a.localeCompare(b))) },
	};
}
