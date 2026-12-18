/**
 * Typed repository over the Sektor tables. All SQL is parameterised; JSON columns are
 * validated with Zod on the way out so corrupted rows surface as explicit errors.
 */
import {
	BlueprintDefinitionSchema,
	PageSeoSchema,
	Rfc6902OpSchema,
	SectionSchema,
	canonicalJson,
	createId,
	errorMessage,
	type BanditVariant,
	type BlastRadiusDecision,
	type BlastRadiusLimits,
	type BlastRadiusReservation,
	type BlueprintDefinition,
	type FactRef,
	type FactValue,
	type LockAdapter,
	type LockLease,
	type PageSeo,
	type RepairPacket,
	type Rfc6902Op,
	type Section,
} from "@sektor/core";
import { z } from "zod";

import type { SqlDriver } from "./driver.js";
import { migrateSektorSchema, type MigrationLogger, type MigrationOutcome } from "./schema.js";

export type MemoryKind = "decision" | "episode" | "playbook";

export interface DecisionRow {
	id: string;
	scopeSlug: string;
	sectionType: string | null;
	ruleKey: string;
	content: string;
	pinned: boolean;
	source: string;
	updatedAt: string;
}

export interface EpisodeRow {
	id: string;
	scopeSlug: string;
	sectionId: string | null;
	summary: string;
	outcome: string;
	createdAt: string;
	compacted: boolean;
}

export const PlaybookStepsSchema = z.array(z.string().min(1).max(500)).min(1).max(40);

export interface PlaybookRow {
	id: string;
	slug: string;
	title: string;
	steps: string[];
	updatedAt: string;
}

export interface MemoryHit {
	kind: MemoryKind;
	id: string;
	scopeSlug: string;
	text: string;
	rank: number;
}

export interface MediaIndexRow {
	mediaId: string;
	r2Key: string | null;
	url: string;
	width: number | null;
	height: number | null;
	aspectRatio: string | null;
	focalX: number | null;
	focalY: number | null;
	dominantHex: string | null;
	tone: "light" | "dark" | "neutral" | null;
	alt: string | null;
	tags: string[];
	updatedAt: string;
}

export interface AuditRow {
	id: string;
	origin: string;
	principalId: string;
	toolName: string;
	argKeys: string[];
	targetRef: string | null;
	status: "ok" | "rejected" | "error";
	bytesIn: number;
	bytesOut: number;
	createdAt: string;
}

// ------------------------------------------------------------ Pass 2 rows ----
export interface SlugIndexRow {
	collection: string;
	slug: string;
	entryId: string;
	status: string;
	updatedAt: string;
	title: string;
	description: string | null;
}

export type TombstoneKind = "decision" | "playbook" | "blueprint";

export interface TombstoneRow {
	kind: TombstoneKind;
	key: string;
	deletedAt: string;
}

export function splitDecisionKey(key: string): [string, string] {
	const index = key.indexOf("::");
	return index < 0 ? ["*", key] : [key.slice(0, index), key.slice(index + 2)];
}

export interface BranchRow {
	slug: string;
	/** `<collection>/<slug>` -> `_rev` of main when the entry was first branched. */
	baseRevMap: Record<string, string>;
	description: string;
	createdBy: string;
	status: "active" | "merged" | "discarded";
	createdAt: string;
	updatedAt: string;
}

const BranchBaseSchema = z.object({ title: z.string(), seo: PageSeoSchema, sections: z.array(SectionSchema) }).strict();
const BranchTokensSchema = z.object({ title: z.string() }).catchall(z.string());

export interface BranchEntryRow {
	branchSlug: string;
	collection: string;
	entrySlug: string;
	/** Main's document (title/seo/sections) at branch time: the 3-way merge base. */
	base: { title: string; seo: PageSeo; sections: Section[] };
	sections: Section[];
	seo: PageSeo;
	/** Branch-level scalar overlays (title + theme token overrides). */
	tokens: { title: string } & Record<string, string>;
	updatedAt: string;
}

export interface SentinelEventRow {
	id: string;
	signatureHash: string;
	kind: string;
	route: string;
	sectionId: string | null;
	sectionType: string | null;
	metricValue: number | null;
	stackDigest: string;
	createdAt: string;
}

export interface RepairPacketRow {
	id: string;
	signatureHash: string;
	severity: RepairPacket["severity"];
	status: "open" | "in_progress" | "resolved" | "ignored";
	occurrences: number;
	packet: RepairPacket;
	prUrl: string | null;
	firstSeenAt: string;
	lastSeenAt: string;
}

export interface SnapshotRow {
	id: string;
	seq: number;
	commitId: string;
	sessionId: string;
	parentSnapshotId: string | null;
	branchSlug: string | null;
	origin: string;
	principalId: string;
	toolName: string;
	targetRef: string;
	forwardOps: Rfc6902Op[];
	reverseOps: Rfc6902Op[];
	afterHash: string;
	bytesIn: number;
	bytesOut: number;
	estTokensSaved: number;
	latencyMs: number;
	policyScore: number | null;
	createdAt: string;
}

export interface SessionSummary {
	sessionId: string;
	commits: number;
	pages: number;
	bytesIn: number;
	estTokensSaved: number;
	firstAt: string;
	lastAt: string;
}

export const BanditVariantSchema = z
	.object({ id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/), label: z.string().min(1).max(60), ops: z.array(Rfc6902OpSchema).max(16) })
	.strict();

export interface ExperimentRow {
	id: string;
	pageSlug: string;
	sectionId: string;
	status: "draft" | "running" | "concluded";
	variants: BanditVariant[];
	weights: Record<string, number>;
	winnerVariantId: string | null;
	minSamples: number;
	winThreshold: number;
	autoPromote: boolean;
	updatedAt: string;
}

export interface BanditStatRow {
	experimentId: string;
	variantId: string;
	impressions: number;
	conversions: number;
	scroll75Hits: number;
}

export interface ProposalRow {
	id: string;
	operator: string;
	kind: string;
	targetRef: string;
	payload: Record<string, unknown>;
	status: string;
	createdAt: string;
}

const FactValueSchema = z.union([z.string(), z.number(), z.boolean()]);
const StringArraySchema = z.array(z.string());

function str(value: unknown): string {
	if (typeof value !== "string") throw new Error(`Expected string column, got ${typeof value}`);
	return value;
}
function strOrNull(value: unknown): string | null {
	return value === null || value === undefined ? null : str(value);
}
function numOrNull(value: unknown): number | null {
	if (value === null || value === undefined) return null;
	const n = Number(value);
	if (!Number.isFinite(n)) throw new Error(`Expected numeric column, got ${String(value)}`);
	return n;
}

/** Turn free text into a safe FTS5 query: quoted prefix terms OR-ed together. */
export function toFtsQuery(text: string): string | undefined {
	const terms = (text.toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu) ?? []).slice(0, 12);
	if (terms.length === 0) return undefined;
	return [...new Set(terms)].map((term) => `"${term.replace(/"/g, "")}"*`).join(" OR ");
}

export interface MigrationGate {
	promise?: Promise<MigrationOutcome> | undefined;
}

export class SektorRepository {
	private ftsMode: MigrationOutcome["fts"] | undefined;
	private readonly gate: MigrationGate;

	constructor(
		readonly driver: SqlDriver,
		private readonly now: () => Date = () => new Date(),
		private readonly log?: MigrationLogger,
		gate?: MigrationGate,
	) {
		this.gate = gate ?? {};
	}

	/**
	 * Lazily runs bootstrap migrations once per gate (share one gate per isolate so
	 * per-request drivers do not re-run DDL); a failed bootstrap is retried next call.
	 */
	async init(): Promise<MigrationOutcome> {
		if (!this.gate.promise) {
			this.gate.promise = migrateSektorSchema(this.driver, this.log).catch((error: unknown) => {
				this.gate.promise = undefined;
				throw error;
			});
		}
		const outcome = await this.gate.promise;
		this.ftsMode = outcome.fts;
		return outcome;
	}

	get searchMode(): MigrationOutcome["fts"] | undefined {
		return this.ftsMode;
	}

	private iso(): string {
		return this.now().toISOString();
	}

	// ------------------------------------------------------------------ meta ----
	async getMeta(key: string): Promise<string | undefined> {
		await this.init();
		const rows = await this.driver.all(`SELECT value FROM sektor_meta WHERE key = ?`, [key]);
		const first = rows[0];
		return first ? str(first.value) : undefined;
	}

	async setMeta(key: string, value: string): Promise<void> {
		await this.init();
		await this.driver.run(`INSERT INTO sektor_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [key, value]);
	}

	// ---------------------------------------------------------------- memory ----
	async upsertDecision(input: {
		scopeSlug: string;
		sectionType?: string | null;
		ruleKey: string;
		content: string;
		pinned?: boolean;
		source: string;
		updatedAt?: string;
		id?: string;
	}): Promise<DecisionRow> {
		await this.init();
		const row: DecisionRow = {
			id: input.id ?? createId("dec"),
			scopeSlug: input.scopeSlug,
			sectionType: input.sectionType ?? null,
			ruleKey: input.ruleKey,
			content: input.content,
			pinned: input.pinned ?? false,
			source: input.source,
			updatedAt: input.updatedAt ?? this.iso(),
		};
		await this.clearTombstone("decision", `${row.scopeSlug}::${row.ruleKey}`);
		await this.driver.run(
			`INSERT INTO sektor_memory_decisions (id, scope_slug, section_type, rule_key, content, pinned, source, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(scope_slug, rule_key) DO UPDATE SET section_type = excluded.section_type, content = excluded.content,
			   pinned = excluded.pinned, source = excluded.source, updated_at = excluded.updated_at`,
			[row.id, row.scopeSlug, row.sectionType, row.ruleKey, row.content, row.pinned ? 1 : 0, row.source, row.updatedAt],
		);
		const stored = await this.driver.all(
			`SELECT * FROM sektor_memory_decisions WHERE scope_slug = ? AND rule_key = ?`,
			[row.scopeSlug, row.ruleKey],
		);
		const first = stored[0];
		if (!first) throw new Error(`Decision ${row.ruleKey} was not persisted`);
		return this.mapDecision(first);
	}

	async listDecisions(scopeSlug?: string): Promise<DecisionRow[]> {
		await this.init();
		const rows = scopeSlug
			? await this.driver.all(
					`SELECT * FROM sektor_memory_decisions WHERE scope_slug IN (?, '*') ORDER BY pinned DESC, rule_key`,
					[scopeSlug],
				)
			: await this.driver.all(`SELECT * FROM sektor_memory_decisions ORDER BY scope_slug, rule_key`);
		return rows.map((row) => this.mapDecision(row));
	}

	private mapDecision(row: Record<string, unknown>): DecisionRow {
		return {
			id: str(row.id),
			scopeSlug: str(row.scope_slug),
			sectionType: strOrNull(row.section_type),
			ruleKey: str(row.rule_key),
			content: str(row.content),
			pinned: Number(row.pinned) === 1,
			source: str(row.source),
			updatedAt: str(row.updated_at),
		};
	}

	async addEpisode(input: {
		scopeSlug: string;
		sectionId?: string | null;
		summary: string;
		outcome: string;
		createdAt?: string;
		compacted?: boolean;
	}): Promise<EpisodeRow> {
		await this.init();
		const row: EpisodeRow = {
			id: createId("ep"),
			scopeSlug: input.scopeSlug,
			sectionId: input.sectionId ?? null,
			summary: input.summary.slice(0, 500),
			outcome: input.outcome.slice(0, 200),
			createdAt: input.createdAt ?? this.iso(),
			compacted: input.compacted ?? false,
		};
		await this.driver.run(
			`INSERT INTO sektor_memory_episodes (id, scope_slug, section_id, summary, outcome, created_at, compacted) VALUES (?, ?, ?, ?, ?, ?, ?)`,
			[row.id, row.scopeSlug, row.sectionId, row.summary, row.outcome, row.createdAt, row.compacted ? 1 : 0],
		);
		return row;
	}

	async listEpisodes(scopeSlug?: string, options: { includeCompacted?: boolean } = {}): Promise<EpisodeRow[]> {
		await this.init();
		const clauses: string[] = [];
		const params: string[] = [];
		if (scopeSlug) {
			clauses.push("scope_slug = ?");
			params.push(scopeSlug);
		}
		if (!options.includeCompacted) clauses.push("compacted = 0");
		const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
		const rows = await this.driver.all(`SELECT * FROM sektor_memory_episodes ${where} ORDER BY created_at, id`, params);
		return rows.map((row) => ({
			id: str(row.id),
			scopeSlug: str(row.scope_slug),
			sectionId: strOrNull(row.section_id),
			summary: str(row.summary),
			outcome: str(row.outcome),
			createdAt: str(row.created_at),
			compacted: Number(row.compacted) === 1,
		}));
	}

	async deleteEpisodes(ids: readonly string[]): Promise<number> {
		await this.init();
		let changes = 0;
		for (const id of ids) changes += (await this.driver.run(`DELETE FROM sektor_memory_episodes WHERE id = ?`, [id])).changes;
		return changes;
	}

	async upsertPlaybook(input: { slug: string; title: string; steps: string[]; updatedAt?: string }): Promise<PlaybookRow> {
		await this.init();
		const steps = PlaybookStepsSchema.parse(input.steps);
		const updatedAt = input.updatedAt ?? this.iso();
		await this.clearTombstone("playbook", input.slug);
		await this.driver.run(
			`INSERT INTO sektor_memory_playbooks (id, slug, title, steps_json, updated_at) VALUES (?, ?, ?, ?, ?)
			 ON CONFLICT(slug) DO UPDATE SET title = excluded.title, steps_json = excluded.steps_json, updated_at = excluded.updated_at`,
			[createId("pb"), input.slug, input.title, JSON.stringify(steps), updatedAt],
		);
		const rows = await this.driver.all(`SELECT * FROM sektor_memory_playbooks WHERE slug = ?`, [input.slug]);
		const first = rows[0];
		if (!first) throw new Error(`Playbook ${input.slug} was not persisted`);
		return this.mapPlaybook(first);
	}

	async listPlaybooks(): Promise<PlaybookRow[]> {
		await this.init();
		const rows = await this.driver.all(`SELECT * FROM sektor_memory_playbooks ORDER BY slug`);
		return rows.map((row) => this.mapPlaybook(row));
	}

	private mapPlaybook(row: Record<string, unknown>): PlaybookRow {
		return {
			id: str(row.id),
			slug: str(row.slug),
			title: str(row.title),
			steps: PlaybookStepsSchema.parse(JSON.parse(str(row.steps_json))),
			updatedAt: str(row.updated_at),
		};
	}

	/** Ranked memory search (FTS5 bm25, or LIKE fallback) scoped to a slug + global rows. */
	async searchMemory(query: string, options: { scopeSlug?: string; limit?: number; kinds?: MemoryKind[] } = {}): Promise<MemoryHit[]> {
		const outcome = await this.init();
		const limit = Math.min(Math.max(options.limit ?? 8, 1), 50);
		const kinds = options.kinds ?? ["decision", "episode", "playbook"];
		const kindList = kinds.map(() => "?").join(", ");
		if (outcome.fts === "fts5") {
			const fts = toFtsQuery(query);
			if (!fts) return [];
			const params: Array<string | number> = [fts, ...kinds];
			let scopeClause = "";
			if (options.scopeSlug) {
				scopeClause = "AND scope_slug IN (?, '*')";
				params.push(options.scopeSlug);
			}
			params.push(limit);
			const rows = await this.driver.all(
				`SELECT kind, ref_id, scope_slug, body, bm25(sektor_memory_fts) AS rank FROM sektor_memory_fts
				 WHERE sektor_memory_fts MATCH ? AND kind IN (${kindList}) ${scopeClause}
				 ORDER BY rank, ref_id LIMIT ?`,
				params,
			);
			return rows.map((row) => ({
				kind: str(row.kind) as MemoryKind,
				id: str(row.ref_id),
				scopeSlug: str(row.scope_slug),
				text: str(row.body).slice(0, 280),
				rank: Number(row.rank),
			}));
		}
		// LIKE fallback: score = number of matched terms.
		const terms = (query.toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu) ?? []).slice(0, 8);
		if (terms.length === 0) return [];
		const hits: MemoryHit[] = [];
		const scopeOk = (scope: string) => !options.scopeSlug || scope === options.scopeSlug || scope === "*";
		const score = (text: string) => terms.filter((term) => text.toLowerCase().includes(term)).length;
		if (kinds.includes("decision")) {
			for (const row of await this.listDecisions()) {
				const text = `${row.ruleKey} ${row.sectionType ?? ""} ${row.content}`;
				const s = score(text);
				if (s > 0 && scopeOk(row.scopeSlug)) hits.push({ kind: "decision", id: row.id, scopeSlug: row.scopeSlug, text: text.slice(0, 280), rank: -s });
			}
		}
		if (kinds.includes("episode")) {
			for (const row of await this.listEpisodes(undefined, { includeCompacted: true })) {
				const text = `${row.summary} ${row.outcome}`;
				const s = score(text);
				if (s > 0 && scopeOk(row.scopeSlug)) hits.push({ kind: "episode", id: row.id, scopeSlug: row.scopeSlug, text: text.slice(0, 280), rank: -s });
			}
		}
		if (kinds.includes("playbook")) {
			for (const row of await this.listPlaybooks()) {
				const text = `${row.slug} ${row.title} ${row.steps.join(" ")}`;
				const s = score(text);
				if (s > 0) hits.push({ kind: "playbook", id: row.id, scopeSlug: "*", text: text.slice(0, 280), rank: -s });
			}
		}
		return hits.sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id)).slice(0, limit);
	}

	// ----------------------------------------------------------------- facts ----
	async getFacts(): Promise<Record<string, FactValue>> {
		await this.init();
		const rows = await this.driver.all(`SELECT fact_key, value_json FROM sektor_facts ORDER BY fact_key`);
		const out: Record<string, FactValue> = {};
		for (const row of rows) out[str(row.fact_key)] = FactValueSchema.parse(JSON.parse(str(row.value_json)));
		return out;
	}

	async getFactsWithMeta(): Promise<Array<{ key: string; value: FactValue; updatedAt: string; updatedBy: string | null }>> {
		await this.init();
		const rows = await this.driver.all(`SELECT * FROM sektor_facts ORDER BY fact_key`);
		return rows.map((row) => ({
			key: str(row.fact_key),
			value: FactValueSchema.parse(JSON.parse(str(row.value_json))),
			updatedAt: str(row.updated_at),
			updatedBy: strOrNull(row.updated_by),
		}));
	}

	async setFact(key: string, value: FactValue, updatedBy: string | null, updatedAt?: string): Promise<{ previous: FactValue | undefined }> {
		await this.init();
		const existing = await this.driver.all(`SELECT value_json FROM sektor_facts WHERE fact_key = ?`, [key]);
		const prevRow = existing[0];
		const previous = prevRow ? FactValueSchema.parse(JSON.parse(str(prevRow.value_json))) : undefined;
		await this.driver.run(
			`INSERT INTO sektor_facts (fact_key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?)
			 ON CONFLICT(fact_key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
			[key, JSON.stringify(value), updatedAt ?? this.iso(), updatedBy],
		);
		return { previous };
	}

	async replaceFactRefs(collection: string, entryId: string, refs: readonly FactRef[]): Promise<void> {
		await this.init();
		await this.driver.run(`DELETE FROM sektor_facts_refs WHERE collection = ? AND entry_id = ?`, [collection, entryId]);
		const at = this.iso();
		for (const ref of refs) {
			await this.driver.run(
				`INSERT OR REPLACE INTO sektor_facts_refs (fact_key, collection, entry_id, slug, section_id, prop_path, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
				[ref.factKey, ref.collection, ref.entryId, ref.slug, ref.sectionId, ref.propPath, at],
			);
		}
	}

	async listFactRefs(factKey?: string): Promise<FactRef[]> {
		await this.init();
		const rows = factKey
			? await this.driver.all(`SELECT * FROM sektor_facts_refs WHERE fact_key = ? ORDER BY slug, section_id, prop_path`, [factKey])
			: await this.driver.all(`SELECT * FROM sektor_facts_refs ORDER BY fact_key, slug, section_id, prop_path`);
		return rows.map((row) => ({
			factKey: str(row.fact_key),
			collection: str(row.collection),
			entryId: str(row.entry_id),
			slug: str(row.slug),
			sectionId: str(row.section_id),
			propPath: str(row.prop_path),
		}));
	}

	async deleteFactRefsForEntry(collection: string, entryId: string): Promise<void> {
		await this.init();
		await this.driver.run(`DELETE FROM sektor_facts_refs WHERE collection = ? AND entry_id = ?`, [collection, entryId]);
	}

	// ----------------------------------------------------------------- media ----
	async upsertMedia(row: MediaIndexRow): Promise<void> {
		await this.init();
		await this.driver.run(
			`INSERT INTO sektor_media_index (media_id, r2_key, url, width, height, aspect_ratio, focal_x, focal_y, dominant_hex, tone, alt, tags_json, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(media_id) DO UPDATE SET r2_key = excluded.r2_key, url = excluded.url, width = excluded.width, height = excluded.height,
			   aspect_ratio = excluded.aspect_ratio, focal_x = excluded.focal_x, focal_y = excluded.focal_y, dominant_hex = excluded.dominant_hex,
			   tone = excluded.tone, alt = excluded.alt, tags_json = excluded.tags_json, updated_at = excluded.updated_at`,
			[
				row.mediaId,
				row.r2Key,
				row.url,
				row.width,
				row.height,
				row.aspectRatio,
				row.focalX,
				row.focalY,
				row.dominantHex,
				row.tone,
				row.alt,
				JSON.stringify([...row.tags].sort()),
				row.updatedAt,
			],
		);
	}

	async queryMedia(filter: { aspectRatio?: string; tone?: string; tags?: readonly string[]; limit?: number }): Promise<MediaIndexRow[]> {
		await this.init();
		const clauses: string[] = [];
		const params: Array<string | number> = [];
		if (filter.aspectRatio) {
			clauses.push("aspect_ratio = ?");
			params.push(filter.aspectRatio);
		}
		if (filter.tone) {
			clauses.push("tone = ?");
			params.push(filter.tone);
		}
		const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
		const rows = await this.driver.all(`SELECT * FROM sektor_media_index ${where} ORDER BY updated_at DESC, media_id`, params);
		const wanted = (filter.tags ?? []).map((tag) => tag.toLowerCase());
		const limit = Math.min(Math.max(filter.limit ?? 12, 1), 50);
		return rows
			.map((row) => this.mapMedia(row))
			.filter((row) => wanted.every((tag) => row.tags.includes(tag)))
			.slice(0, limit);
	}

	private mapMedia(row: Record<string, unknown>): MediaIndexRow {
		const tone = strOrNull(row.tone);
		return {
			mediaId: str(row.media_id),
			r2Key: strOrNull(row.r2_key),
			url: str(row.url),
			width: numOrNull(row.width),
			height: numOrNull(row.height),
			aspectRatio: strOrNull(row.aspect_ratio),
			focalX: numOrNull(row.focal_x),
			focalY: numOrNull(row.focal_y),
			dominantHex: strOrNull(row.dominant_hex),
			tone: tone === "light" || tone === "dark" || tone === "neutral" ? tone : null,
			alt: strOrNull(row.alt),
			tags: StringArraySchema.parse(JSON.parse(str(row.tags_json))),
			updatedAt: str(row.updated_at),
		};
	}

	// ------------------------------------------------------------ blueprints ----
	async upsertBlueprint(blueprint: BlueprintDefinition, updatedAt?: string): Promise<void> {
		await this.init();
		const parsed = BlueprintDefinitionSchema.parse(blueprint);
		await this.clearTombstone("blueprint", parsed.slug);
		await this.driver.run(
			`INSERT INTO sektor_blueprints (slug, title, description, slots_schema_json, template_sections_json, updated_at) VALUES (?, ?, ?, ?, ?, ?)
			 ON CONFLICT(slug) DO UPDATE SET title = excluded.title, description = excluded.description,
			   slots_schema_json = excluded.slots_schema_json, template_sections_json = excluded.template_sections_json, updated_at = excluded.updated_at`,
			[
				parsed.slug,
				parsed.title,
				parsed.description,
				canonicalJson(parsed.slots),
				canonicalJson({ seo: parsed.seo, sections: parsed.sections }),
				updatedAt ?? this.iso(),
			],
		);
	}

	async listBlueprints(): Promise<Array<BlueprintDefinition & { updatedAt: string }>> {
		await this.init();
		const rows = await this.driver.all(`SELECT * FROM sektor_blueprints ORDER BY slug`);
		return rows.map((row) => {
			const template = z
				.object({ seo: z.record(z.string(), z.string()), sections: z.array(z.unknown()) })
				.parse(JSON.parse(str(row.template_sections_json)));
			const blueprint = BlueprintDefinitionSchema.parse({
				slug: str(row.slug),
				title: str(row.title),
				description: str(row.description),
				slots: JSON.parse(str(row.slots_schema_json)),
				seo: template.seo,
				sections: template.sections,
			});
			return { ...blueprint, updatedAt: str(row.updated_at) };
		});
	}

	async getBlueprint(slug: string): Promise<BlueprintDefinition | undefined> {
		return (await this.listBlueprints()).find((blueprint) => blueprint.slug === slug);
	}

	// ----------------------------------------------------------------- audit ----
	async logAudit(entry: Omit<AuditRow, "id" | "createdAt">): Promise<void> {
		await this.init();
		await this.driver.run(
			`INSERT INTO sektor_audit_log (id, origin, principal_id, tool_name, arg_keys_json, target_ref, status, bytes_in, bytes_out, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			[
				createId("aud"),
				entry.origin,
				entry.principalId,
				entry.toolName,
				JSON.stringify([...entry.argKeys].sort()),
				entry.targetRef,
				entry.status,
				entry.bytesIn,
				entry.bytesOut,
				this.iso(),
			],
		);
	}

	async listAudit(limit = 50): Promise<AuditRow[]> {
		await this.init();
		const rows = await this.driver.all(`SELECT * FROM sektor_audit_log ORDER BY created_at DESC, id DESC LIMIT ?`, [
			Math.min(Math.max(limit, 1), 500),
		]);
		return rows.map((row) => {
			const status = str(row.status);
			return {
				id: str(row.id),
				origin: str(row.origin),
				principalId: str(row.principal_id),
				toolName: str(row.tool_name),
				argKeys: StringArraySchema.parse(JSON.parse(str(row.arg_keys_json))),
				targetRef: strOrNull(row.target_ref),
				status: status === "ok" || status === "rejected" ? status : "error",
				bytesIn: Number(row.bytes_in),
				bytesOut: Number(row.bytes_out),
				createdAt: str(row.created_at),
			};
		});
	}

	// =========================================================== Pass 2 tables ==

	// ------------------------------------------------------------ slug index ----
	async upsertSlugIndex(row: Omit<SlugIndexRow, "updatedAt"> & { updatedAt?: string }): Promise<void> {
		await this.init();
		// A renamed entry must not keep its old slug row.
		await this.driver.run(`DELETE FROM sektor_slug_index WHERE collection = ? AND entry_id = ? AND slug <> ?`, [row.collection, row.entryId, row.slug]);
		await this.driver.run(
			`INSERT INTO sektor_slug_index (collection, slug, entry_id, status, updated_at, title, description) VALUES (?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(collection, slug) DO UPDATE SET entry_id = excluded.entry_id, status = excluded.status, updated_at = excluded.updated_at,
			   title = excluded.title, description = excluded.description`,
			[row.collection, row.slug, row.entryId, row.status, row.updatedAt ?? this.iso(), row.title, row.description],
		);
	}

	async getSlugIndex(collection: string, slug: string): Promise<SlugIndexRow | undefined> {
		await this.init();
		const rows = await this.driver.all(`SELECT * FROM sektor_slug_index WHERE collection = ? AND slug = ?`, [collection, slug]);
		const first = rows[0];
		return first ? this.mapSlugIndex(first) : undefined;
	}

	async listSlugIndex(options: { collection?: string; status?: string } = {}): Promise<SlugIndexRow[]> {
		await this.init();
		const clauses: string[] = [];
		const params: string[] = [];
		if (options.collection) {
			clauses.push("collection = ?");
			params.push(options.collection);
		}
		if (options.status) {
			clauses.push("status = ?");
			params.push(options.status);
		}
		const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
		const rows = await this.driver.all(`SELECT * FROM sektor_slug_index ${where} ORDER BY collection, slug`, params);
		return rows.map((row) => this.mapSlugIndex(row));
	}

	async deleteSlugIndex(collection: string, slug: string): Promise<void> {
		await this.init();
		await this.driver.run(`DELETE FROM sektor_slug_index WHERE collection = ? AND slug = ?`, [collection, slug]);
	}

	async deleteSlugIndexForEntry(collection: string, entryId: string): Promise<void> {
		await this.init();
		await this.driver.run(`DELETE FROM sektor_slug_index WHERE collection = ? AND entry_id = ?`, [collection, entryId]);
	}

	private mapSlugIndex(row: Record<string, unknown>): SlugIndexRow {
		return {
			collection: str(row.collection),
			slug: str(row.slug),
			entryId: str(row.entry_id),
			status: str(row.status),
			updatedAt: str(row.updated_at),
			title: str(row.title),
			description: strOrNull(row.description),
		};
	}

	// ------------------------------------------------------------ tombstones ----
	async addTombstone(kind: TombstoneKind, key: string, deletedAt: string, deletedBy: string | null): Promise<void> {
		await this.init();
		await this.driver.run(
			`INSERT INTO sektor_brain_tombstones (kind, entity_key, deleted_at, deleted_by) VALUES (?, ?, ?, ?)
			 ON CONFLICT(kind, entity_key) DO UPDATE SET deleted_at = excluded.deleted_at, deleted_by = excluded.deleted_by`,
			[kind, key, deletedAt, deletedBy],
		);
	}

	async clearTombstone(kind: TombstoneKind, key: string): Promise<void> {
		await this.init();
		await this.driver.run(`DELETE FROM sektor_brain_tombstones WHERE kind = ? AND entity_key = ?`, [kind, key]);
	}

	async listTombstones(): Promise<TombstoneRow[]> {
		await this.init();
		const rows = await this.driver.all(`SELECT * FROM sektor_brain_tombstones ORDER BY kind, entity_key`);
		return rows.map((row) => ({ kind: str(row.kind) as TombstoneKind, key: str(row.entity_key), deletedAt: str(row.deleted_at) }));
	}

	async hasTombstone(kind: TombstoneKind, key: string): Promise<boolean> {
		await this.init();
		return (await this.driver.all(`SELECT 1 AS hit FROM sektor_brain_tombstones WHERE kind = ? AND entity_key = ?`, [kind, key])).length > 0;
	}

	/** Delete a memory entity and record a timestamped tombstone (so brain sync never resurrects it). */
	async forget(kind: TombstoneKind, key: string, deletedBy: string | null, deletedAt?: string): Promise<boolean> {
		await this.init();
		let changes = 0;
		if (kind === "decision") {
			const [scope, ruleKey] = splitDecisionKey(key);
			changes = (await this.driver.run(`DELETE FROM sektor_memory_decisions WHERE scope_slug = ? AND rule_key = ?`, [scope, ruleKey])).changes;
		} else if (kind === "playbook") {
			changes = (await this.driver.run(`DELETE FROM sektor_memory_playbooks WHERE slug = ?`, [key])).changes;
		} else {
			changes = (await this.driver.run(`DELETE FROM sektor_blueprints WHERE slug = ?`, [key])).changes;
		}
		await this.addTombstone(kind, key, deletedAt ?? this.iso(), deletedBy);
		return changes > 0;
	}

	// -------------------------------------------------------------- branches ----
	async createBranch(row: Omit<BranchRow, "createdAt" | "updatedAt" | "status">): Promise<BranchRow> {
		await this.init();
		const at = this.iso();
		await this.driver.run(
			`INSERT INTO sektor_branches (slug, base_rev_map_json, description, created_by, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?)`,
			[row.slug, canonicalJson(row.baseRevMap), row.description, row.createdBy, at, at],
		);
		return { ...row, status: "active", createdAt: at, updatedAt: at };
	}

	async getBranch(slug: string): Promise<BranchRow | undefined> {
		await this.init();
		const rows = await this.driver.all(`SELECT * FROM sektor_branches WHERE slug = ?`, [slug]);
		const first = rows[0];
		return first ? this.mapBranch(first) : undefined;
	}

	async listBranches(status?: BranchRow["status"]): Promise<BranchRow[]> {
		await this.init();
		const rows = status
			? await this.driver.all(`SELECT * FROM sektor_branches WHERE status = ? ORDER BY created_at DESC, slug`, [status])
			: await this.driver.all(`SELECT * FROM sektor_branches ORDER BY created_at DESC, slug`);
		return rows.map((row) => this.mapBranch(row));
	}

	async setBranchStatus(slug: string, status: BranchRow["status"], baseRevMap?: Record<string, string>): Promise<void> {
		await this.init();
		if (baseRevMap) {
			await this.driver.run(`UPDATE sektor_branches SET status = ?, base_rev_map_json = ?, updated_at = ? WHERE slug = ?`, [status, canonicalJson(baseRevMap), this.iso(), slug]);
		} else {
			await this.driver.run(`UPDATE sektor_branches SET status = ?, updated_at = ? WHERE slug = ?`, [status, this.iso(), slug]);
		}
	}

	private mapBranch(row: Record<string, unknown>): BranchRow {
		const status = str(row.status);
		return {
			slug: str(row.slug),
			baseRevMap: z.record(z.string(), z.string()).parse(JSON.parse(str(row.base_rev_map_json))),
			description: str(row.description),
			createdBy: str(row.created_by),
			status: status === "merged" || status === "discarded" ? status : "active",
			createdAt: str(row.created_at),
			updatedAt: str(row.updated_at),
		};
	}

	async upsertBranchEntry(row: Omit<BranchEntryRow, "updatedAt">): Promise<void> {
		await this.init();
		await this.driver.run(
			`INSERT INTO sektor_branch_entries (branch_slug, collection, entry_slug, base_sections_json, sections_json, seo_json, tokens_json, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(branch_slug, collection, entry_slug) DO UPDATE SET sections_json = excluded.sections_json, seo_json = excluded.seo_json,
			   tokens_json = excluded.tokens_json, updated_at = excluded.updated_at`,
			[row.branchSlug, row.collection, row.entrySlug, JSON.stringify(row.base), JSON.stringify(row.sections), JSON.stringify(row.seo), JSON.stringify(row.tokens), this.iso()],
		);
	}

	async getBranchEntry(branchSlug: string, collection: string, entrySlug: string): Promise<BranchEntryRow | undefined> {
		await this.init();
		const rows = await this.driver.all(`SELECT * FROM sektor_branch_entries WHERE branch_slug = ? AND collection = ? AND entry_slug = ?`, [branchSlug, collection, entrySlug]);
		const first = rows[0];
		return first ? this.mapBranchEntry(first) : undefined;
	}

	async listBranchEntries(branchSlug: string): Promise<BranchEntryRow[]> {
		await this.init();
		const rows = await this.driver.all(`SELECT * FROM sektor_branch_entries WHERE branch_slug = ? ORDER BY collection, entry_slug`, [branchSlug]);
		return rows.map((row) => this.mapBranchEntry(row));
	}

	async deleteBranchEntries(branchSlug: string): Promise<number> {
		await this.init();
		return (await this.driver.run(`DELETE FROM sektor_branch_entries WHERE branch_slug = ?`, [branchSlug])).changes;
	}

	private mapBranchEntry(row: Record<string, unknown>): BranchEntryRow {
		const base = BranchBaseSchema.parse(JSON.parse(str(row.base_sections_json)));
		return {
			branchSlug: str(row.branch_slug),
			collection: str(row.collection),
			entrySlug: str(row.entry_slug),
			base,
			sections: z.array(SectionSchema).parse(JSON.parse(str(row.sections_json))),
			seo: PageSeoSchema.parse(JSON.parse(str(row.seo_json))),
			tokens: BranchTokensSchema.parse(JSON.parse(str(row.tokens_json))),
			updatedAt: str(row.updated_at),
		};
	}

	// -------------------------------------------------------------- sentinel ----
	async insertSentinelEvent(row: Omit<SentinelEventRow, "id">): Promise<string> {
		await this.init();
		const id = createId("sev");
		await this.driver.run(
			`INSERT INTO sektor_sentinel_events (id, signature_hash, kind, route, section_id, section_type, metric_value, stack_digest, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			[id, row.signatureHash, row.kind, row.route, row.sectionId, row.sectionType, row.metricValue, row.stackDigest, row.createdAt],
		);
		return id;
	}

	async countSentinelEventsSince(signatureHash: string, sinceIso: string): Promise<number> {
		await this.init();
		const rows = await this.driver.all(`SELECT COUNT(*) AS n FROM sektor_sentinel_events WHERE signature_hash = ? AND created_at >= ?`, [signatureHash, sinceIso]);
		return Number(rows[0]?.n ?? 0);
	}

	async listSentinelEvents(options: { kind?: string; sinceIso?: string; limit?: number } = {}): Promise<SentinelEventRow[]> {
		await this.init();
		const clauses: string[] = [];
		const params: Array<string | number> = [];
		if (options.kind) {
			clauses.push("kind = ?");
			params.push(options.kind);
		}
		if (options.sinceIso) {
			clauses.push("created_at >= ?");
			params.push(options.sinceIso);
		}
		const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
		params.push(Math.min(Math.max(options.limit ?? 500, 1), 5000));
		const rows = await this.driver.all(`SELECT * FROM sektor_sentinel_events ${where} ORDER BY created_at DESC, id DESC LIMIT ?`, params);
		return rows.map((row) => ({
			id: str(row.id),
			signatureHash: str(row.signature_hash),
			kind: str(row.kind),
			route: str(row.route),
			sectionId: strOrNull(row.section_id),
			sectionType: strOrNull(row.section_type),
			metricValue: numOrNull(row.metric_value),
			stackDigest: str(row.stack_digest),
			createdAt: str(row.created_at),
		}));
	}

	/** Upsert by signature; occurrences accumulate. A resolved packet re-opens on recurrence (ignored stays ignored). */
	async upsertRepairPacket(input: { packet: RepairPacket; occurrencesDelta: number; at: string }): Promise<RepairPacketRow> {
		await this.init();
		const { packet } = input;
		await this.driver.run(
			`INSERT INTO sektor_repair_packets (id, signature_hash, severity, status, occurrences, packet_json, pr_url, first_seen_at, last_seen_at)
			 VALUES (?, ?, ?, 'open', ?, ?, NULL, ?, ?)
			 ON CONFLICT(signature_hash) DO UPDATE SET occurrences = sektor_repair_packets.occurrences + ?, severity = excluded.severity,
			   packet_json = excluded.packet_json, last_seen_at = excluded.last_seen_at,
			   status = CASE WHEN sektor_repair_packets.status = 'resolved' THEN 'open' ELSE sektor_repair_packets.status END`,
			[packet.id, packet.signatureHash, packet.severity, input.occurrencesDelta, JSON.stringify(packet), input.at, input.at, input.occurrencesDelta],
		);
		const row = await this.getRepairPacketBySignature(packet.signatureHash);
		if (!row) throw new Error(`Repair packet ${packet.id} was not persisted`);
		return row;
	}

	async getRepairPacketBySignature(signatureHash: string): Promise<RepairPacketRow | undefined> {
		await this.init();
		const rows = await this.driver.all(`SELECT * FROM sektor_repair_packets WHERE signature_hash = ?`, [signatureHash]);
		const first = rows[0];
		return first ? this.mapPacket(first) : undefined;
	}

	async getRepairPacket(id: string): Promise<RepairPacketRow | undefined> {
		await this.init();
		const rows = await this.driver.all(`SELECT * FROM sektor_repair_packets WHERE id = ?`, [id]);
		const first = rows[0];
		return first ? this.mapPacket(first) : undefined;
	}

	async listRepairPackets(status?: RepairPacketRow["status"]): Promise<RepairPacketRow[]> {
		await this.init();
		const rows = status
			? await this.driver.all(`SELECT * FROM sektor_repair_packets WHERE status = ? ORDER BY last_seen_at DESC, id`, [status])
			: await this.driver.all(`SELECT * FROM sektor_repair_packets ORDER BY last_seen_at DESC, id`);
		return rows.map((row) => this.mapPacket(row));
	}

	async setRepairPacketStatus(id: string, status: RepairPacketRow["status"], prUrl?: string): Promise<boolean> {
		await this.init();
		const result = prUrl
			? await this.driver.run(`UPDATE sektor_repair_packets SET status = ?, pr_url = ? WHERE id = ?`, [status, prUrl, id])
			: await this.driver.run(`UPDATE sektor_repair_packets SET status = ? WHERE id = ?`, [status, id]);
		return result.changes > 0;
	}

	private mapPacket(row: Record<string, unknown>): RepairPacketRow {
		const status = str(row.status);
		const packet = JSON.parse(str(row.packet_json)) as RepairPacket;
		return {
			id: str(row.id),
			signatureHash: str(row.signature_hash),
			severity: packet.severity,
			status: status === "in_progress" || status === "resolved" || status === "ignored" ? status : "open",
			occurrences: Number(row.occurrences),
			packet: { ...packet, occurrences: Number(row.occurrences) },
			prUrl: strOrNull(row.pr_url),
			firstSeenAt: str(row.first_seen_at),
			lastSeenAt: str(row.last_seen_at),
		};
	}

	// ------------------------------------------------------------- snapshots ----
	async insertSnapshot(row: Omit<SnapshotRow, "seq" | "createdAt"> & { createdAt?: string }): Promise<SnapshotRow> {
		await this.init();
		const createdAt = row.createdAt ?? this.iso();
		for (let attempt = 0; attempt < 5; attempt++) {
			const seqRows = await this.driver.all(`SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM sektor_snapshots`);
			const seq = Number(seqRows[0]?.next ?? 1);
			try {
				await this.driver.run(
					`INSERT INTO sektor_snapshots (id, seq, commit_id, session_id, parent_snapshot_id, branch_slug, origin, principal_id, tool_name, target_ref,
					   forward_ops_json, reverse_ops_json, after_hash, bytes_in, bytes_out, est_tokens_saved, latency_ms, policy_score, created_at)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
					[
						row.id,
						seq,
						row.commitId,
						row.sessionId,
						row.parentSnapshotId,
						row.branchSlug,
						row.origin,
						row.principalId,
						row.toolName,
						row.targetRef,
						JSON.stringify(row.forwardOps),
						JSON.stringify(row.reverseOps),
						row.afterHash,
						row.bytesIn,
						row.bytesOut,
						row.estTokensSaved,
						row.latencyMs,
						row.policyScore,
						createdAt,
					],
				);
				return { ...row, seq, createdAt };
			} catch (error) {
				// Concurrent writer took the same seq (UNIQUE index): retry with the next one.
				if (!/unique|constraint/i.test(errorMessage(error)) || attempt === 4) throw error;
			}
		}
		throw new Error("unreachable");
	}

	async headSnapshot(targetRef: string): Promise<SnapshotRow | undefined> {
		await this.init();
		const rows = await this.driver.all(`SELECT * FROM sektor_snapshots WHERE target_ref = ? ORDER BY seq DESC LIMIT 1`, [targetRef]);
		const first = rows[0];
		return first ? this.mapSnapshot(first) : undefined;
	}

	async getSnapshot(id: string): Promise<SnapshotRow | undefined> {
		await this.init();
		const rows = await this.driver.all(`SELECT * FROM sektor_snapshots WHERE id = ?`, [id]);
		const first = rows[0];
		return first ? this.mapSnapshot(first) : undefined;
	}

	async listSnapshots(options: { targetRef?: string; sessionId?: string; sinceSeq?: number; limit?: number } = {}): Promise<SnapshotRow[]> {
		await this.init();
		const clauses: string[] = [];
		const params: Array<string | number> = [];
		if (options.targetRef) {
			clauses.push("target_ref = ?");
			params.push(options.targetRef);
		}
		if (options.sessionId) {
			clauses.push("session_id = ?");
			params.push(options.sessionId);
		}
		if (options.sinceSeq !== undefined) {
			clauses.push("seq >= ?");
			params.push(options.sinceSeq);
		}
		const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
		params.push(Math.min(Math.max(options.limit ?? 200, 1), 10_000));
		const rows = await this.driver.all(`SELECT * FROM sektor_snapshots ${where} ORDER BY seq DESC LIMIT ?`, params);
		return rows.map((row) => this.mapSnapshot(row));
	}

	/** Latest snapshot on `targetRef` strictly before `seq` (the causal boundary of a rollback). */
	async snapshotBefore(targetRef: string, seq: number): Promise<SnapshotRow | undefined> {
		await this.init();
		const rows = await this.driver.all(`SELECT * FROM sektor_snapshots WHERE target_ref = ? AND seq < ? ORDER BY seq DESC LIMIT 1`, [targetRef, seq]);
		const first = rows[0];
		return first ? this.mapSnapshot(first) : undefined;
	}

	async listSessions(limit = 20): Promise<SessionSummary[]> {
		await this.init();
		const rows = await this.driver.all(
			`SELECT session_id, COUNT(*) AS commits, COUNT(DISTINCT target_ref) AS pages, SUM(bytes_in) AS bytes_in, SUM(est_tokens_saved) AS saved,
			   MIN(created_at) AS first_at, MAX(created_at) AS last_at, MAX(seq) AS last_seq
			 FROM sektor_snapshots GROUP BY session_id ORDER BY last_seq DESC LIMIT ?`,
			[Math.min(Math.max(limit, 1), 200)],
		);
		return rows.map((row) => ({
			sessionId: str(row.session_id),
			commits: Number(row.commits),
			pages: Number(row.pages),
			bytesIn: Number(row.bytes_in ?? 0),
			estTokensSaved: Number(row.saved ?? 0),
			firstAt: str(row.first_at),
			lastAt: str(row.last_at),
		}));
	}

	async totalTokensSaved(): Promise<number> {
		await this.init();
		const rows = await this.driver.all(`SELECT COALESCE(SUM(est_tokens_saved), 0) AS saved FROM sektor_snapshots`);
		return Number(rows[0]?.saved ?? 0);
	}

	private mapSnapshot(row: Record<string, unknown>): SnapshotRow {
		const ops = z.array(Rfc6902OpSchema);
		const score = numOrNull(row.policy_score);
		return {
			id: str(row.id),
			seq: Number(row.seq),
			commitId: str(row.commit_id),
			sessionId: str(row.session_id),
			parentSnapshotId: strOrNull(row.parent_snapshot_id),
			branchSlug: strOrNull(row.branch_slug),
			origin: str(row.origin),
			principalId: str(row.principal_id),
			toolName: str(row.tool_name),
			targetRef: str(row.target_ref),
			forwardOps: ops.parse(JSON.parse(str(row.forward_ops_json))) as Rfc6902Op[],
			reverseOps: ops.parse(JSON.parse(str(row.reverse_ops_json))) as Rfc6902Op[],
			afterHash: str(row.after_hash),
			bytesIn: Number(row.bytes_in),
			bytesOut: Number(row.bytes_out),
			estTokensSaved: Number(row.est_tokens_saved),
			latencyMs: Number(row.latency_ms),
			policyScore: score,
			createdAt: str(row.created_at),
		};
	}

	// --------------------------------------------------------- session budget ----
	async sessionUsage(sessionId: string): Promise<{ pages: string[]; bytes: number }> {
		await this.init();
		const rows = await this.driver.all(`SELECT target_ref, SUM(bytes) AS bytes FROM sektor_session_budget WHERE session_id = ? GROUP BY target_ref ORDER BY target_ref`, [sessionId]);
		return { pages: rows.map((row) => str(row.target_ref)), bytes: rows.reduce((sum, row) => sum + Number(row.bytes ?? 0), 0) };
	}

	async recordSessionUsage(sessionId: string, targetRef: string, bytes: number): Promise<void> {
		await this.init();
		await this.driver.run(`INSERT INTO sektor_session_budget (session_id, target_ref, bytes, created_at) VALUES (?, ?, ?, ?)`, [sessionId, targetRef, Math.max(0, Math.round(bytes)), this.iso()]);
	}

	// --------------------------------------------------------------- bandits ----
	async insertExperiment(row: Omit<ExperimentRow, "updatedAt">): Promise<ExperimentRow> {
		await this.init();
		const at = this.iso();
		await this.driver.run(
			`INSERT INTO sektor_bandit_experiments (id, page_slug, section_id, status, variants_json, weights_json, winner_variant_id, min_samples, win_threshold, auto_promote, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			[row.id, row.pageSlug, row.sectionId, row.status, JSON.stringify(row.variants), JSON.stringify(row.weights), row.winnerVariantId, row.minSamples, row.winThreshold, row.autoPromote ? 1 : 0, at],
		);
		for (const variant of row.variants) {
			await this.driver.run(
				`INSERT OR IGNORE INTO sektor_bandit_stats (experiment_id, variant_id, impressions, conversions, scroll_75_hits, updated_at) VALUES (?, ?, 0, 0, 0, ?)`,
				[row.id, variant.id, at],
			);
		}
		return { ...row, updatedAt: at };
	}

	async getExperiment(id: string): Promise<ExperimentRow | undefined> {
		await this.init();
		const rows = await this.driver.all(`SELECT * FROM sektor_bandit_experiments WHERE id = ?`, [id]);
		const first = rows[0];
		return first ? this.mapExperiment(first) : undefined;
	}

	async listExperiments(options: { status?: ExperimentRow["status"]; pageSlug?: string } = {}): Promise<ExperimentRow[]> {
		await this.init();
		const clauses: string[] = [];
		const params: string[] = [];
		if (options.status) {
			clauses.push("status = ?");
			params.push(options.status);
		}
		if (options.pageSlug) {
			clauses.push("page_slug = ?");
			params.push(options.pageSlug);
		}
		const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
		const rows = await this.driver.all(`SELECT * FROM sektor_bandit_experiments ${where} ORDER BY updated_at DESC, id`, params);
		return rows.map((row) => this.mapExperiment(row));
	}

	async updateExperiment(id: string, patch: { status?: ExperimentRow["status"]; weights?: Record<string, number>; winnerVariantId?: string | null }): Promise<void> {
		await this.init();
		const current = await this.getExperiment(id);
		if (!current) throw new Error(`Experiment ${id} not found`);
		await this.driver.run(`UPDATE sektor_bandit_experiments SET status = ?, weights_json = ?, winner_variant_id = ?, updated_at = ? WHERE id = ?`, [
			patch.status ?? current.status,
			JSON.stringify(patch.weights ?? current.weights),
			patch.winnerVariantId === undefined ? current.winnerVariantId : patch.winnerVariantId,
			this.iso(),
			id,
		]);
	}

	async incrementBanditStat(experimentId: string, variantId: string, field: "impressions" | "conversions" | "scroll_75_hits", by = 1): Promise<boolean> {
		await this.init();
		const column = field === "impressions" ? "impressions" : field === "conversions" ? "conversions" : "scroll_75_hits";
		const result = await this.driver.run(`UPDATE sektor_bandit_stats SET ${column} = ${column} + ?, updated_at = ? WHERE experiment_id = ? AND variant_id = ?`, [
			Math.max(0, Math.floor(by)),
			this.iso(),
			experimentId,
			variantId,
		]);
		return result.changes > 0;
	}

	async listBanditStats(experimentId: string): Promise<BanditStatRow[]> {
		await this.init();
		const rows = await this.driver.all(`SELECT * FROM sektor_bandit_stats WHERE experiment_id = ? ORDER BY variant_id`, [experimentId]);
		return rows.map((row) => ({
			experimentId: str(row.experiment_id),
			variantId: str(row.variant_id),
			impressions: Number(row.impressions),
			conversions: Number(row.conversions),
			scroll75Hits: Number(row.scroll_75_hits),
		}));
	}

	private mapExperiment(row: Record<string, unknown>): ExperimentRow {
		const status = str(row.status);
		return {
			id: str(row.id),
			pageSlug: str(row.page_slug),
			sectionId: str(row.section_id),
			status: status === "running" || status === "concluded" ? status : "draft",
			variants: z.array(BanditVariantSchema).parse(JSON.parse(str(row.variants_json))) as BanditVariant[],
			weights: z.record(z.string(), z.number()).parse(JSON.parse(str(row.weights_json))),
			winnerVariantId: strOrNull(row.winner_variant_id),
			minSamples: Number(row.min_samples),
			winThreshold: Number(row.win_threshold),
			autoPromote: Number(row.auto_promote) === 1,
			updatedAt: str(row.updated_at),
		};
	}

	// ------------------------------------------------------------- proposals ----
	async upsertProposal(row: { operator: string; kind: string; targetRef: string; payload: Record<string, unknown> }): Promise<ProposalRow> {
		await this.init();
		const at = this.iso();
		await this.driver.run(
			`INSERT INTO sektor_proposals (id, operator, kind, target_ref, payload_json, status, created_at) VALUES (?, ?, ?, ?, ?, 'pending', ?)
			 ON CONFLICT(operator, kind, target_ref) DO UPDATE SET payload_json = excluded.payload_json`,
			[createId("prop"), row.operator, row.kind, row.targetRef, canonicalJson(row.payload), at],
		);
		const rows = await this.driver.all(`SELECT * FROM sektor_proposals WHERE operator = ? AND kind = ? AND target_ref = ?`, [row.operator, row.kind, row.targetRef]);
		const first = rows[0];
		if (!first) throw new Error("proposal was not persisted");
		return this.mapProposal(first);
	}

	async listProposals(operator?: string): Promise<ProposalRow[]> {
		await this.init();
		const rows = operator
			? await this.driver.all(`SELECT * FROM sektor_proposals WHERE operator = ? ORDER BY created_at DESC, id`, [operator])
			: await this.driver.all(`SELECT * FROM sektor_proposals ORDER BY created_at DESC, id`);
		return rows.map((row) => this.mapProposal(row));
	}

	private mapProposal(row: Record<string, unknown>): ProposalRow {
		return {
			id: str(row.id),
			operator: str(row.operator),
			kind: str(row.kind),
			targetRef: str(row.target_ref),
			payload: z.record(z.string(), z.unknown()).parse(JSON.parse(str(row.payload_json))),
			status: str(row.status),
			createdAt: str(row.created_at),
		};
	}
}

/**
 * D1/SQLite-backed lease lock + session blast-radius counter (free-tier `LockAdapter`).
 * The paid `SektorSiteCoordinator` Durable Object implements the same contract atomically.
 */
export function createSqlLockAdapter(driver: SqlDriver, now: () => number = Date.now): LockAdapter {
	return {
		kind: "sql",
		async reserveBlastRadius(reservation: BlastRadiusReservation, limits: BlastRadiusLimits): Promise<BlastRadiusDecision> {
			const rows = await driver.all(`SELECT target_ref, SUM(bytes) AS bytes FROM sektor_session_budget WHERE session_id = ? GROUP BY target_ref`, [reservation.sessionId]);
			const pages = new Set(rows.map((row) => String(row.target_ref)));
			const bytesUsed = rows.reduce((sum, row) => sum + Number(row.bytes ?? 0), 0);
			const nextPages = new Set(pages).add(reservation.targetRef);
			const nextBytes = bytesUsed + Math.max(0, Math.round(reservation.bytes));
			if (nextPages.size > limits.maxPagesPerSession) return { ok: false, reason: "pages", pagesUsed: pages.size, bytesUsed, limits };
			if (nextBytes > limits.maxBytesPerSession) return { ok: false, reason: "bytes", pagesUsed: pages.size, bytesUsed, limits };
			await driver.run(`INSERT INTO sektor_session_budget (session_id, target_ref, bytes, created_at) VALUES (?, ?, ?, ?)`, [
				reservation.sessionId,
				reservation.targetRef,
				Math.max(0, Math.round(reservation.bytes)),
				new Date(now()).toISOString(),
			]);
			return { ok: true, pagesUsed: nextPages.size, bytesUsed: nextBytes };
		},
		async acquire(key: string, ttlMs: number): Promise<LockLease | null> {
			const at = now();
			const token = createId("lock");
			const expiresAt = at + ttlMs;
			await driver.run(`DELETE FROM sektor_locks WHERE key = ? AND expires_at <= ?`, [key, at]);
			const result = await driver.run(`INSERT OR IGNORE INTO sektor_locks (key, token, expires_at) VALUES (?, ?, ?)`, [key, token, expiresAt]);
			if (result.changes === 0) return null;
			return {
				key,
				token,
				expiresAt,
				async release() {
					await driver.run(`DELETE FROM sektor_locks WHERE key = ? AND token = ?`, [key, token]);
				},
			};
		},
	};
}
