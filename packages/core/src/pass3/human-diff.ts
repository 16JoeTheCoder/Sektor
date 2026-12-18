/**
 * Plain-English editorial diff translator for Sektor sections.
 * Converts RFC 6902 section deltas into human-readable review cards while stripping
 * prototype-pollution keys (`__proto__`, `constructor`, `prototype`).
 */
import type { Section } from "../contracts/section.js";
import { diffDocuments, type Rfc6902Op } from "../patch/rfc6902.js";
import { deepEqual, isPlainObject } from "../util/json.js";

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export type HumanDiffKind = "added" | "removed" | "moved" | "edited" | "restyled";

export interface FieldChange {
	fieldLabel: string;
	beforePreview: string;
	afterPreview: string;
}

export interface HumanDiffCard {
	sectionId: string;
	sectionType: string;
	kind: HumanDiffKind;
	label: string;
	fieldChanges: FieldChange[];
	rawOps: Rfc6902Op[];
}

/** Recursively strip prototype-pollution keys so arbitrary JSON never leaks them into diffs. */
export function stripPrototypeKeys<T>(value: T): T {
	if (Array.isArray(value)) {
		return value.map((item) => stripPrototypeKeys(item)) as unknown as T;
	}
	if (isPlainObject(value)) {
		const out: Record<string, unknown> = {};
		for (const key of Object.keys(value)) {
			if (FORBIDDEN_KEYS.has(key)) continue;
			out[key] = stripPrototypeKeys(value[key]);
		}
		return out as T;
	}
	return value;
}

function titleCaseWord(word: string): string {
	const upper: Record<string, string> = {
		cta: "CTA",
		seo: "SEO",
		url: "URL",
		href: "URL",
		id: "ID",
		kpi: "KPI",
		mcp: "MCP",
		apca: "APCA",
		faq: "FAQ",
		og: "OG",
	};
	const lower = word.toLowerCase();
	if (upper[lower]) return upper[lower];
	return lower.length > 0 ? lower[0]!.toUpperCase() + lower.slice(1) : "";
}

function humanizeSectionType(type: string): string {
	return type
		.split("-")
		.filter(Boolean)
		.map(titleCaseWord)
		.join(" ");
}

function humanizePointer(pointer: string): string {
	const segments = pointer
		.split("/")
		.slice(1)
		.map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"))
		.filter((segment) => segment.length > 0 && !FORBIDDEN_KEYS.has(segment));
	if (segments.length === 0) return "Section";
	if (segments[0] === "tokens" && segments[1]) {
		return `Token · ${segments[1]}`;
	}
	if (segments[0] === "responsive" && segments[1] && segments[2]) {
		return `Token (${segments[1]}) · ${segments[2]}`;
	}
	return segments
		.map((segment) => {
			if (/^\d+$/.test(segment)) return `#${Number(segment) + 1}`;
			if (segment.startsWith("--")) return segment;
			return segment
				.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
				.split(/[_-\s]+/)
				.filter(Boolean)
				.map(titleCaseWord)
				.join(" ");
		})
		.join(" · ");
}

function formatPreview(value: unknown, maxLen = 96): string {
	if (value === undefined) return "—";
	if (value === null) return "null";
	if (typeof value === "string") {
		const compact = value.replace(/\s+/g, " ").trim();
		return compact.length > maxLen ? `${compact.slice(0, maxLen - 1)}…` : compact || '""';
	}
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	if (Array.isArray(value)) {
		if (value.length === 0) return "[]";
		if (value.every((item) => typeof item === "string" || typeof item === "number")) {
			const joined = value.join(", ");
			return joined.length > maxLen ? `${joined.slice(0, maxLen - 1)}…` : joined;
		}
		return `${value.length} item${value.length === 1 ? "" : "s"}`;
	}
	if (isPlainObject(value)) {
		const clean = stripPrototypeKeys(value);
		const json = JSON.stringify(clean);
		return json.length > maxLen ? `${json.slice(0, maxLen - 1)}…` : json;
	}
	return String(value);
}

function readAtPointer(root: unknown, pointer: string): unknown {
	const segments = pointer
		.split("/")
		.slice(1)
		.map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"));
	let current: unknown = root;
	for (const segment of segments) {
		if (FORBIDDEN_KEYS.has(segment)) return undefined;
		if (Array.isArray(current)) {
			const idx = Number(segment);
			if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) return undefined;
			current = current[idx];
		} else if (isPlainObject(current) && Object.hasOwn(current, segment)) {
			current = current[segment];
		} else {
			return undefined;
		}
	}
	return current;
}

function prefixOpPath(op: Rfc6902Op, prefix: string): Rfc6902Op {
	const prefixedPath = `${prefix}${op.path}`;
	if (op.op === "move" || op.op === "copy") {
		return { ...op, from: `${prefix}${op.from}`, path: prefixedPath };
	}
	return { ...op, path: prefixedPath };
}

function opHasForbiddenKey(op: Rfc6902Op): boolean {
	const paths = op.op === "move" || op.op === "copy" ? [op.from, op.path] : [op.path];
	return paths.some((p) =>
		p
			.split("/")
			.slice(1)
			.some((segment) => FORBIDDEN_KEYS.has(segment)),
	);
}

function summarizeFields(changes: readonly FieldChange[]): string {
	if (changes.length === 0) return "";
	const names = changes.slice(0, 3).map((change) => change.fieldLabel);
	const suffix = changes.length > 3 ? ` +${changes.length - 3} more` : "";
	return ` (${names.join(", ")}${suffix})`;
}

/**
 * Translate before/after section arrays into plain-English editorial review cards.
 * Every card carries clean field previews plus the underlying scoped RFC 6902 operations.
 */
export function formatHumanDiff(
	beforeSections: readonly Section[],
	afterSections: readonly Section[],
): HumanDiffCard[] {
	const beforeClean = beforeSections.map((section) => stripPrototypeKeys(section));
	const afterClean = afterSections.map((section) => stripPrototypeKeys(section));

	const beforeById = new Map<string, { section: Section; index: number }>();
	beforeClean.forEach((section, index) => beforeById.set(section.id, { section, index }));

	const afterById = new Map<string, { section: Section; index: number }>();
	afterClean.forEach((section, index) => afterById.set(section.id, { section, index }));

	const cards: HumanDiffCard[] = [];

	// 1. Removed sections (in before order)
	for (const { section, index } of beforeById.values()) {
		if (afterById.has(section.id)) continue;
		const fieldChanges: FieldChange[] = Object.keys(section.props ?? {})
			.filter((key) => !FORBIDDEN_KEYS.has(key))
			.slice(0, 4)
			.map((key) => ({
				fieldLabel: humanizePointer(`/${key}`),
				beforePreview: formatPreview(section.props[key]),
				afterPreview: "Removed",
			}));
		cards.push({
			sectionId: section.id,
			sectionType: section.type,
			kind: "removed",
			label: `Removed ${humanizeSectionType(section.type)} section`,
			fieldChanges,
			rawOps: [{ op: "remove", path: `/sections/${index}` }],
		});
	}

	// 2. Added, edited, restyled, or moved sections (in after order)
	for (const { section: afterSection, index: afterIndex } of afterById.values()) {
		const prior = beforeById.get(afterSection.id);
		const typeName = humanizeSectionType(afterSection.type);

		if (!prior) {
			const fieldChanges: FieldChange[] = Object.keys(afterSection.props ?? {})
				.filter((key) => !FORBIDDEN_KEYS.has(key))
				.slice(0, 5)
				.map((key) => ({
					fieldLabel: humanizePointer(`/${key}`),
					beforePreview: "—",
					afterPreview: formatPreview(afterSection.props[key]),
				}));
			cards.push({
				sectionId: afterSection.id,
				sectionType: afterSection.type,
				kind: "added",
				label: `Added ${typeName} section`,
				fieldChanges,
				rawOps: [{ op: "add", path: `/sections/${afterIndex}`, value: afterSection }],
			});
			continue;
		}

		const beforeSection = prior.section;
		const moved = prior.index !== afterIndex;

		const propOps = diffDocuments(beforeSection.props ?? {}, afterSection.props ?? {}).filter(
			(op) => !opHasForbiddenKey(op),
		);
		const bindingOps = diffDocuments(beforeSection.dataBindings ?? {}, afterSection.dataBindings ?? {}).filter(
			(op) => !opHasForbiddenKey(op),
		);
		const childOps = diffDocuments(beforeSection.children ?? [], afterSection.children ?? []).filter(
			(op) => !opHasForbiddenKey(op),
		);
		const styleOps = diffDocuments(beforeSection.styles ?? {}, afterSection.styles ?? {}).filter(
			(op) => !opHasForbiddenKey(op),
		);

		const hasContentChange =
			propOps.length > 0 ||
			bindingOps.length > 0 ||
			childOps.length > 0 ||
			beforeSection.type !== afterSection.type ||
			beforeSection.version !== afterSection.version;
		const hasStyleChange = styleOps.length > 0;

		if (!hasContentChange && !hasStyleChange && !moved) continue;

		const fieldChanges: FieldChange[] = [];
		const rawOps: Rfc6902Op[] = [];
		const basePath = `/sections/${afterIndex}`;

		if (moved) {
			fieldChanges.push({
				fieldLabel: "Position",
				beforePreview: `#${prior.index + 1}`,
				afterPreview: `#${afterIndex + 1}`,
			});
			rawOps.push({ op: "move", from: `/sections/${prior.index}`, path: basePath });
		}

		if (beforeSection.type !== afterSection.type) {
			fieldChanges.push({
				fieldLabel: "Section Type",
				beforePreview: beforeSection.type,
				afterPreview: afterSection.type,
			});
			rawOps.push({ op: "replace", path: `${basePath}/type`, value: afterSection.type });
		}

		if (beforeSection.version !== afterSection.version) {
			fieldChanges.push({
				fieldLabel: "Schema Version",
				beforePreview: `v${beforeSection.version}`,
				afterPreview: `v${afterSection.version}`,
			});
			rawOps.push({ op: "replace", path: `${basePath}/version`, value: afterSection.version });
		}

		for (const op of propOps) {
			const beforeVal = readAtPointer(beforeSection.props ?? {}, op.path);
			const afterVal = op.op === "remove" ? undefined : readAtPointer(afterSection.props ?? {}, op.path);
			if (deepEqual(beforeVal, afterVal)) continue;
			fieldChanges.push({
				fieldLabel: humanizePointer(op.path),
				beforePreview: formatPreview(beforeVal),
				afterPreview: op.op === "remove" ? "Removed" : formatPreview(afterVal),
			});
			rawOps.push(prefixOpPath(op, `${basePath}/props`));
		}

		for (const op of bindingOps) {
			const beforeVal = readAtPointer(beforeSection.dataBindings ?? {}, op.path);
			const afterVal = op.op === "remove" ? undefined : readAtPointer(afterSection.dataBindings ?? {}, op.path);
			fieldChanges.push({
				fieldLabel: `Fact Binding · ${humanizePointer(op.path)}`,
				beforePreview: formatPreview(beforeVal),
				afterPreview: op.op === "remove" ? "Unbound" : formatPreview(afterVal),
			});
			rawOps.push(prefixOpPath(op, `${basePath}/dataBindings`));
		}

		for (const op of childOps) {
			const beforeVal = readAtPointer(beforeSection.children ?? [], op.path);
			const afterVal = op.op === "remove" ? undefined : readAtPointer(afterSection.children ?? [], op.path);
			fieldChanges.push({
				fieldLabel: `Nested · ${humanizePointer(op.path)}`,
				beforePreview: formatPreview(beforeVal),
				afterPreview: op.op === "remove" ? "Removed" : formatPreview(afterVal),
			});
			rawOps.push(prefixOpPath(op, `${basePath}/children`));
		}

		for (const op of styleOps) {
			const beforeVal = readAtPointer(beforeSection.styles ?? {}, op.path);
			const afterVal = op.op === "remove" ? undefined : readAtPointer(afterSection.styles ?? {}, op.path);
			fieldChanges.push({
				fieldLabel: humanizePointer(op.path),
				beforePreview: formatPreview(beforeVal),
				afterPreview: op.op === "remove" ? "Reset" : formatPreview(afterVal),
			});
			rawOps.push(prefixOpPath(op, `${basePath}/styles`));
		}

		let kind: HumanDiffKind;
		let label: string;
		if (hasContentChange) {
			kind = "edited";
			label = `Edited ${typeName} section${summarizeFields(fieldChanges)}`;
		} else if (hasStyleChange) {
			kind = "restyled";
			label = `Restyled ${typeName} section${summarizeFields(fieldChanges)}`;
		} else {
			kind = "moved";
			label = `Moved ${typeName} section (#${prior.index + 1} → #${afterIndex + 1})`;
		}

		cards.push({
			sectionId: afterSection.id,
			sectionType: afterSection.type,
			kind,
			label,
			fieldChanges,
			rawOps,
		});
	}

	return cards;
}
