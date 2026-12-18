/**
 * Deterministic Policy Gate + Launch Score. Seven checks, no I/O, no randomness:
 * the same inputs always produce byte-identical results.
 */
import {
	MAX_SECTION_DEPTH,
	type PageDocument,
	type Section,
	type SectionRegistryMap,
	type TokenMap,
	formatIssuePath,
	walkSections,
} from "../contracts/section.js";
import { validateTokenOverrides, type ContrastPair } from "../design/tokens.js";
import { MigrationChainError, errorMessage } from "../errors.js";
import { factKeyFromRef, INLINE_FACT_PATTERN, isEmptyFact, type FactValues } from "../facts/graph.js";
import type { Rfc6902Op } from "../patch/rfc6902.js";
import { escapePointerSegment } from "../patch/pointer.js";
import { upcastSection } from "../upcaster/upcast.js";
import { isPlainObject, truncate } from "../util/json.js";
import { isValidSectionId } from "../util/id.js";

export type PolicyCheck =
	| "schema"
	| "structure"
	| "design"
	| "seo"
	| "media-alt"
	| "links"
	| "facts";

export type PolicyViolationCode =
	| "UNKNOWN_SECTION_TYPE"
	| "SCHEMA_INVALID"
	| "MIGRATION_FAILED"
	| "DUPLICATE_SECTION_ID"
	| "MALFORMED_SECTION_ID"
	| "MAX_DEPTH_EXCEEDED"
	| "DESIGN_VIOLATION"
	| "SEO_TITLE_MISSING"
	| "SEO_TITLE_LENGTH"
	| "SEO_DESCRIPTION_MISSING"
	| "SEO_DESCRIPTION_LENGTH"
	| "SEO_CANONICAL_INVALID"
	| "SEO_OG_IMAGE_MISSING"
	| "IMAGE_ALT_MISSING"
	| "BROKEN_INTERNAL_LINK"
	| "FACT_MISSING"
	| "FACT_EMPTY"
	| "NO_SECTIONS";

export interface PolicyViolation {
	code: PolicyViolationCode;
	check: PolicyCheck;
	sectionId?: string;
	pointer?: string;
	message: string;
	suggestedPatch?: Rfc6902Op[];
}

export interface RouteGraph {
	/** Known public paths, e.g. `/`, `/pricing`, `/blog/hello`. */
	paths: readonly string[];
	/** Registered anchors per path (section ids are added automatically for the page under test). */
	anchors?: Readonly<Record<string, readonly string[]>>;
}

export interface PolicyGateInput {
	page: PageDocument;
	routes: RouteGraph;
	themeTokens: TokenMap;
	registry: SectionRegistryMap;
	facts: FactValues;
	/** Path the page is served at (defaults to `/<slug>`, or `/` for `home`/`index`). */
	pagePath?: string;
	contrastPairs?: readonly ContrastPair[];
}

export interface PolicyResult {
	pass: boolean;
	score: number;
	errors: PolicyViolation[];
	warnings: PolicyViolation[];
	compactReason: string;
	checks: Record<PolicyCheck, "pass" | "fail" | "warn">;
}

export const SEO_TITLE_RANGE = { min: 15, max: 65 } as const;
export const SEO_DESCRIPTION_RANGE = { min: 50, max: 160 } as const;
const ERROR_WEIGHT = 15;
const WARNING_WEIGHT = 3;
export const COMPACT_REASON_MAX = 500;

export function pagePathForSlug(slug: string): string {
	return slug === "home" || slug === "index" || slug === "" ? "/" : `/${slug.replace(/^\/+/, "")}`;
}

export function normalisePath(path: string): string {
	const clean = path.split(/[?#]/)[0] ?? "/";
	if (clean === "" || clean === "/") return "/";
	return clean.replace(/\/+$/, "") || "/";
}

const IMAGE_KEY = /image|img|photo|logo|avatar|media|picture|thumbnail|cover/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|svg)(\?.*)?$/i;
const LINK_KEY = /href|url|link|to$/i;

function isImageLike(key: string, value: Record<string, unknown>): boolean {
	const src = typeof value.src === "string" ? value.src : typeof value.url === "string" ? value.url : undefined;
	if (src === undefined) return false;
	return IMAGE_KEY.test(key) || Object.hasOwn(value, "alt") || IMAGE_EXT.test(src);
}

function walkProps(
	value: unknown,
	pointer: string,
	key: string,
	visit: (key: string, value: unknown, pointer: string) => void,
): void {
	visit(key, value, pointer);
	if (Array.isArray(value)) {
		value.forEach((item, index) => walkProps(item, `${pointer}/${index}`, key, visit));
	} else if (isPlainObject(value)) {
		for (const [childKey, child] of Object.entries(value)) {
			walkProps(child, `${pointer}/${escapePointerSegment(childKey)}`, childKey, visit);
		}
	}
}

function sortViolations(list: PolicyViolation[]): PolicyViolation[] {
	return list.sort((a, b) =>
		`${a.check}|${a.code}|${a.sectionId ?? ""}|${a.pointer ?? ""}`.localeCompare(
			`${b.check}|${b.code}|${b.sectionId ?? ""}|${b.pointer ?? ""}`,
		),
	);
}

/** Plain-text, 1..500 chars, guaranteed (EmDash content-policy contract). */
export function buildCompactReason(score: number, errors: readonly PolicyViolation[]): string {
	if (errors.length === 0) return `Sektor policy gate passed (score ${score}).`;
	const head = `Sektor policy gate blocked publish (score ${score}, ${errors.length} error${errors.length === 1 ? "" : "s"}): `;
	const parts = errors.map((error) => `${error.code}${error.sectionId ? `@${error.sectionId}` : ""}: ${error.message}`);
	const plain = `${head}${parts.join("; ")}`.replace(/[<>]/g, "").replace(/\s+/g, " ").trim();
	return truncate(plain, COMPACT_REASON_MAX);
}

export function evaluatePolicy(input: PolicyGateInput): PolicyResult {
	const errors: PolicyViolation[] = [];
	const warnings: PolicyViolation[] = [];
	const { page, registry, themeTokens, facts } = input;
	const pagePath = normalisePath(input.pagePath ?? pagePathForSlug(page.slug));

	// --- Check 2: structure (ids, depth) -------------------------------------------------
	const seenIds = new Map<string, string>();
	const pageAnchors = new Set<string>();
	walkSections(page.sections, (section, pointer, depth) => {
		pageAnchors.add(section.id);
		if (!isValidSectionId(section.id)) {
			errors.push({
				code: "MALFORMED_SECTION_ID",
				check: "structure",
				sectionId: section.id,
				pointer: `${pointer}/id`,
				message: `Section id "${truncate(section.id, 40)}" is not a 4-64 char url-safe id`,
			});
		}
		const previous = seenIds.get(section.id);
		if (previous !== undefined) {
			errors.push({
				code: "DUPLICATE_SECTION_ID",
				check: "structure",
				sectionId: section.id,
				pointer: `${pointer}/id`,
				message: `Section id "${section.id}" duplicates ${previous}`,
			});
		} else {
			seenIds.set(section.id, pointer);
		}
		if (depth > MAX_SECTION_DEPTH) {
			errors.push({
				code: "MAX_DEPTH_EXCEEDED",
				check: "structure",
				sectionId: section.id,
				pointer,
				message: `Section nesting depth ${depth} exceeds ${MAX_SECTION_DEPTH}`,
			});
		}
	});
	if (page.sections.length === 0) {
		warnings.push({ code: "NO_SECTIONS", check: "structure", pointer: "/sections", message: "Page has no sections" });
	}

	// --- Checks 1 + 3 + 5 + 6 + 7: per-section -------------------------------------------
	const knownPaths = new Set(input.routes.paths.map(normalisePath));
	knownPaths.add(pagePath);
	const anchorsFor = (path: string): Set<string> => {
		const set = new Set(input.routes.anchors?.[path] ?? []);
		if (path === pagePath) for (const anchor of pageAnchors) set.add(anchor);
		return set;
	};

	walkSections(page.sections, (section: Section, pointer) => {
		const definition = registry.get(section.type);
		let props: Record<string, unknown> = section.props;
		if (!definition) {
			errors.push({
				code: "UNKNOWN_SECTION_TYPE",
				check: "schema",
				sectionId: section.id,
				pointer: `${pointer}/type`,
				message: `Section type "${section.type}" is not registered`,
			});
		} else {
			try {
				const upcast = upcastSection(section, definition);
				props = upcast.section.props;
			} catch (error) {
				if (error instanceof MigrationChainError) {
					const issues = Array.isArray(error.details.issues) ? (error.details.issues as string[]) : [];
					errors.push({
						code: error.code === "MIGRATION_OUTPUT_INVALID" ? "SCHEMA_INVALID" : "MIGRATION_FAILED",
						check: "schema",
						sectionId: section.id,
						pointer: issues.length > 0 ? `${pointer}/props${(issues[0] ?? "").split(":")[0] ?? ""}` : `${pointer}/props`,
						message: truncate(error.message, 240),
					});
				} else {
					errors.push({
						code: "SCHEMA_INVALID",
						check: "schema",
						sectionId: section.id,
						pointer: `${pointer}/props`,
						message: truncate(errorMessage(error), 240),
					});
				}
			}
			for (const violation of validateTokenOverrides(section.styles, themeTokens, definition.allowedTokens, {
				...(input.contrastPairs ? { contrastPairs: input.contrastPairs } : {}),
			})) {
				const layer = violation.breakpoint && violation.breakpoint !== "base" ? `/responsive/${violation.breakpoint}` : "/tokens";
				errors.push({
					code: "DESIGN_VIOLATION",
					check: "design",
					sectionId: section.id,
					pointer: `${pointer}/styles${layer}/${escapePointerSegment(violation.token)}`,
					message: `${violation.code}: ${violation.message}. ${violation.hint}`,
				});
			}
		}

		walkProps(props, `${pointer}/props`, "", (key, value, propPointer) => {
			// Check 5: image alt text
			if (isPlainObject(value) && isImageLike(key, value)) {
				const alt = value.alt;
				if (typeof alt !== "string" || alt.trim().length === 0) {
					errors.push({
						code: "IMAGE_ALT_MISSING",
						check: "media-alt",
						sectionId: section.id,
						pointer: `${propPointer}/alt`,
						message: `Image at ${propPointer} has no alt text`,
						suggestedPatch: [
							{
								op: Object.hasOwn(value, "alt") ? "replace" : "add",
								path: `${propPointer}/alt`,
								value: "<describe the image>",
							},
						],
					});
				}
			}
			// Check 6: internal links
			if (typeof value === "string" && LINK_KEY.test(key) && !IMAGE_EXT.test(value) && !value.startsWith("/_emdash/")) {
				const href = value.trim();
				if (href.startsWith("#")) {
					const anchor = href.slice(1);
					if (anchor.length > 0 && !anchorsFor(pagePath).has(anchor)) {
						errors.push({
							code: "BROKEN_INTERNAL_LINK",
							check: "links",
							sectionId: section.id,
							pointer: propPointer,
							message: `Anchor ${href} does not match a section id or registered anchor`,
						});
					}
				} else if (href.startsWith("/") && !href.startsWith("//")) {
					const [pathPart, anchor] = href.split("#");
					const target = normalisePath(pathPart ?? "/");
					if (!knownPaths.has(target)) {
						errors.push({
							code: "BROKEN_INTERNAL_LINK",
							check: "links",
							sectionId: section.id,
							pointer: propPointer,
							message: `Internal link ${truncate(href, 80)} does not resolve to a known route`,
							suggestedPatch: [{ op: "replace", path: propPointer, value: closestPath(target, [...knownPaths]) }],
						});
					} else if (anchor && anchor.length > 0 && !anchorsFor(target).has(anchor) && target === pagePath) {
						errors.push({
							code: "BROKEN_INTERNAL_LINK",
							check: "links",
							sectionId: section.id,
							pointer: propPointer,
							message: `Anchor #${anchor} does not exist on ${target}`,
						});
					}
				}
			}
			// Check 7: inline fact tokens
			if (typeof value === "string") {
				for (const match of value.matchAll(INLINE_FACT_PATTERN)) {
					const factKey = match[1] ?? "";
					pushFactViolation(factKey, facts, section.id, propPointer, errors);
				}
			}
		});
		for (const [bindingPointer, ref] of Object.entries(section.dataBindings ?? {})) {
			const factKey = factKeyFromRef(ref);
			if (factKey) pushFactViolation(factKey, facts, section.id, `${pointer}/dataBindings/${escapePointerSegment(bindingPointer)}`, errors);
		}
	});

	// --- Check 4: SEO -----------------------------------------------------------------------
	const seoTitle = (page.seo.title ?? "").trim() || page.title.trim();
	if (seoTitle.length === 0) {
		errors.push({
			code: "SEO_TITLE_MISSING",
			check: "seo",
			pointer: "/seo/title",
			message: "SEO title is missing",
			suggestedPatch: [{ op: "add", path: "/seo/title", value: "<15-65 char page title>" }],
		});
	} else if (seoTitle.length < SEO_TITLE_RANGE.min || seoTitle.length > SEO_TITLE_RANGE.max) {
		errors.push({
			code: "SEO_TITLE_LENGTH",
			check: "seo",
			pointer: "/seo/title",
			message: `SEO title is ${seoTitle.length} chars (needs ${SEO_TITLE_RANGE.min}-${SEO_TITLE_RANGE.max})`,
		});
	}
	const description = (page.seo.description ?? "").trim();
	if (description.length === 0) {
		errors.push({
			code: "SEO_DESCRIPTION_MISSING",
			check: "seo",
			pointer: "/seo/description",
			message: "SEO description is missing",
			suggestedPatch: [{ op: "add", path: "/seo/description", value: "<50-160 char summary of the page>" }],
		});
	} else if (description.length < SEO_DESCRIPTION_RANGE.min || description.length > SEO_DESCRIPTION_RANGE.max) {
		errors.push({
			code: "SEO_DESCRIPTION_LENGTH",
			check: "seo",
			pointer: "/seo/description",
			message: `SEO description is ${description.length} chars (needs ${SEO_DESCRIPTION_RANGE.min}-${SEO_DESCRIPTION_RANGE.max})`,
		});
	}
	const canonical = page.seo.canonical?.trim();
	if (canonical && !/^https?:\/\/[^\s]+$/i.test(canonical) && !/^\/[^\s]*$/.test(canonical)) {
		errors.push({
			code: "SEO_CANONICAL_INVALID",
			check: "seo",
			pointer: "/seo/canonical",
			message: "Canonical must be an absolute http(s) URL or a root-relative path",
		});
	}
	if (!page.seo.ogImage) {
		warnings.push({
			code: "SEO_OG_IMAGE_MISSING",
			check: "seo",
			pointer: "/seo/ogImage",
			message: "No Open Graph image; social shares will fall back to defaults",
		});
	}

	sortViolations(errors);
	sortViolations(warnings);
	const score = Math.max(0, 100 - errors.length * ERROR_WEIGHT - warnings.length * WARNING_WEIGHT);
	const checkNames: PolicyCheck[] = ["schema", "structure", "design", "seo", "media-alt", "links", "facts"];
	const checks = Object.fromEntries(
		checkNames.map((name) => {
			if (errors.some((error) => error.check === name)) return [name, "fail"];
			if (warnings.some((warning) => warning.check === name)) return [name, "warn"];
			return [name, "pass"];
		}),
	) as Record<PolicyCheck, "pass" | "fail" | "warn">;

	return { pass: errors.length === 0, score, errors, warnings, compactReason: buildCompactReason(score, errors), checks };
}

function pushFactViolation(
	factKey: string,
	facts: FactValues,
	sectionId: string,
	pointer: string,
	errors: PolicyViolation[],
): void {
	if (!Object.hasOwn(facts, factKey)) {
		errors.push({
			code: "FACT_MISSING",
			check: "facts",
			sectionId,
			pointer,
			message: `Canonical fact "facts.${factKey}" does not exist`,
		});
	} else if (isEmptyFact(facts[factKey])) {
		errors.push({
			code: "FACT_EMPTY",
			check: "facts",
			sectionId,
			pointer,
			message: `Canonical fact "facts.${factKey}" is empty`,
		});
	}
}

function closestPath(target: string, candidates: readonly string[]): string {
	let best = "/";
	let bestScore = Number.POSITIVE_INFINITY;
	for (const candidate of [...candidates].sort()) {
		const score = levenshtein(target, candidate);
		if (score < bestScore) {
			best = candidate;
			bestScore = score;
		}
	}
	return best;
}

function levenshtein(a: string, b: string): number {
	const row = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		let prev = row[0] ?? 0;
		row[0] = i;
		for (let j = 1; j <= b.length; j++) {
			const temp = row[j] ?? 0;
			row[j] = Math.min((row[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
			prev = temp;
		}
	}
	return row[b.length] ?? 0;
}

