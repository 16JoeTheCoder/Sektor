/**
 * Curated APCA-verified @theme presets and validation engine for Sektor Theme Studio.
 * Every preset is guaranteed to pass APCA bronze/silver contrast thresholds:
 *   - body pairs (fg/bg, fg/surface, muted/bg, muted/surface): |Lc| >= 60
 *   - display/accent pairs (accent-fg/accent, accent/bg, accent/surface): |Lc| >= 45
 */
import type { TokenMap } from "../contracts/section.js";
import { apcaContrast, roundLc } from "../design/apca.js";
import { parseColor } from "../design/color.js";
import { CONTRAST_THRESHOLDS, resolveTokenValue, type ContrastPair } from "../design/tokens.js";

export type ThemePresetId =
	| "architectural-vellum"
	| "drafting-mono"
	| "cobalt-blueprint"
	| "slate-console";

export interface ThemePreset {
	id: ThemePresetId;
	name: string;
	tagline: string;
	mode: "light" | "dark";
	tokens: Readonly<TokenMap>;
}

export interface ThemeContrastReading {
	label: string;
	fgToken: string;
	bgToken: string;
	fgColor: string;
	bgColor: string;
	role: "body" | "display";
	lc: number;
	absLc: number;
	required: number;
	pass: boolean;
}

export interface ThemeValidationIssue {
	code: "INVALID_TOKEN_NAME" | "INJECTION" | "UNPARSEABLE_COLOR" | "CONTRAST_TOO_LOW" | "MISSING_REQUIRED_TOKENS";
	token: string;
	message: string;
	lc?: number;
	required?: number;
}

export interface ThemeValidationResult {
	ok: boolean;
	readings: ThemeContrastReading[];
	issues: ThemeValidationIssue[];
	minBodyLc: number;
	minDisplayLc: number;
}

const VALID_TOKEN_NAME = /^--(?:token|color|font|radius|space)-[a-z0-9-]+$/;
const CSS_INJECTION = /url\s*\(|expression\s*\(|javascript:|[;{}<>\\@\r\n]|\/\*/i;

export const THEME_CONTRAST_PAIRS: readonly (ContrastPair & { label: string })[] = [
	{ label: "Body Ink on Canvas", fg: "--token-fg", bg: "--token-bg", role: "body" },
	{ label: "Body Ink on Surface", fg: "--token-fg", bg: "--token-surface", role: "body" },
	{ label: "Muted Ink on Canvas", fg: "--token-muted", bg: "--token-bg", role: "body" },
	{ label: "Muted Ink on Surface", fg: "--token-muted", bg: "--token-surface", role: "body" },
	{ label: "Accent Label on Accent Fill", fg: "--token-accent-fg", bg: "--token-accent", role: "display" },
	{ label: "Accent on Canvas", fg: "--token-accent", bg: "--token-bg", role: "display" },
	{ label: "Accent on Surface", fg: "--token-accent", bg: "--token-surface", role: "display" },
];

export const THEME_PRESETS: readonly ThemePreset[] = [
	{
		id: "architectural-vellum",
		name: "Architectural Vellum",
		tagline: "Light drafting paper, deep graphite ink, and technical blueprint cobalt.",
		mode: "light",
		tokens: {
			"--token-bg": "#F8FAFC",
			"--token-surface": "#FFFFFF",
			"--token-border": "#D8E2F0",
			"--token-fg": "#0B1220",
			"--token-muted": "#475569",
			"--token-accent": "#0B43C6",
			"--token-accent-fg": "#FFFFFF",
			"--token-blueprint": "#0047FF",
			"--token-telemetry": "#0369A1",
			"--token-radius": "4px",
		},
	},
	{
		id: "drafting-mono",
		name: "Drafting Mono",
		tagline: "Pure architectural white with crisp monochrome graphite rules.",
		mode: "light",
		tokens: {
			"--token-bg": "#FFFFFF",
			"--token-surface": "#F1F5F9",
			"--token-border": "#CBD5E1",
			"--token-fg": "#090D16",
			"--token-muted": "#475569",
			"--token-accent": "#111827",
			"--token-accent-fg": "#FFFFFF",
			"--token-blueprint": "#1E293B",
			"--token-telemetry": "#334155",
			"--token-radius": "2px",
		},
	},
	{
		id: "cobalt-blueprint",
		name: "Cobalt Blueprint",
		tagline: "Tinted drafting vellum with electric blueprint cobalt accents.",
		mode: "light",
		tokens: {
			"--token-bg": "#EFF6FF",
			"--token-surface": "#FFFFFF",
			"--token-border": "#BFDBFE",
			"--token-fg": "#0A1633",
			"--token-muted": "#334E7B",
			"--token-accent": "#0039C6",
			"--token-accent-fg": "#FFFFFF",
			"--token-blueprint": "#0047FF",
			"--token-telemetry": "#075985",
			"--token-radius": "4px",
		},
	},
	{
		id: "slate-console",
		name: "Slate Console",
		tagline: "Deep technical slate canvas with crisp paper typography and sky telemetry.",
		mode: "dark",
		tokens: {
			"--token-bg": "#0B1220",
			"--token-surface": "#131D31",
			"--token-border": "#24324D",
			"--token-fg": "#F8FAFC",
			"--token-muted": "#B8C7DB",
			"--token-accent": "#60A5FA",
			"--token-accent-fg": "#0B1220",
			"--token-blueprint": "#93C5FD",
			"--token-telemetry": "#38BDF8",
			"--token-radius": "4px",
		},
	},
];

export function getThemePreset(id: string): ThemePreset | undefined {
	return THEME_PRESETS.find((preset) => preset.id === id);
}

/**
 * Validate a candidate theme token map using APCA-W3 contrast thresholds and CSS injection guards.
 * Returns exact Lc readings for every pair plus actionable issues when any check fails.
 */
export function validateThemePreset(tokens: TokenMap, baseTokens: TokenMap = {}): ThemeValidationResult {
	const merged: TokenMap = { ...baseTokens, ...tokens };
	const issues: ThemeValidationIssue[] = [];
	const readings: ThemeContrastReading[] = [];

	for (const [name, rawValue] of Object.entries(tokens)) {
		if (!VALID_TOKEN_NAME.test(name)) {
			issues.push({
				code: "INVALID_TOKEN_NAME",
				token: name,
				message: `Token "${name}" must start with --token-, --color-, --font-, --radius-, or --space-.`,
			});
			continue;
		}
		if (typeof rawValue !== "string" || rawValue.trim().length === 0 || CSS_INJECTION.test(rawValue)) {
			issues.push({
				code: "INJECTION",
				token: name,
				message: `Token "${name}" contains an invalid or unsafe CSS value.`,
			});
		}
	}

	let minBodyLc = Number.POSITIVE_INFINITY;
	let minDisplayLc = Number.POSITIVE_INFINITY;

	for (const pair of THEME_CONTRAST_PAIRS) {
		const fgRaw = merged[pair.fg];
		const bgRaw = merged[pair.bg];
		if (!fgRaw || !bgRaw) continue;
		const fgResolved = resolveTokenValue(fgRaw, merged);
		const bgResolved = resolveTokenValue(bgRaw, merged);
		if (!fgResolved || !parseColor(fgResolved)) {
			issues.push({
				code: "UNPARSEABLE_COLOR",
				token: pair.fg,
				message: `Cannot parse color for ${pair.fg} ("${fgRaw}").`,
			});
			continue;
		}
		if (!bgResolved || !parseColor(bgResolved)) {
			issues.push({
				code: "UNPARSEABLE_COLOR",
				token: pair.bg,
				message: `Cannot parse color for ${pair.bg} ("${bgRaw}").`,
			});
			continue;
		}
		const lc = roundLc(apcaContrast(fgResolved, bgResolved));
		const absLc = Math.abs(lc);
		const required = CONTRAST_THRESHOLDS[pair.role];
		const pass = absLc >= required;

		if (pair.role === "body") minBodyLc = Math.min(minBodyLc, absLc);
		else minDisplayLc = Math.min(minDisplayLc, absLc);

		readings.push({
			label: pair.label,
			fgToken: pair.fg,
			bgToken: pair.bg,
			fgColor: fgResolved,
			bgColor: bgResolved,
			role: pair.role,
			lc,
			absLc,
			required,
			pass,
		});

		if (!pass) {
			issues.push({
				code: "CONTRAST_TOO_LOW",
				token: pair.fg,
				message: `${pair.label} (${pair.fg} ${fgResolved} on ${pair.bg} ${bgResolved}) APCA |Lc| ${absLc} is below required ${required}.`,
				lc,
				required,
			});
		}
	}

	if (readings.length === 0 && issues.length === 0) {
		issues.push({
			code: "MISSING_REQUIRED_TOKENS",
			token: "--token-fg",
			message: "Theme token map must define at least one foreground/background contrast pair (e.g. --token-fg and --token-bg).",
		});
	}

	return {
		ok: issues.length === 0,
		readings,
		issues,
		minBodyLc: Number.isFinite(minBodyLc) ? minBodyLc : 0,
		minDisplayLc: Number.isFinite(minDisplayLc) ? minDisplayLc : 0,
	};
}

/**
 * Serialize validated theme tokens into a safe `<style>` `:root` block for SSR injection.
 * Only emits tokens whose names and values pass strict safety checks.
 */
export function serializeThemeCssOverrides(tokens: TokenMap): string {
	const declarations: string[] = [];
	for (const [name, value] of Object.entries(tokens)) {
		if (!VALID_TOKEN_NAME.test(name) || typeof value !== "string") continue;
		const trimmed = value.trim();
		if (trimmed.length === 0 || CSS_INJECTION.test(trimmed)) continue;
		declarations.push(`${name}:${trimmed};`);
	}
	if (declarations.length === 0) return "";
	return `:root{${declarations.join("")}}`;
}
