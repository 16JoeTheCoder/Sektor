/**
 * Mathematical Visual DNA: `@theme` token parsing, whitelisted override validation,
 * APCA contrast enforcement and modular type-scale sanity checks.
 */
import type { SectionStyles, TokenMap } from "../contracts/section.js";
import { apcaContrast, roundLc } from "./apca.js";
import { parseColor } from "./color.js";

export type ContrastRole = "body" | "display";

export interface ContrastPair {
	fg: string;
	bg: string;
	role: ContrastRole;
}

/** Minimum |Lc| per role (APCA bronze-level guidance for body vs. large/display text). */
export const CONTRAST_THRESHOLDS: Readonly<Record<ContrastRole, number>> = { body: 60, display: 45 };

export const DEFAULT_CONTRAST_PAIRS: readonly ContrastPair[] = [
	{ fg: "--token-fg", bg: "--token-bg", role: "body" },
	{ fg: "--token-fg", bg: "--token-surface", role: "body" },
	{ fg: "--token-muted", bg: "--token-bg", role: "body" },
	{ fg: "--token-muted", bg: "--token-surface", role: "display" },
	{ fg: "--token-accent-fg", bg: "--token-accent", role: "display" },
	{ fg: "--token-accent", bg: "--token-bg", role: "display" },
];

export type DesignViolationCode =
	| "TOKEN_PREFIX"
	| "TOKEN_NOT_ALLOWED"
	| "RAW_COLOR"
	| "INJECTION"
	| "UNKNOWN_REFERENCE"
	| "INVALID_VALUE"
	| "CONTRAST_TOO_LOW"
	| "TYPE_SCALE";

export interface DesignViolation {
	code: DesignViolationCode;
	token: string;
	breakpoint?: "base" | "sm" | "md" | "lg";
	message: string;
	hint: string;
	lc?: number;
	required?: number;
}

export type TokenKind = "color" | "length" | "font";

export function classifyToken(name: string): TokenKind {
	if (/font/.test(name)) return "font";
	if (/radius|space|gap|size|leading|tracking|width|--token-text-/.test(name)) return "length";
	return "color";
}

const INJECTION = /url\s*\(|expression\s*\(|javascript:|[;{}<>\\@]|\/\*/i;
const RAW_COLOR = /^(#[0-9a-f]{3,8}|(rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\s*\()/i;
const VAR_REF = /^var\(\s*(--[a-z0-9-]+)\s*\)$/i;
const LENGTH = /^(\d*\.?\d+)(px|rem|em)$/;
const PALETTE_KEY = /^[a-z][a-z0-9-]*$/;

/** Extract custom properties from `@theme { }` and `:root { }` blocks of a CSS file. */
export function parseThemeCss(css: string): TokenMap {
	const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
	const tokens: TokenMap = {};
	const blockPattern = /(@theme(?:\s+[a-z-]+)?|:root)\s*\{([^}]*)\}/gi;
	let block: RegExpExecArray | null = blockPattern.exec(withoutComments);
	while (block !== null) {
		const body = block[2] ?? "";
		const declPattern = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
		let decl: RegExpExecArray | null = declPattern.exec(body);
		while (decl !== null) {
			const name = decl[1];
			const value = decl[2];
			if (name && value) tokens[name] = value.trim();
			decl = declPattern.exec(body);
		}
		block = blockPattern.exec(withoutComments);
	}
	return tokens;
}

/** Resolve `var(--x)` chains against a token map. Returns `undefined` on unknown refs or cycles. */
export function resolveTokenValue(value: string, tokens: TokenMap, depth = 0): string | undefined {
	if (depth > 16) return undefined;
	const trimmed = value.trim();
	const match = /^var\(\s*(--[a-z0-9-]+)\s*(?:,\s*([^)]+))?\)$/i.exec(trimmed);
	if (!match) return trimmed;
	const ref = match[1] ?? "";
	const target = tokens[ref];
	if (target !== undefined) return resolveTokenValue(target, tokens, depth + 1);
	const fallback = match[2];
	return fallback !== undefined ? resolveTokenValue(fallback, tokens, depth + 1) : undefined;
}

/** Normalise an override value into a `var(--…)` reference, or report why it is rejected. */
function normaliseOverride(
	token: string,
	value: string,
	themeTokens: TokenMap,
): { ok: true; reference: string } | { ok: false; violation: Omit<DesignViolation, "breakpoint"> } {
	const trimmed = value.trim();
	if (INJECTION.test(trimmed)) {
		return {
			ok: false,
			violation: {
				code: "INJECTION",
				token,
				message: `Override for ${token} contains a forbidden construct`,
				hint: "Use a theme reference such as var(--token-accent) or a palette key such as \"accent\".",
			},
		};
	}
	const kind = classifyToken(token);
	const varMatch = VAR_REF.exec(trimmed);
	if (varMatch) {
		const ref = varMatch[1] ?? "";
		if (themeTokens[ref] === undefined) {
			return {
				ok: false,
				violation: {
					code: "UNKNOWN_REFERENCE",
					token,
					message: `${token} references ${ref}, which is not defined in the active @theme`,
					hint: `Reference one of: ${suggestRefs(themeTokens, kind)}`,
				},
			};
		}
		return { ok: true, reference: `var(${ref})` };
	}
	if (kind === "color") {
		if (RAW_COLOR.test(trimmed)) {
			return {
				ok: false,
				violation: {
					code: "RAW_COLOR",
					token,
					message: `Raw color literal "${trimmed}" is not allowed for ${token}`,
					hint: `Use an approved @theme reference instead: ${suggestRefs(themeTokens, kind)}`,
				},
			};
		}
		if (PALETTE_KEY.test(trimmed)) {
			const candidates = [`--color-${trimmed}`, `--token-${trimmed}`];
			const hit = candidates.find((candidate) => themeTokens[candidate] !== undefined);
			if (hit) return { ok: true, reference: `var(${hit})` };
			return {
				ok: false,
				violation: {
					code: "UNKNOWN_REFERENCE",
					token,
					message: `Palette key "${trimmed}" does not exist in the active @theme`,
					hint: `Use one of: ${suggestRefs(themeTokens, kind)}`,
				},
			};
		}
	}
	if (kind === "length") {
		const length = LENGTH.exec(trimmed);
		if (length) {
			const px = Number(length[1]) * (length[2] === "px" ? 1 : 16);
			const bounds = token.includes("text") ? [12, 128] : [0, 96];
			const [min, max] = bounds as [number, number];
			if (px < min || px > max) {
				return {
					ok: false,
					violation: {
						code: "TYPE_SCALE",
						token,
						message: `${token}=${trimmed} (${px}px) is outside the sane range ${min}-${max}px`,
						hint: `Pick a value between ${min}px and ${max}px or reference a theme size token.`,
					},
				};
			}
			return { ok: true, reference: trimmed };
		}
	}
	return {
		ok: false,
		violation: {
			code: "INVALID_VALUE",
			token,
			message: `Unsupported value "${trimmed}" for ${kind} token ${token}`,
			hint: `Use a var(--…) reference to an @theme token: ${suggestRefs(themeTokens, kind)}`,
		},
	};
}

function suggestRefs(themeTokens: TokenMap, kind: TokenKind): string {
	const refs = Object.keys(themeTokens)
		.filter((name) => classifyToken(name) === kind && (name.startsWith("--token-") || name.startsWith("--color-")))
		.slice(0, 8)
		.map((name) => `var(${name})`);
	return refs.length > 0 ? refs.join(", ") : "(no compatible theme tokens)";
}

function contrastViolation(
	pair: ContrastPair,
	tokens: TokenMap,
	breakpoint: DesignViolation["breakpoint"],
): DesignViolation | undefined {
	const fg = resolveTokenValue(tokens[pair.fg] ?? "", tokens);
	const bg = resolveTokenValue(tokens[pair.bg] ?? "", tokens);
	if (!fg || !bg || !parseColor(fg) || !parseColor(bg)) return undefined;
	const lc = roundLc(apcaContrast(fg, bg));
	const required = CONTRAST_THRESHOLDS[pair.role];
	if (Math.abs(lc) >= required) return undefined;
	return {
		code: "CONTRAST_TOO_LOW",
		token: pair.fg,
		...(breakpoint ? { breakpoint } : {}),
		lc,
		required,
		message: `APCA |Lc| ${Math.abs(lc)} for ${pair.fg} on ${pair.bg} is below ${required} (${pair.role} text)`,
		hint: `Choose a ${pair.fg} / ${pair.bg} combination with |Lc| >= ${required}; e.g. pair var(--token-fg) with var(--token-bg).`,
	};
}

export interface TokenValidationOptions {
	contrastPairs?: readonly ContrastPair[];
}

/**
 * Validate section style overrides against the whitelist and active theme.
 * Only contrast pairs touched by an override are re-evaluated (the theme itself is
 * audited once by `auditTheme`).
 */
export function validateTokenOverrides(
	styles: SectionStyles | undefined,
	themeTokens: TokenMap,
	allowedTokens: readonly string[],
	options: TokenValidationOptions = {},
): DesignViolation[] {
	if (!styles) return [];
	const pairs = options.contrastPairs ?? DEFAULT_CONTRAST_PAIRS;
	const allowed = new Set(allowedTokens);
	const violations: DesignViolation[] = [];

	const checkLayer = (
		layer: TokenMap | undefined,
		breakpoint: NonNullable<DesignViolation["breakpoint"]>,
		inherited: TokenMap,
	): TokenMap => {
		const effective: TokenMap = { ...inherited };
		if (!layer) return effective;
		const touched = new Set<string>();
		for (const [token, value] of Object.entries(layer)) {
			if (!token.startsWith("--token-")) {
				violations.push({
					code: "TOKEN_PREFIX",
					token,
					breakpoint,
					message: `Override key "${token}" must be a --token-* custom property`,
					hint: `Rename to a whitelisted token: ${[...allowed].join(", ") || "(none allowed)"}`,
				});
				continue;
			}
			if (!allowed.has(token)) {
				violations.push({
					code: "TOKEN_NOT_ALLOWED",
					token,
					breakpoint,
					message: `${token} is not whitelisted for this section`,
					hint: `Allowed tokens: ${[...allowed].join(", ") || "(none)"}`,
				});
				continue;
			}
			const normalised = normaliseOverride(token, value, themeTokens);
			if (!normalised.ok) {
				violations.push({ ...normalised.violation, breakpoint });
				continue;
			}
			const candidate: TokenMap = { ...effective, [token]: normalised.reference };
			if (classifyToken(token) === "color" && resolveTokenValue(normalised.reference, candidate) === undefined) {
				violations.push({
					code: "UNKNOWN_REFERENCE",
					token,
					breakpoint,
					message: `${token}=${normalised.reference} does not resolve to a concrete color (circular or dangling reference)`,
					hint: `Reference a palette color such as ${suggestRefs(themeTokens, "color")}`,
				});
				continue;
			}
			effective[token] = normalised.reference;
			touched.add(token);
		}
		for (const pair of pairs) {
			if (!touched.has(pair.fg) && !touched.has(pair.bg)) continue;
			const violation = contrastViolation(pair, effective, breakpoint);
			if (violation) violations.push(violation);
		}
		return effective;
	};

	const base = checkLayer(styles.tokens, "base", themeTokens);
	checkLayer(styles.responsive?.sm, "sm", base);
	checkLayer(styles.responsive?.md, "md", base);
	checkLayer(styles.responsive?.lg, "lg", base);
	return violations;
}

function toPx(value: string): number | undefined {
	const match = LENGTH.exec(value.trim());
	if (!match) return undefined;
	return Number(match[1]) * (match[2] === "px" ? 1 : 16);
}

/** Type-scale sanity: body >= 14px; consecutive steps within a 1.05-1.7 modular ratio. */
export function auditTypeScale(themeTokens: TokenMap): DesignViolation[] {
	const sizes = Object.entries(themeTokens)
		.filter(([name]) => /^--(token-)?text-[a-z0-9]+$/.test(name))
		.map(([name, value]) => ({ name, px: toPx(resolveTokenValue(value, themeTokens) ?? "") }))
		.filter((entry): entry is { name: string; px: number } => entry.px !== undefined)
		.sort((a, b) => a.px - b.px);
	const violations: DesignViolation[] = [];
	const body = sizes.find((entry) => /text-(base|body)$/.test(entry.name));
	if (body && body.px < 14) {
		violations.push({
			code: "TYPE_SCALE",
			token: body.name,
			message: `Body text size ${body.px}px is below 14px`,
			hint: "Set the base text token to at least 1rem (16px).",
		});
	}
	for (let i = 1; i < sizes.length; i++) {
		const prev = sizes[i - 1];
		const current = sizes[i];
		if (!prev || !current || prev.px === 0) continue;
		const ratio = current.px / prev.px;
		if (ratio > 1.7) {
			violations.push({
				code: "TYPE_SCALE",
				token: current.name,
				message: `Type-scale jump ${prev.name}→${current.name} ratio ${ratio.toFixed(2)} exceeds 1.7`,
				hint: "Insert an intermediate step or use a modular ratio between 1.067 and 1.618.",
			});
		}
	}
	return violations;
}

/** Full theme audit: every default contrast pair + type-scale. */
export function auditTheme(
	themeTokens: TokenMap,
	pairs: readonly ContrastPair[] = DEFAULT_CONTRAST_PAIRS,
): { violations: DesignViolation[]; contrast: Array<ContrastPair & { lc: number | null }> } {
	const violations: DesignViolation[] = [];
	const contrast = pairs.map((pair) => {
		const fg = resolveTokenValue(themeTokens[pair.fg] ?? "", themeTokens);
		const bg = resolveTokenValue(themeTokens[pair.bg] ?? "", themeTokens);
		if (!fg || !bg || !parseColor(fg) || !parseColor(bg)) {
			violations.push({
				code: "UNKNOWN_REFERENCE",
				token: !fg || !parseColor(fg) ? pair.fg : pair.bg,
				message: `Theme is missing a resolvable color for ${!fg || !parseColor(fg) ? pair.fg : pair.bg}`,
				hint: "Define the token in @theme with a concrete color value.",
			});
			return { ...pair, lc: null };
		}
		const violation = contrastViolation(pair, themeTokens, undefined);
		if (violation) violations.push(violation);
		return { ...pair, lc: roundLc(apcaContrast(fg, bg)) };
	});
	violations.push(...auditTypeScale(themeTokens));
	return { violations, contrast };
}

/** Theme token keys exposed to agents in the L0 brief (only `--token-*`). */
export function themeTokenKeys(themeTokens: TokenMap): string[] {
	return Object.keys(themeTokens)
		.filter((name) => name.startsWith("--token-"))
		.sort();
}
