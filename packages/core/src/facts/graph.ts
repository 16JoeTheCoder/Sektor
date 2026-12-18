/**
 * Reactive Canonical Fact Graph: typed fact keys, binding resolution, dependency
 * indexing and RFC 6902 cascade patch generation.
 */
import { z } from "zod";

import { FACT_KEY_PATTERN, FACT_REF_PATTERN, type Section, walkSections } from "../contracts/section.js";
import { getAtPointer, joinPointer, parsePointer } from "../patch/pointer.js";
import type { Rfc6902Op } from "../patch/rfc6902.js";
import { cloneJson, deepEqual, isPlainObject, truncate } from "../util/json.js";

export type FactValue = string | number | boolean;
export type FactValues = Readonly<Record<string, FactValue>>;

export const INLINE_FACT_PATTERN = /\{\{\s*facts\.([a-z][a-z0-9_]{0,63})\s*\}\}/g;
const HAS_INLINE_FACT = /\{\{\s*facts\.[a-z][a-z0-9_]{0,63}\s*\}\}/;

export interface FactsSchema<TShape extends z.ZodRawShape> {
	readonly schema: z.ZodObject<TShape>;
	readonly keys: readonly (keyof TShape & string)[];
	/** Validate a single fact update; returns the parsed value or issues. */
	validateFact(key: string, value: unknown): { ok: true; value: FactValue } | { ok: false; message: string };
}

/** Define the canonical facts schema with compile-time typed keys. Values must be scalar. */
export function defineFactsSchema<TShape extends z.ZodRawShape>(shape: TShape): FactsSchema<TShape> {
	const keys = Object.keys(shape) as (keyof TShape & string)[];
	for (const key of keys) {
		if (!FACT_KEY_PATTERN.test(key)) throw new Error(`Fact key "${key}" must be snake_case (${FACT_KEY_PATTERN})`);
	}
	const schema = z.object(shape);
	return {
		schema,
		keys,
		validateFact(key, value) {
			const field: z.core.$ZodType | undefined = Object.hasOwn(shape, key) ? shape[key] : undefined;
			if (!field) return { ok: false, message: `Unknown fact key "${key}". Known: ${keys.join(", ")}` };
			const parsed = z.safeParse(field, value);
			if (!parsed.success) return { ok: false, message: parsed.error.issues.map((issue) => issue.message).join("; ") };
			const out: unknown = parsed.data;
			if (typeof out !== "string" && typeof out !== "number" && typeof out !== "boolean") {
				return { ok: false, message: `Fact "${key}" must resolve to a string, number or boolean` };
			}
			return { ok: true, value: out };
		},
	};
}

export function factKeyFromRef(ref: string): string | undefined {
	const match = FACT_REF_PATTERN.exec(ref);
	return match?.[1];
}

export function isEmptyFact(value: unknown): boolean {
	return value === undefined || value === null || (typeof value === "string" && value.trim().length === 0);
}

function interpolate(text: string, facts: FactValues, missing: Set<string>): string {
	return text.replace(INLINE_FACT_PATTERN, (whole, key: string) => {
		const value = facts[key];
		if (isEmptyFact(value)) {
			missing.add(key);
			return whole;
		}
		return String(value);
	});
}

function interpolateDeep(value: unknown, facts: FactValues, missing: Set<string>): unknown {
	if (typeof value === "string") return interpolate(value, facts, missing);
	if (Array.isArray(value)) return value.map((item) => interpolateDeep(item, facts, missing));
	if (isPlainObject(value)) {
		const out: Record<string, unknown> = {};
		for (const [key, child] of Object.entries(value)) out[key] = interpolateDeep(child, facts, missing);
		return out;
	}
	return value;
}

function setAtPointer(target: Record<string, unknown>, pointer: string, value: unknown): boolean {
	const parsed = parsePointer(pointer);
	if (!parsed.ok || parsed.segments.length === 0) return false;
	let current: unknown = target;
	for (let i = 0; i < parsed.segments.length - 1; i++) {
		const segment = parsed.segments[i] as string;
		if (Array.isArray(current)) current = current[Number(segment)];
		else if (isPlainObject(current)) current = current[segment];
		else return false;
	}
	const last = parsed.segments[parsed.segments.length - 1] as string;
	if (Array.isArray(current)) {
		const index = Number(last);
		if (!Number.isInteger(index) || index < 0 || index >= current.length) return false;
		current[index] = value;
		return true;
	}
	if (isPlainObject(current)) {
		current[last] = value;
		return true;
	}
	return false;
}

export interface ResolvedSectionFacts {
	section: Section;
	missing: string[];
	bound: string[];
}

/** Resolve `dataBindings` + inline `{{facts.key}}` tokens (recursively, children included). Pure. */
export function resolveSectionFacts(section: Section, factValues: FactValues): ResolvedSectionFacts {
	const missing = new Set<string>();
	const bound = new Set<string>();
	const resolveOne = (input: Section): Section => {
		const props = interpolateDeep(cloneJson(input.props), factValues, missing) as Record<string, unknown>;
		for (const [pointer, ref] of Object.entries(input.dataBindings ?? {})) {
			const key = factKeyFromRef(ref);
			if (!key) continue;
			const value = factValues[key];
			if (isEmptyFact(value)) {
				missing.add(key);
				continue;
			}
			if (setAtPointer(props, pointer, value)) bound.add(key);
		}
		const next: Section = { ...input, props };
		if (input.children) next.children = input.children.map(resolveOne);
		return next;
	};
	return { section: resolveOne(section), missing: [...missing].sort(), bound: [...bound].sort() };
}

export function resolvePageFacts(
	sections: readonly Section[],
	factValues: FactValues,
): { sections: Section[]; missing: string[] } {
	const missing = new Set<string>();
	const resolved = sections.map((section) => {
		const result = resolveSectionFacts(section, factValues);
		for (const key of result.missing) missing.add(key);
		return result.section;
	});
	return { sections: resolved, missing: [...missing].sort() };
}

export interface FactRef {
	factKey: string;
	collection: string;
	entryId: string;
	slug: string;
	sectionId: string;
	/** JSON Pointer within section props; inline token refs are prefixed with `inline:`. */
	propPath: string;
}

export interface FactIndexPage {
	collection: string;
	entryId: string;
	slug: string;
	sections: readonly Section[];
}

function collectInlineRefs(value: unknown, pointer: string, out: Array<{ key: string; pointer: string }>): void {
	if (typeof value === "string") {
		for (const match of value.matchAll(INLINE_FACT_PATTERN)) {
			if (match[1]) out.push({ key: match[1], pointer });
		}
		return;
	}
	if (Array.isArray(value)) {
		value.forEach((item, index) => collectInlineRefs(item, `${pointer}/${index}`, out));
		return;
	}
	if (isPlainObject(value)) {
		for (const [key, child] of Object.entries(value)) collectInlineRefs(child, `${pointer}${joinPointer([key])}`, out);
	}
}

/** Every fact reference (binding or inline token) across pages, sorted deterministically. */
export function buildFactDependencyIndex(pages: readonly FactIndexPage[]): FactRef[] {
	const refs: FactRef[] = [];
	for (const page of pages) {
		walkSections(page.sections, (section) => {
			for (const [pointer, ref] of Object.entries(section.dataBindings ?? {})) {
				const key = factKeyFromRef(ref);
				if (key) {
					refs.push({
						factKey: key,
						collection: page.collection,
						entryId: page.entryId,
						slug: page.slug,
						sectionId: section.id,
						propPath: pointer,
					});
				}
			}
			const inline: Array<{ key: string; pointer: string }> = [];
			collectInlineRefs(section.props, "", inline);
			for (const hit of inline) {
				refs.push({
					factKey: hit.key,
					collection: page.collection,
					entryId: page.entryId,
					slug: page.slug,
					sectionId: section.id,
					propPath: `inline:${hit.pointer}`,
				});
			}
		});
	}
	const seen = new Set<string>();
	return refs
		.filter((ref) => {
			const id = `${ref.factKey}|${ref.collection}|${ref.entryId}|${ref.sectionId}|${ref.propPath}`;
			if (seen.has(id)) return false;
			seen.add(id);
			return true;
		})
		.sort((a, b) =>
			`${a.factKey}|${a.slug}|${a.sectionId}|${a.propPath}`.localeCompare(`${b.factKey}|${b.slug}|${b.sectionId}|${b.propPath}`),
		);
}

export interface CascadePatchBundle {
	collection: string;
	entryId: string;
	slug: string;
	/** Atomic op list against the page document root (`/sections/...`). Includes `test` guards. */
	ops: Rfc6902Op[];
	sectionIds: string[];
}

export interface StaleFactReference {
	slug: string;
	sectionId: string;
	pointer: string;
	snippet: string;
}

export interface FactCascadeResult {
	factKey: string;
	affectedPages: Array<{ collection: string; entryId: string; slug: string; sectionIds: string[] }>;
	bundles: CascadePatchBundle[];
	staleReferences: StaleFactReference[];
}

function scanStaleLiterals(
	value: unknown,
	pointer: string,
	needle: string,
	section: Section,
	slug: string,
	out: StaleFactReference[],
): void {
	if (typeof value === "string") {
		if (needle.length > 0 && value.includes(needle) && !HAS_INLINE_FACT.test(value)) {
			out.push({ slug, sectionId: section.id, pointer, snippet: truncate(value, 80) });
		}
		return;
	}
	if (Array.isArray(value)) {
		value.forEach((item, index) => scanStaleLiterals(item, `${pointer}/${index}`, needle, section, slug, out));
		return;
	}
	if (isPlainObject(value)) {
		for (const [key, child] of Object.entries(value)) {
			scanStaleLiterals(child, `${pointer}${joinPointer([key])}`, needle, section, slug, out);
		}
	}
}

/**
 * Compute cascade patches for a fact change. Bound props holding the old (or any stale)
 * value get guarded `test`+`replace` ops; hard-coded literal copies of the old value in
 * unbound string props are reported as stale references for human/agent review.
 */
export function computeFactCascadePatches(
	factKey: string,
	oldValue: FactValue | undefined,
	newValue: FactValue,
	dependentPages: readonly FactIndexPage[],
): FactCascadeResult {
	const bundles: CascadePatchBundle[] = [];
	const affectedPages: FactCascadeResult["affectedPages"] = [];
	const staleReferences: StaleFactReference[] = [];
	const ref = `facts.${factKey}`;

	for (const page of dependentPages) {
		const ops: Rfc6902Op[] = [];
		const sectionIds = new Set<string>();
		walkSections(page.sections, (section, sectionPointer) => {
			let touched = false;
			for (const [propPointer, bindingRef] of Object.entries(section.dataBindings ?? {})) {
				if (bindingRef !== ref) continue;
				touched = true;
				const current = getAtPointer(section.props, propPointer);
				const docPointer = `${sectionPointer}/props${propPointer}`;
				if (current.found && deepEqual(current.value, newValue)) continue;
				if (current.found) {
					ops.push({ op: "test", path: docPointer, value: cloneJson(current.value) });
					ops.push({ op: "replace", path: docPointer, value: newValue });
				} else {
					ops.push({ op: "add", path: docPointer, value: newValue });
				}
			}
			const inline: Array<{ key: string; pointer: string }> = [];
			collectInlineRefs(section.props, "", inline);
			if (inline.some((hit) => hit.key === factKey)) touched = true;
			if (oldValue !== undefined && !touched) {
				scanStaleLiterals(section.props, `${sectionPointer}/props`, String(oldValue), section, page.slug, staleReferences);
			}
			if (touched) sectionIds.add(section.id);
		});
		if (sectionIds.size > 0) {
			affectedPages.push({
				collection: page.collection,
				entryId: page.entryId,
				slug: page.slug,
				sectionIds: [...sectionIds].sort(),
			});
		}
		if (ops.length > 0) {
			bundles.push({
				collection: page.collection,
				entryId: page.entryId,
				slug: page.slug,
				ops,
				sectionIds: [...sectionIds].sort(),
			});
		}
	}
	return { factKey, affectedPages, bundles, staleReferences };
}

/** Collect every fact key a section tree references (bindings + inline tokens). */
export function referencedFactKeys(sections: readonly Section[]): string[] {
	const keys = new Set<string>();
	walkSections(sections, (section) => {
		for (const ref of Object.values(section.dataBindings ?? {})) {
			const key = factKeyFromRef(ref);
			if (key) keys.add(key);
		}
		const inline: Array<{ key: string; pointer: string }> = [];
		collectInlineRefs(section.props, "", inline);
		for (const hit of inline) keys.add(hit.key);
	});
	return [...keys].sort();
}
