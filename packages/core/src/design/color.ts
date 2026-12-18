/**
 * CSS color parsing to sRGB (0..255 channels + alpha). Supports hex (#rgb, #rgba,
 * #rrggbb, #rrggbbaa), rgb()/rgba(), hsl()/hsla() and oklch() in both legacy comma
 * and modern space syntax. Out-of-gamut oklch values are clamped per channel.
 */

export interface Rgba {
	r: number;
	g: number;
	b: number;
	a: number;
}

const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FUNC = /^(rgba?|hsla?|oklch)\(\s*([^)]*)\)$/i;

const NAMED: Readonly<Record<string, Rgba>> = {
	black: { r: 0, g: 0, b: 0, a: 1 },
	white: { r: 255, g: 255, b: 255, a: 1 },
	transparent: { r: 0, g: 0, b: 0, a: 0 },
};

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

function parseHex(hex: string): Rgba {
	let body = hex.slice(1);
	if (body.length === 3 || body.length === 4) {
		body = body
			.split("")
			.map((ch) => ch + ch)
			.join("");
	}
	const r = Number.parseInt(body.slice(0, 2), 16);
	const g = Number.parseInt(body.slice(2, 4), 16);
	const b = Number.parseInt(body.slice(4, 6), 16);
	const a = body.length === 8 ? Number.parseInt(body.slice(6, 8), 16) / 255 : 1;
	return { r, g, b, a };
}

function splitArgs(body: string): { parts: string[]; alpha: string | undefined } {
	const trimmed = body.trim();
	if (trimmed.includes(",")) {
		const parts = trimmed.split(",").map((part) => part.trim());
		if (parts.length === 4) return { parts: parts.slice(0, 3), alpha: parts[3] };
		return { parts, alpha: undefined };
	}
	const [main, alpha] = trimmed.split("/").map((part) => part.trim());
	return { parts: (main ?? "").split(/\s+/).filter(Boolean), alpha };
}

function parseNumber(token: string, percentScale: number): number | undefined {
	const match = /^(-?\d*\.?\d+)(%|deg|turn|rad)?$/i.exec(token.trim());
	if (!match) return undefined;
	const value = Number(match[1]);
	const unit = (match[2] ?? "").toLowerCase();
	if (unit === "%") return (value / 100) * percentScale;
	if (unit === "turn") return value * 360;
	if (unit === "rad") return (value * 180) / Math.PI;
	return value;
}

function parseAlpha(token: string | undefined): number | undefined {
	if (token === undefined) return 1;
	const value = parseNumber(token, 1);
	return value === undefined ? undefined : clamp(value, 0, 1);
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
	const hue = ((h % 360) + 360) % 360;
	const sat = clamp(s, 0, 1);
	const light = clamp(l, 0, 1);
	const k = (n: number) => (n + hue / 30) % 12;
	const a = sat * Math.min(light, 1 - light);
	const f = (n: number) => light - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
	return [f(0) * 255, f(8) * 255, f(4) * 255];
}

function linearToSrgb(channel: number): number {
	const c = clamp(channel, 0, 1);
	return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
}

/** OKLCH -> sRGB via OKLab (Björn Ottosson's reference matrices). */
function oklchToRgb(l: number, c: number, h: number): [number, number, number] {
	const hr = (h * Math.PI) / 180;
	const a = c * Math.cos(hr);
	const b = c * Math.sin(hr);
	const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
	const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
	const s_ = l - 0.0894841775 * a - 1.291485548 * b;
	const L = l_ ** 3;
	const M = m_ ** 3;
	const S = s_ ** 3;
	const r = 4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S;
	const g = -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S;
	const bl = -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S;
	return [linearToSrgb(r) * 255, linearToSrgb(g) * 255, linearToSrgb(bl) * 255];
}

/** Parse a CSS color. Returns `undefined` for anything unsupported (never throws). */
export function parseColor(input: string): Rgba | undefined {
	const value = input.trim().toLowerCase();
	const named = NAMED[value];
	if (named) return { ...named };
	if (HEX.test(value)) return parseHex(value);
	const fn = FUNC.exec(value);
	if (!fn) return undefined;
	const kind = (fn[1] ?? "").toLowerCase();
	const { parts, alpha: alphaToken } = splitArgs(fn[2] ?? "");
	if (parts.length !== 3) return undefined;
	const alpha = parseAlpha(alphaToken);
	if (alpha === undefined) return undefined;

	if (kind === "rgb" || kind === "rgba") {
		const channels = parts.map((part) => parseNumber(part, 255));
		if (channels.some((ch) => ch === undefined)) return undefined;
		const [r, g, b] = channels as [number, number, number];
		return { r: clamp(r, 0, 255), g: clamp(g, 0, 255), b: clamp(b, 0, 255), a: alpha };
	}
	if (kind === "hsl" || kind === "hsla") {
		const h = parseNumber(parts[0] ?? "", 360);
		const s = parseNumber(parts[1] ?? "", 1);
		const l = parseNumber(parts[2] ?? "", 1);
		if (h === undefined || s === undefined || l === undefined) return undefined;
		// Bare numbers for s/l in modern syntax are percentages per CSS Color 4.
		const sat = (parts[1] ?? "").endsWith("%") ? s : s / 100;
		const light = (parts[2] ?? "").endsWith("%") ? l : l / 100;
		const [r, g, b] = hslToRgb(h, sat, light);
		return { r, g, b, a: alpha };
	}
	// oklch(L C H): L as 0..1 or percentage, C as number or percentage of 0.4.
	const lRaw = parseNumber(parts[0] ?? "", 1);
	const cRaw = parseNumber(parts[1] ?? "", 0.4);
	const hRaw = parseNumber(parts[2] ?? "", 360);
	if (lRaw === undefined || cRaw === undefined || hRaw === undefined) return undefined;
	const [r, g, b] = oklchToRgb(clamp(lRaw, 0, 1), Math.max(0, cRaw), hRaw);
	return { r, g, b, a: alpha };
}

/** Alpha-composite `fg` over an opaque `bg` in sRGB space (as browsers paint text). */
export function compositeOver(fg: Rgba, bg: Rgba): Rgba {
	const a = clamp(fg.a, 0, 1);
	return {
		r: fg.r * a + bg.r * (1 - a),
		g: fg.g * a + bg.g * (1 - a),
		b: fg.b * a + bg.b * (1 - a),
		a: 1,
	};
}

export function toHex(color: Rgba): string {
	const channel = (value: number) => Math.round(clamp(value, 0, 255)).toString(16).padStart(2, "0");
	return `#${channel(color.r)}${channel(color.g)}${channel(color.b)}`;
}

/** Relative perceived lightness bucket used by the media index and tone heuristics. */
export function toneOf(color: Rgba): "light" | "dark" | "neutral" {
	const y = 0.2126 * (color.r / 255) + 0.7152 * (color.g / 255) + 0.0722 * (color.b / 255);
	if (y >= 0.6) return "light";
	if (y <= 0.35) return "dark";
	return "neutral";
}
