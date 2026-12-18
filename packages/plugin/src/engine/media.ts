/** Deterministic media metadata extraction for `sektor_media_index` (zero vision tokens). */
import { parseColor, toHex, toneOf } from "@sektor/core";

import type { MediaIndexRow } from "../db/repository.js";

export interface MediaItemLike {
	id: string;
	filename: string;
	mimeType: string;
	url: string;
	width?: number | null | undefined;
	height?: number | null | undefined;
	alt?: string | null | undefined;
	caption?: string | null | undefined;
	focalX?: number | null | undefined;
	focalY?: number | null | undefined;
	dominantColor?: string | null | undefined;
}

const COMMON_RATIOS: ReadonlyArray<[string, number]> = [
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
	return b === 0 ? a : gcd(b, a % b);
}

/** Snap to a common ratio within 2% tolerance, otherwise the reduced exact ratio. */
export function aspectRatioOf(width: number, height: number): string {
	if (width <= 0 || height <= 0) return "unknown";
	const ratio = width / height;
	for (const [label, value] of COMMON_RATIOS) {
		if (Math.abs(ratio - value) / value <= 0.02) return label;
	}
	const divisor = gcd(Math.round(width), Math.round(height));
	return `${Math.round(width) / divisor}:${Math.round(height) / divisor}`;
}

const STOP_WORDS = new Set(["img", "image", "photo", "final", "copy", "edit", "png", "jpg", "jpeg", "webp", "avif", "gif", "svg"]);

export function tagsFor(item: MediaItemLike, tone: string | null, aspect: string | null): string[] {
	const words = `${item.filename.replace(/\.[a-z0-9]+$/i, "")} ${item.caption ?? ""}`
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((word) => word.length >= 3 && !/^\d+$/.test(word) && !STOP_WORDS.has(word));
	const tags = new Set(words);
	if (tone) tags.add(tone);
	if (aspect && aspect !== "unknown") {
		const [w, h] = aspect.split(":").map(Number);
		if (w !== undefined && h !== undefined) tags.add(w === h ? "square" : w > h ? "landscape" : "portrait");
	}
	if (item.mimeType.startsWith("image/svg")) tags.add("vector");
	return [...tags].sort().slice(0, 24);
}

export function mediaIndexRow(item: MediaItemLike, updatedAt: string): MediaIndexRow {
	const width = typeof item.width === "number" ? item.width : null;
	const height = typeof item.height === "number" ? item.height : null;
	const aspectRatio = width && height ? aspectRatioOf(width, height) : null;
	const color = item.dominantColor ? parseColor(item.dominantColor) : undefined;
	const tone = color ? toneOf(color) : null;
	return {
		mediaId: item.id,
		r2Key: null,
		url: item.url,
		width,
		height,
		aspectRatio,
		focalX: typeof item.focalX === "number" ? item.focalX : null,
		focalY: typeof item.focalY === "number" ? item.focalY : null,
		dominantHex: color ? toHex(color) : null,
		tone,
		alt: item.alt ?? null,
		tags: tagsFor(item, tone, aspectRatio),
		updatedAt,
	};
}
