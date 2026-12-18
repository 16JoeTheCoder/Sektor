/**
 * Deterministic JSON helpers shared by every Sektor surface (Workers, CLI, admin).
 * No runtime-specific APIs: only ECMAScript + TextEncoder.
 */

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
	const proto: unknown = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

/** Canonical JSON: object keys sorted recursively, `undefined` members dropped. */
export function canonicalJson(value: unknown, indent?: number): string {
	return JSON.stringify(sortKeysDeep(value), null, indent);
}

export function sortKeysDeep(value: unknown): unknown {
	if (Array.isArray(value)) return value.map((item) => sortKeysDeep(item));
	if (isPlainObject(value)) {
		const out: Record<string, unknown> = {};
		for (const key of Object.keys(value).sort()) {
			const child = value[key];
			if (child !== undefined) out[key] = sortKeysDeep(child);
		}
		return out;
	}
	return value;
}

/** Structural deep equality for JSON-compatible values (used by RFC 6902 `test`). */
export function deepEqual(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (typeof a !== typeof b) return false;
	if (Array.isArray(a)) {
		if (!Array.isArray(b) || a.length !== b.length) return false;
		for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
		return true;
	}
	if (isPlainObject(a)) {
		if (!isPlainObject(b)) return false;
		const ak = Object.keys(a).filter((k) => a[k] !== undefined);
		const bk = Object.keys(b).filter((k) => b[k] !== undefined);
		if (ak.length !== bk.length) return false;
		for (const key of ak) {
			if (!Object.hasOwn(b, key) || !deepEqual(a[key], b[key])) return false;
		}
		return true;
	}
	return false;
}

/** Deep clone of JSON-compatible data. Never shares references with the input. */
export function cloneJson<T>(value: T): T {
	if (value === undefined) return value;
	return JSON.parse(JSON.stringify(value)) as T;
}

const encoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
	return encoder.encode(text).byteLength;
}

/**
 * cyrb53-derived 64-bit non-cryptographic hash rendered as 16 hex chars.
 * Deterministic across runtimes; used for brief/content fingerprints, never for security.
 */
export function stableHash(input: string): string {
	let h1 = 0xdeadbeef ^ input.length;
	let h2 = 0x41c6ce57 ^ input.length;
	for (let i = 0; i < input.length; i++) {
		const ch = input.charCodeAt(i);
		h1 = Math.imul(h1 ^ ch, 2654435761);
		h2 = Math.imul(h2 ^ ch, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
	h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
	h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}

export function hashJson(value: unknown): string {
	return stableHash(canonicalJson(value));
}

/** Truncate to a maximum number of characters, appending an ellipsis when cut. */
export function truncate(text: string, max: number): string {
	if (text.length <= max) return text;
	if (max <= 1) return text.slice(0, max);
	return `${text.slice(0, max - 1)}…`;
}
