/**
 * APCA-W3 contrast, version 0.0.98G-4g (Myndex Research / W3C Silver draft).
 * Returns the lightness contrast `Lc` (positive: dark text on light background,
 * negative: light text on dark background). Constants are the published 0.0.98G-4g set.
 */
import { SektorError } from "../errors.js";
import { compositeOver, parseColor, type Rgba } from "./color.js";

export const APCA_VERSION = "0.0.98G-4g";

const MAIN_TRC = 2.4;
const S_RCO = 0.2126729;
const S_GCO = 0.7151522;
const S_BCO = 0.072175;

const NORM_BG = 0.56;
const NORM_TXT = 0.57;
const REV_TXT = 0.62;
const REV_BG = 0.65;

const BLK_THRS = 0.022;
const BLK_CLMP = 1.414;
const SCALE_BOW = 1.14;
const SCALE_WOB = 1.14;
const LO_BOW_OFFSET = 0.027;
const LO_WOB_OFFSET = 0.027;
const DELTA_Y_MIN = 0.0005;
const LO_CLIP = 0.1;

/** Screen luminance Y per APCA (simple exponent TRC, not the piecewise sRGB curve). */
export function sRgbToY(color: Pick<Rgba, "r" | "g" | "b">): number {
	const lin = (channel: number) => (Math.min(255, Math.max(0, channel)) / 255) ** MAIN_TRC;
	return S_RCO * lin(color.r) + S_GCO * lin(color.g) + S_BCO * lin(color.b);
}

/** Core APCA contrast from luminances. */
export function apcaContrastFromY(textY: number, backgroundY: number): number {
	if (Number.isNaN(textY) || Number.isNaN(backgroundY) || Math.min(textY, backgroundY) < 0 || Math.max(textY, backgroundY) > 1.1) {
		return 0;
	}
	const txtY = textY > BLK_THRS ? textY : textY + (BLK_THRS - textY) ** BLK_CLMP;
	const bgY = backgroundY > BLK_THRS ? backgroundY : backgroundY + (BLK_THRS - backgroundY) ** BLK_CLMP;
	if (Math.abs(bgY - txtY) < DELTA_Y_MIN) return 0;

	let output: number;
	if (bgY > txtY) {
		const sapc = (bgY ** NORM_BG - txtY ** NORM_TXT) * SCALE_BOW;
		output = sapc < LO_CLIP ? 0 : sapc - LO_BOW_OFFSET;
	} else {
		const sapc = (bgY ** REV_BG - txtY ** REV_TXT) * SCALE_WOB;
		output = sapc > -LO_CLIP ? 0 : sapc + LO_WOB_OFFSET;
	}
	return output * 100;
}

/** APCA `Lc` for two CSS colors. Semi-transparent text is composited over the background. */
export function apcaContrast(textColor: string, backgroundColor: string): number {
	const text = parseColor(textColor);
	const background = parseColor(backgroundColor);
	if (!text) throw new SektorError("COLOR_PARSE_FAILED", `Cannot parse text color "${textColor}"`, { textColor });
	if (!background) {
		throw new SektorError("COLOR_PARSE_FAILED", `Cannot parse background color "${backgroundColor}"`, { backgroundColor });
	}
	const opaqueBg = background.a < 1 ? compositeOver(background, { r: 255, g: 255, b: 255, a: 1 }) : background;
	const visibleText = text.a < 1 ? compositeOver(text, opaqueBg) : text;
	return apcaContrastFromY(sRgbToY(visibleText), sRgbToY(opaqueBg));
}

export function roundLc(lc: number): number {
	return Math.round(lc * 10) / 10;
}
