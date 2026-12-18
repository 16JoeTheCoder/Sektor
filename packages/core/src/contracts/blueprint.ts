import type { BlueprintDefinition, Section, SectionRegistryMap, SectionSource } from "./section.js";
import { createId } from "../util/id.js";
import { cloneJson, isPlainObject } from "../util/json.js";

export interface BlueprintExpansion {
	sections: Section[];
	seo: { title?: string; description?: string };
	errors: string[];
}

const SLOT_PATTERN = /\{\{\s*slot\.([a-zA-Z][a-zA-Z0-9_]*)\s*\}\}/g;

/** Declared-but-unfilled optional slots become "" ; undeclared slot references are errors. */
function fillSlots(
	value: unknown,
	slots: Readonly<Record<string, unknown>>,
	declared: ReadonlySet<string>,
	missing: Set<string>,
): unknown {
	const lookup = (key: string): { ok: true; value: unknown } | { ok: false } => {
		if (Object.hasOwn(slots, key) && slots[key] !== undefined) return { ok: true, value: slots[key] };
		if (declared.has(key)) return { ok: true, value: "" };
		missing.add(key);
		return { ok: false };
	};
	if (typeof value === "string") {
		const whole = /^\{\{\s*slot\.([a-zA-Z][a-zA-Z0-9_]*)\s*\}\}$/.exec(value);
		if (whole) {
			const hit = lookup(whole[1] ?? "");
			return hit.ok ? cloneJson(hit.value) : value;
		}
		return value.replace(SLOT_PATTERN, (match, key: string) => {
			const hit = lookup(key);
			return hit.ok ? String(hit.value) : match;
		});
	}
	if (Array.isArray(value)) return value.map((item) => fillSlots(item, slots, declared, missing));
	if (isPlainObject(value)) {
		const out: Record<string, unknown> = {};
		for (const [key, child] of Object.entries(value)) out[key] = fillSlots(child, slots, declared, missing);
		return out;
	}
	return value;
}

/** Deep-merge template props over defaults (objects merge, arrays/scalars replace). */
function mergeProps(base: Record<string, unknown>, overlay: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = cloneJson(base);
	for (const [key, value] of Object.entries(overlay)) {
		const existing = out[key];
		out[key] = isPlainObject(existing) && isPlainObject(value) ? mergeProps(existing, value) : cloneJson(value);
	}
	return out;
}

/** Expand a blueprint into fresh, schema-validated sections. Pure apart from id generation. */
export function expandBlueprint(
	blueprint: BlueprintDefinition,
	slotValues: Readonly<Record<string, unknown>>,
	registry: SectionRegistryMap,
	meta: { source: SectionSource; createdBy?: string; now: string },
): BlueprintExpansion {
	const errors: string[] = [];
	for (const slot of blueprint.slots) {
		const value = slotValues[slot.key];
		if (slot.required && (value === undefined || value === null || value === "")) {
			errors.push(`Slot "${slot.key}" is required`);
			continue;
		}
		if (value === undefined) continue;
		const expected = slot.type === "number" ? "number" : slot.type === "boolean" ? "boolean" : "string";
		if (typeof value !== expected) errors.push(`Slot "${slot.key}" must be a ${expected}`);
		if (typeof value === "string" && slot.maxLength !== undefined && value.length > slot.maxLength) {
			errors.push(`Slot "${slot.key}" exceeds ${slot.maxLength} chars`);
		}
	}
	const missing = new Set<string>();
	const declared = new Set(blueprint.slots.map((slot) => slot.key));
	const sections: Section[] = [];
	blueprint.sections.forEach((template, index) => {
		const definition = registry.get(template.type);
		if (!definition) {
			errors.push(`Blueprint section ${index} uses unregistered type "${template.type}"`);
			return;
		}
		const props = mergeProps(definition.defaults, fillSlots(template.props, slotValues, declared, missing) as Record<string, unknown>);
		const parsed = definition.schema.safeParse(props);
		if (!parsed.success) {
			errors.push(
				`Blueprint section ${index} (${template.type}) invalid: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`,
			);
			return;
		}
		sections.push({
			id: createId(template.type.replace(/-/g, "").slice(0, 8)),
			type: template.type,
			version: definition.version,
			props: parsed.data as Record<string, unknown>,
			...(template.dataBindings ? { dataBindings: { ...template.dataBindings } } : {}),
			meta: { source: meta.source, ...(meta.createdBy ? { createdBy: meta.createdBy } : {}), updatedAt: meta.now },
		});
	});
	const seo = fillSlots(blueprint.seo, slotValues, declared, missing) as { title?: string; description?: string };
	for (const key of missing) errors.push(`Template references unknown slot "${key}"`);
	return { sections, seo, errors };
}
