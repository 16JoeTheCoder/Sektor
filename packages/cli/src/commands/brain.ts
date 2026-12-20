/**
 * `sektor brain sync [--direction push|pull|both] [--db <path> | --url <siteUrl>] [--dir .cms-brain] [--force]`
 * Deterministic, conflict-safe sync between `.cms-brain/*.json` and a Sektor database
 * (local SQLite file, or a deployed site via authenticated plugin routes).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { canonicalJson, errorMessage } from "@sektor/core";
import { SektorRepository } from "@sektor/plugin";
import {
	BRAIN_FILES,
	BrainSnapshotSchema,
	BrainSyncStateSchema,
	exportBrain,
	importBrain,
	planBrainSync,
	serialiseBrainFiles,
	type BrainSnapshot,
	type BrainSyncState,
	type SyncConflict,
	type SyncDirection,
} from "@sektor/plugin/brain";
import { z } from "zod";

import { importTs } from "../lib/load.js";

export interface BrainSyncOptions {
	root: string;
	dir?: string;
	direction: SyncDirection;
	db?: string;
	url?: string;
	token?: string;
	force?: boolean;
}

export interface BrainSyncReport {
	ok: boolean;
	direction: SyncDirection;
	target: string;
	changes: { toDb: number; toFile: number };
	filesWritten: string[];
	conflicts: SyncConflict[];
	errors: string[];
}

interface BrainTarget {
	label: string;
	read(): Promise<BrainSnapshot>;
	write(snapshot: BrainSnapshot): Promise<void>;
	close(): void;
}

function readJson(path: string, fallback: unknown): unknown {
	if (!existsSync(path)) return fallback;
	return JSON.parse(readFileSync(path, "utf8"));
}

export function readBrainDir(dir: string): { snapshot: BrainSnapshot; state: BrainSyncState | undefined } {
	const snapshot = BrainSnapshotSchema.parse({
		decisions: readJson(join(dir, BRAIN_FILES.decisions), []),
		playbooks: readJson(join(dir, BRAIN_FILES.playbooks), []),
		blueprints: readJson(join(dir, BRAIN_FILES.blueprints), []),
		facts: readJson(join(dir, BRAIN_FILES.facts), {}),
		tombstones: readJson(join(dir, BRAIN_FILES.tombstones), []),
	});
	const rawState = readJson(join(dir, BRAIN_FILES.state), undefined);
	return { snapshot, state: rawState === undefined ? undefined : BrainSyncStateSchema.parse(rawState) };
}

/** Write canonical files; returns the names whose bytes changed. */
export function writeBrainDir(dir: string, snapshot: BrainSnapshot, state: BrainSyncState): string[] {
	mkdirSync(dir, { recursive: true });
	const bodies = serialiseBrainFiles(snapshot);
	const outputs: Array<[string, string]> = [
		[BRAIN_FILES.decisions, bodies.decisions],
		[BRAIN_FILES.playbooks, bodies.playbooks],
		[BRAIN_FILES.blueprints, bodies.blueprints],
		[BRAIN_FILES.facts, bodies.facts],
		[BRAIN_FILES.state, `${canonicalJson(state, 2)}\n`],
	];
	// Tombstones only materialise once something was deleted (keeps fresh brains to the 4 core files + state).
	if (snapshot.tombstones.length > 0 || existsSync(join(dir, BRAIN_FILES.tombstones))) outputs.push([BRAIN_FILES.tombstones, bodies.tombstones]);
	const written: string[] = [];
	for (const [name, body] of outputs) {
		const path = join(dir, name);
		if (existsSync(path) && readFileSync(path, "utf8") === body) continue;
		writeFileSync(path, body);
		written.push(name);
	}
	return written;
}

async function localTarget(path: string): Promise<BrainTarget> {
	// Lazy: node:sqlite is only loaded for local brain sync.
	const { openNodeSqlite } = await import("@sektor/plugin/sql/node");
	const handle = openNodeSqlite(path);
	const repo = new SektorRepository(handle.driver);
	return {
		label: `sqlite:${path}`,
		read: () => exportBrain(repo),
		write: (snapshot) => importBrain(repo, snapshot),
		close: () => handle.close(),
	};
}

const Envelope = z.union([
	z.object({ success: z.literal(true), data: z.unknown() }),
	z.object({ success: z.literal(false), error: z.object({ message: z.string() }).passthrough() }),
]);

async function callRoute(url: string, token: string, route: string, body: unknown): Promise<Record<string, unknown>> {
	const response = await fetch(new URL(`/_emdash/api/plugins/sektor/${route}`, url), {
		method: "POST",
		headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-emdash-request": "1" },
		body: JSON.stringify(body),
	});
	const raw: unknown = await response.json();
	const envelope = Envelope.safeParse(raw);
	const data = envelope.success ? (envelope.data.success ? envelope.data.data : undefined) : raw;
	if (!response.ok || (envelope.success && !envelope.data.success)) {
		const message = envelope.success && !envelope.data.success ? envelope.data.error.message : `HTTP ${response.status}`;
		throw new Error(`${route} failed: ${message}`);
	}
	if (data === null || typeof data !== "object") throw new Error(`${route} returned no JSON object`);
	const record = data as Record<string, unknown>;
	if (record.ok === false) throw new Error(`${route} rejected: ${String(record.message ?? record.code)}`);
	return record;
}

function remoteTarget(url: string, token: string): BrainTarget {
	return {
		label: url,
		read: async () => BrainSnapshotSchema.parse((await callRoute(url, token, "brain_export", {})).snapshot),
		write: async (snapshot) => {
			await callRoute(url, token, "brain_import", { snapshot });
		},
		close: () => undefined,
	};
}

export async function validateFactsRecord(root: string, factsRecord: Record<string, unknown>): Promise<string[]> {
	const schemaPath = join(root, "src", "facts.schema.ts");
	if (!existsSync(schemaPath)) return [];
	const module = await importTs(schemaPath);
	const facts = module.facts as { validateFact?: (key: string, value: unknown) => { ok: boolean; message?: string } } | undefined;
	if (!facts || typeof facts.validateFact !== "function") return ["src/facts.schema.ts must export `facts` from defineFactsSchema()"];
	const errors: string[] = [];
	for (const [key, value] of Object.entries(factsRecord)) {
		const result = facts.validateFact(key, value);
		if (!result.ok) errors.push(`fact ${key}: ${result.message ?? "invalid"}`);
	}
	return errors;
}

async function validateFacts(root: string, snapshot: BrainSnapshot): Promise<string[]> {
	return validateFactsRecord(root, snapshot.facts);
}

export async function runBrainSync(options: BrainSyncOptions): Promise<BrainSyncReport> {
	const root = resolve(options.root);
	const dir = resolve(root, options.dir ?? ".cms-brain");
	const report: BrainSyncReport = { ok: false, direction: options.direction, target: "", changes: { toDb: 0, toFile: 0 }, filesWritten: [], conflicts: [], errors: [] };
	let target: BrainTarget;
	if (options.url) {
		const token = options.token ?? process.env.SEKTOR_TOKEN;
		if (!token) {
			report.errors.push("Remote sync needs an API token: set SEKTOR_TOKEN or pass --token");
			return report;
		}
		target = remoteTarget(options.url, token);
	} else {
		const dbPath = resolve(root, options.db ?? ".data/sektor.db");
		if (!options.db && !existsSync(dbPath)) {
			report.errors.push(`No database at ${dbPath}; pass --db <path> or --url <siteUrl>`);
			return report;
		}
		target = await localTarget(dbPath);
	}
	report.target = target.label;
	try {
		const { snapshot: fileSnapshot, state } = readBrainDir(dir);
		const dbSnapshot = await target.read();
		const plan = planBrainSync(options.direction, fileSnapshot, dbSnapshot, state, options.force ?? false);
		report.changes = plan.changes;
		report.conflicts = plan.conflicts;
		if (plan.conflicts.length > 0) {
			report.errors.push(`${plan.conflicts.length} conflict(s); nothing was written (re-run with --force to let the ${options.direction === "pull" ? "database" : "files"} win)`);
			return report;
		}
		const factErrors = await validateFacts(root, plan.toDb);
		if (factErrors.length > 0) {
			report.errors.push(...factErrors);
			return report;
		}
		if (plan.changes.toDb > 0) await target.write(plan.toDb);
		report.filesWritten = writeBrainDir(dir, plan.file, plan.state);
		report.ok = true;
		return report;
	} catch (error) {
		report.errors.push(errorMessage(error));
		return report;
	} finally {
		target.close();
	}
}

export function formatBrainReport(report: BrainSyncReport): string {
	const lines = [`brain sync (${report.direction}) ⇄ ${report.target || "?"}`, `changes: ${report.changes.toDb} -> db, ${report.changes.toFile} -> files`];
	if (report.filesWritten.length > 0) lines.push(`wrote: ${report.filesWritten.join(", ")}`);
	for (const conflict of report.conflicts) lines.push(`CONFLICT ${conflict.kind} ${conflict.key}: ${conflict.reason}`);
	for (const error of report.errors) lines.push(`error: ${error}`);
	lines.push(report.ok ? "brain sync: OK" : "brain sync: FAILED");
	return lines.join("\n");
}
