/**
 * ULID-like, URL-safe, sortable section/record identifiers.
 * Uses Web Crypto (`crypto.getRandomValues`) available in Workers, Node >= 19 and browsers.
 */

const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz"; // Crockford base32, lowercase

export const SECTION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{3,63}$/;

function encodeTime(ms: number, length: number): string {
	let out = "";
	let remaining = Math.floor(ms);
	for (let i = 0; i < length; i++) {
		const mod = remaining % 32;
		out = (ALPHABET[mod] ?? "0") + out;
		remaining = Math.floor(remaining / 32);
	}
	return out;
}

function randomChars(length: number): string {
	const bytes = new Uint8Array(length);
	crypto.getRandomValues(bytes);
	let out = "";
	for (const byte of bytes) out += ALPHABET[byte % 32] ?? "0";
	return out;
}

/** Create a new id: optional prefix + 10 time chars + 10 random chars. */
export function createId(prefix?: string, now: number = Date.now()): string {
	const core = `${encodeTime(now, 10)}${randomChars(10)}`;
	return prefix ? `${prefix}_${core}` : core;
}

export function isValidSectionId(id: string): boolean {
	return SECTION_ID_PATTERN.test(id);
}
