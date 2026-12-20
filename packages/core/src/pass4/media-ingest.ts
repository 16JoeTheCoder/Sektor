/**
 * Pass 4 pure media-ingest & static-image drift contracts.
 * Zero native C++ dependencies (pure TypeScript header parsing + Web Crypto SHA-256).
 */
import type { Section } from "../contracts/section.js";
import { bytesToHex } from "../util/crypto.js";
import { isPlainObject } from "../util/json.js";

export interface ImageDimensions {
	width: number;
	height: number;
	aspectRatio: string;
}

export interface MediaPathTarget {
	id: string;
	url: string;
}

export type MediaPathMap = Readonly<Record<string, string | MediaPathTarget>>;

export interface MediaPathRewrite {
	sectionId: string;
	propPath: string;
	from: string;
	to: string;
	mediaId?: string;
}

export interface RewriteMediaResult {
	sections: Section[];
	rewrittenRefs: MediaPathRewrite[];
}

export interface StaticPublicImageRef {
	sectionId: string;
	propPath: string;
	path: string;
}

export interface MediaIdRef {
	sectionId: string;
	propPath: string;
	mediaId?: string;
	url?: string;
}

const COMMON_RATIOS: ReadonlyArray<readonly [string, number]> = [
	["1:1", 1],
	["4:3", 4 / 3],
	["3:2", 3 / 2],
	["16:9", 16 / 9],
	["21:9", 21 / 9],
	["5:4", 5 / 4],
	["3:4", 3 / 4],
	["2:3", 2 / 3],
	["4:5", 4 / 5],
	["9:16", 9 / 16],
];

function gcd(a: number, b: number): number {
	let x = Math.abs(Math.round(a));
	let y = Math.abs(Math.round(b));
	while (y !== 0) {
		const t = y;
		y = x % y;
		x = t;
	}
	return x || 1;
}

/** Snap to a common aspect ratio within 2% tolerance, else exact reduced ratio. */
export function computeAspectRatio(width: number, height: number): string {
	if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return "unknown";
	const ratio = width / height;
	for (const [label, target] of COMMON_RATIOS) {
		if (Math.abs(ratio - target) / target <= 0.02) return label;
	}
	const rw = Math.round(width);
	const rh = Math.round(height);
	const divisor = gcd(rw, rh);
	return `${rw / divisor}:${rh / divisor}`;
}

/** Deterministic SHA-256 hex digest using Web Crypto (portable across Node 22 & Cloudflare Workers). */
export async function computeAssetHash(bytes: Uint8Array): Promise<string> {
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
	return bytesToHex(digest);
}

function uint16BE(bytes: Uint8Array, offset: number): number {
	return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function uint16LE(bytes: Uint8Array, offset: number): number {
	return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function uint32BE(bytes: Uint8Array, offset: number): number {
	return (
		(((bytes[offset] ?? 0) << 24) |
			((bytes[offset + 1] ?? 0) << 16) |
			((bytes[offset + 2] ?? 0) << 8) |
			(bytes[offset + 3] ?? 0)) >>>
		0
	);
}

function uint32LE(bytes: Uint8Array, offset: number): number {
	return (
		((bytes[offset] ?? 0) |
			((bytes[offset + 1] ?? 0) << 8) |
			((bytes[offset + 2] ?? 0) << 16) |
			((bytes[offset + 3] ?? 0) << 24)) >>>
		0
	);
}

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
	let out = "";
	for (let i = 0; i < length; i++) {
		out += String.fromCharCode(bytes[offset + i] ?? 0);
	}
	return out;
}

function dims(width: number, height: number): ImageDimensions | null {
	if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
	const w = Math.round(width);
	const h = Math.round(height);
	if (w <= 0 || h <= 0 || w > 100_000 || h > 100_000) return null;
	return { width: w, height: h, aspectRatio: computeAspectRatio(w, h) };
}

function parsePng(bytes: Uint8Array): ImageDimensions | null {
	if (bytes.byteLength < 24) return null;
	if (
		bytes[0] !== 0x89 ||
		bytes[1] !== 0x50 ||
		bytes[2] !== 0x4e ||
		bytes[3] !== 0x47 ||
		bytes[4] !== 0x0d ||
		bytes[5] !== 0x0a ||
		bytes[6] !== 0x1a ||
		bytes[7] !== 0x0a
	) {
		return null;
	}
	if (asciiAt(bytes, 12, 4) !== "IHDR") return null;
	return dims(uint32BE(bytes, 16), uint32BE(bytes, 20));
}

function parseGif(bytes: Uint8Array): ImageDimensions | null {
	if (bytes.byteLength < 10) return null;
	const sig = asciiAt(bytes, 0, 6);
	if (sig !== "GIF87a" && sig !== "GIF89a") return null;
	return dims(uint16LE(bytes, 6), uint16LE(bytes, 8));
}

const JPEG_SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function parseJpeg(bytes: Uint8Array): ImageDimensions | null {
	if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
	let offset = 2;
	while (offset + 1 < bytes.byteLength) {
		if (bytes[offset] !== 0xff) {
			offset++;
			continue;
		}
		while (offset < bytes.byteLength && bytes[offset] === 0xff) offset++;
		if (offset >= bytes.byteLength) break;
		const marker = bytes[offset] ?? 0;
		offset++;
		// Standalone markers without length payload (SOI, EOI, RST0..7, TEM)
		if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
			if (marker === 0xd9) break;
			continue;
		}
		if (offset + 2 > bytes.byteLength) break;
		const segmentLength = uint16BE(bytes, offset);
		if (segmentLength < 2 || offset + segmentLength > bytes.byteLength) break;
		if (JPEG_SOF_MARKERS.has(marker)) {
			if (segmentLength < 7 || offset + 7 > bytes.byteLength) return null;
			const height = uint16BE(bytes, offset + 3);
			const width = uint16BE(bytes, offset + 5);
			return dims(width, height);
		}
		if (marker === 0xda) break; // SOS: image entropy data begins
		offset += segmentLength;
	}
	return null;
}

function parseWebp(bytes: Uint8Array): ImageDimensions | null {
	if (bytes.byteLength < 16) return null;
	if (asciiAt(bytes, 0, 4) !== "RIFF" || asciiAt(bytes, 8, 4) !== "WEBP") return null;
	const chunk = asciiAt(bytes, 12, 4);
	if (chunk === "VP8 ") {
		if (bytes.byteLength < 30) return null;
		if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
		return dims(uint16LE(bytes, 26) & 0x3fff, uint16LE(bytes, 28) & 0x3fff);
	}
	if (chunk === "VP8L") {
		if (bytes.byteLength < 25 || bytes[20] !== 0x2f) return null;
		const bits = uint32LE(bytes, 21);
		const width = (bits & 0x3fff) + 1;
		const height = ((bits >>> 14) & 0x3fff) + 1;
		return dims(width, height);
	}
	if (chunk === "VP8X") {
		if (bytes.byteLength < 30) return null;
		const width = 1 + ((bytes[24] ?? 0) | ((bytes[25] ?? 0) << 8) | ((bytes[26] ?? 0) << 16));
		const height = 1 + ((bytes[27] ?? 0) | ((bytes[28] ?? 0) << 8) | ((bytes[29] ?? 0) << 16));
		return dims(width, height);
	}
	return null;
}

const AVIF_BRANDS = new Set(["avif", "avis", "mif1", "miaf"]);

function parseAvif(bytes: Uint8Array): ImageDimensions | null {
	// ISOBMFF: verify 'ftyp' box contains an AVIF/MIAF brand, then collect all 'ispe' boxes and pick max area.
	if (bytes.byteLength < 24 || asciiAt(bytes, 4, 4) !== "ftyp") return null;
	const ftypSize = uint32BE(bytes, 0);
	if (ftypSize < 16 || ftypSize > bytes.byteLength) return null;

	const majorBrand = asciiAt(bytes, 8, 4);
	let isAvifBrand = AVIF_BRANDS.has(majorBrand);
	for (let pos = 16; !isAvifBrand && pos + 4 <= ftypSize; pos += 4) {
		if (AVIF_BRANDS.has(asciiAt(bytes, pos, 4))) isAvifBrand = true;
	}
	if (!isAvifBrand) return null;

	const limit = Math.min(bytes.byteLength, 65_536);
	let best: ImageDimensions | null = null;
	let bestArea = 0;

	for (let i = ftypSize; i + 16 <= limit; i++) {
		if (bytes[i] === 0x69 && bytes[i + 1] === 0x73 && bytes[i + 2] === 0x70 && bytes[i + 3] === 0x65) {
			const boxSize = i >= 4 ? uint32BE(bytes, i - 4) : 0;
			if (boxSize === 20 && i + 16 <= bytes.byteLength) {
				const width = uint32BE(bytes, i + 8);
				const height = uint32BE(bytes, i + 12);
				const parsed = dims(width, height);
				if (parsed && parsed.width * parsed.height > bestArea) {
					best = parsed;
					bestArea = parsed.width * parsed.height;
				}
			}
		}
	}
	return best;
}

function parseSvgNumericAttr(tag: string, attr: "width" | "height"): number | null {
	const regex = new RegExp(`(?:^|[\\s<])${attr}\\s*=\\s*["']\\s*([0-9]+(?:\\.[0-9]+)?)(?:px)?\\s*["']`, "i");
	const match = regex.exec(tag);
	if (!match?.[1]) return null;
	const value = Number(match[1]);
	return Number.isFinite(value) && value > 0 ? value : null;
}

function parseSvg(bytes: Uint8Array): ImageDimensions | null {
	const snippet = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, Math.min(bytes.byteLength, 8192)));
	const tagMatch = /<svg\b[^>]*>/i.exec(snippet);
	if (!tagMatch) return null;
	const tag = tagMatch[0];
	const attrW = parseSvgNumericAttr(tag, "width");
	const attrH = parseSvgNumericAttr(tag, "height");
	const viewBoxMatch = /(?:^|[\s<])viewBox\s*=\s*["']\s*[-+0-9.eE]+[,\s]+[-+0-9.eE]+[,\s]+([0-9]+(?:\.[0-9]+)?)[,\s]+([0-9]+(?:\.[0-9]+)?)\s*["']/i.exec(tag);
	const vbW = viewBoxMatch?.[1] ? Number(viewBoxMatch[1]) : null;
	const vbH = viewBoxMatch?.[2] ? Number(viewBoxMatch[2]) : null;

	let width: number | null = attrW;
	let height: number | null = attrH;
	if (width !== null && height === null && vbW && vbH && vbW > 0 && vbH > 0) {
		height = (width * vbH) / vbW;
	} else if (height !== null && width === null && vbW && vbH && vbW > 0 && vbH > 0) {
		width = (height * vbW) / vbH;
	} else {
		width = width ?? vbW;
		height = height ?? vbH;
	}
	if (width === null || height === null) return null;
	return dims(width, height);
}

/**
 * Pure-TypeScript binary header parser for PNG, JPEG, WebP, GIF, AVIF, and SVG.
 * Zero native C++ dependencies.
 */
export function parseImageDimensions(bytes: Uint8Array, ext: string): ImageDimensions | null {
	const norm = ext.trim().toLowerCase().replace(/^\./, "");
	switch (norm) {
		case "png":
			return parsePng(bytes);
		case "jpg":
		case "jpeg":
			return parseJpeg(bytes);
		case "webp":
			return parseWebp(bytes);
		case "gif":
			return parseGif(bytes);
		case "avif":
			return parseAvif(bytes);
		case "svg":
			return parseSvg(bytes);
		default:
			return parsePng(bytes) ?? parseJpeg(bytes) ?? parseWebp(bytes) ?? parseGif(bytes) ?? parseAvif(bytes) ?? parseSvg(bytes);
	}
}

const LOCAL_PUBLIC_IMAGE_RE = /^\/(images|assets)\/[^\s?#]+\.(?:png|jpe?g|webp|avif|gif|svg)(?:\?[^\s#]*)?(?:#[^\s]*)?$/i;
const LOCAL_ROOT_PATH_RE = /^\/(?!\/|_emdash\/)[^\s?#]+(?:\?[^\s#]*)?(?:#[^\s]*)?$/;
const EXTERNAL_OR_DATA_RE = /^(?:https?:|data:|mailto:|tel:|\/\/)/i;
const EMDASH_MEDIA_FILE_RE = /^(\/_emdash\/api\/media\/file\/[^/?#]+)/;

function escapePointerToken(token: string): string {
	return token.replace(/~/g, "~0").replace(/\//g, "~1");
}

function normalizeLookupPath(raw: string): string {
	const stripped = raw.split(/[?#]/, 1)[0] ?? raw;
	try {
		return decodeURIComponent(stripped);
	} catch {
		return stripped;
	}
}

function resolveMapping(raw: string, map: MediaPathMap): { url: string; mediaId?: string } | null {
	if (EXTERNAL_OR_DATA_RE.test(raw) || !LOCAL_ROOT_PATH_RE.test(raw)) return null;
	const exact = Object.hasOwn(map, raw) ? map[raw] : undefined;
	const stripped = raw.split(/[?#]/, 1)[0] ?? raw;
	const byStripped = exact ?? (Object.hasOwn(map, stripped) ? map[stripped] : undefined);
	const decoded = normalizeLookupPath(raw);
	const target = byStripped ?? (Object.hasOwn(map, decoded) ? map[decoded] : undefined);
	if (!target) return null;
	if (typeof target === "string") return { url: target };
	return { url: target.url, mediaId: target.id };
}

/**
 * Immutably rewrites relative local paths (e.g. `/images/*`, `/assets/*`, or mapped public files)
 * inside section props using `pathToMediaMap`. Never mutates the input sections and never touches
 * `http(s):`, `data:`, or `/_emdash/` URIs.
 */
export function rewriteMediaPathsInSections(sections: readonly Section[], pathToMediaMap: MediaPathMap): RewriteMediaResult {
	const rewrittenRefs: MediaPathRewrite[] = [];

	const walkValue = (sectionId: string, value: unknown, pointer: string): unknown => {
		if (typeof value === "string") {
			const mapped = resolveMapping(value, pathToMediaMap);
			if (!mapped) return value;
			rewrittenRefs.push({
				sectionId,
				propPath: pointer || "/",
				from: value,
				to: mapped.url,
				...(mapped.mediaId ? { mediaId: mapped.mediaId } : {}),
			});
			return mapped.url;
		}
		if (Array.isArray(value)) {
			let changed = false;
			const next = value.map((item, idx) => {
				const updated = walkValue(sectionId, item, `${pointer}/${idx}`);
				if (updated !== item) changed = true;
				return updated;
			});
			return changed ? next : value;
		}
		if (isPlainObject(value)) {
			let changed = false;
			let siblingMediaId: string | undefined;
			const next: Record<string, unknown> = {};
			for (const [key, child] of Object.entries(value)) {
				if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
				const childPointer = `${pointer}/${escapePointerToken(key)}`;
				const beforeLen = rewrittenRefs.length;
				const updated = walkValue(sectionId, child, childPointer);
				if (updated !== child) {
					changed = true;
					const lastRewrite = rewrittenRefs.length > beforeLen ? rewrittenRefs[rewrittenRefs.length - 1] : undefined;
					// Only update sibling mediaId when the direct string prop itself was rewritten (not a nested sub-object).
					if (typeof child === "string" && lastRewrite?.mediaId && (key === "src" || key === "url" || key === "image")) {
						siblingMediaId = lastRewrite.mediaId;
					}
				}
				next[key] = updated;
			}
			if (siblingMediaId && Object.hasOwn(next, "mediaId")) {
				next.mediaId = siblingMediaId;
				changed = true;
			}
			return changed ? next : value;
		}
		return value;
	};

	const nextSections: Section[] = sections.map((section) => {
		const nextProps = walkValue(section.id, section.props, "") as Record<string, unknown>;
		if (nextProps === section.props) return { ...section };
		return { ...section, props: nextProps };
	});

	return { sections: nextSections, rewrittenRefs };
}

/** Detect unindexed local `/images/*` or `/assets/*` image references inside section props. */
export function detectStaticPublicImageRefs(sections: readonly Section[]): StaticPublicImageRef[] {
	const refs: StaticPublicImageRef[] = [];

	const walk = (sectionId: string, value: unknown, pointer: string): void => {
		if (typeof value === "string") {
			if (!EXTERNAL_OR_DATA_RE.test(value) && LOCAL_PUBLIC_IMAGE_RE.test(value)) {
				refs.push({ sectionId, propPath: pointer || "/", path: value });
			}
			return;
		}
		if (Array.isArray(value)) {
			for (let i = 0; i < value.length; i++) walk(sectionId, value[i], `${pointer}/${i}`);
			return;
		}
		if (isPlainObject(value)) {
			for (const [key, child] of Object.entries(value)) {
				walk(sectionId, child, `${pointer}/${escapePointerToken(key)}`);
			}
		}
	};

	for (const section of sections) {
		walk(section.id, section.props, "");
	}
	return refs;
}

/** Detect mediaId / EmDash media file references inside section props for broken-media auditing. */
export function detectMediaIdRefs(sections: readonly Section[]): MediaIdRef[] {
	const refs: MediaIdRef[] = [];

	const walk = (sectionId: string, value: unknown, pointer: string, keyName?: string): void => {
		if (typeof value === "string") {
			const trimmed = value.trim();
			if (!trimmed) return;
			if (keyName === "mediaId" || keyName === "media_id") {
				refs.push({ sectionId, propPath: pointer || "/", mediaId: trimmed });
				return;
			}
			const match = EMDASH_MEDIA_FILE_RE.exec(trimmed);
			if (match?.[1]) {
				refs.push({ sectionId, propPath: pointer || "/", url: match[1] });
			}
			return;
		}
		if (Array.isArray(value)) {
			for (let i = 0; i < value.length; i++) walk(sectionId, value[i], `${pointer}/${i}`);
			return;
		}
		if (isPlainObject(value)) {
			for (const [key, child] of Object.entries(value)) {
				walk(sectionId, child, `${pointer}/${escapePointerToken(key)}`, key);
			}
		}
	};

	for (const section of sections) {
		walk(section.id, section.props, "");
	}
	return refs;
}
