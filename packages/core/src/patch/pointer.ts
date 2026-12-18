/** RFC 6901 JSON Pointer utilities with prototype-pollution guards. */

export const FORBIDDEN_POINTER_SEGMENTS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

export type PointerParseResult = { ok: true; segments: string[] } | { ok: false; reason: string };

export function parsePointer(pointer: string): PointerParseResult {
	if (pointer === "") return { ok: true, segments: [] };
	if (!pointer.startsWith("/")) return { ok: false, reason: `pointer "${pointer}" must start with "/"` };
	const raw = pointer.slice(1).split("/");
	const segments: string[] = [];
	for (const part of raw) {
		if (/~[^01]|~$/.test(part)) return { ok: false, reason: `pointer "${pointer}" has an invalid ~ escape` };
		const segment = part.replace(/~1/g, "/").replace(/~0/g, "~");
		if (FORBIDDEN_POINTER_SEGMENTS.has(segment)) {
			return { ok: false, reason: `pointer segment "${segment}" is forbidden` };
		}
		segments.push(segment);
	}
	return { ok: true, segments };
}

export function escapePointerSegment(segment: string | number): string {
	return String(segment).replace(/~/g, "~0").replace(/\//g, "~1");
}

export function joinPointer(segments: ReadonlyArray<string | number>): string {
	if (segments.length === 0) return "";
	return `/${segments.map(escapePointerSegment).join("/")}`;
}

const ARRAY_INDEX = /^(0|[1-9][0-9]*)$/;

export function isArrayIndex(segment: string): boolean {
	return ARRAY_INDEX.test(segment);
}

/** Read a value at a pointer; returns `{ found: false }` for missing paths (never throws). */
export function getAtPointer(document: unknown, pointer: string): { found: true; value: unknown } | { found: false } {
	const parsed = parsePointer(pointer);
	if (!parsed.ok) return { found: false };
	let current: unknown = document;
	for (const segment of parsed.segments) {
		if (Array.isArray(current)) {
			if (!isArrayIndex(segment)) return { found: false };
			const index = Number(segment);
			if (index >= current.length) return { found: false };
			current = current[index];
		} else if (current !== null && typeof current === "object") {
			const record = current as Record<string, unknown>;
			if (!Object.hasOwn(record, segment)) return { found: false };
			current = record[segment];
		} else {
			return { found: false };
		}
	}
	return { found: true, value: current };
}
