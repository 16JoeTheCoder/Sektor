/**
 * Pass 4 conservative, zero-dependency static `.astro` page metadata extractor.
 * Parses frontmatter/HTML metadata, primary H1, lead paragraph, and local <img> refs
 * into a draft `Section[]` seed candidate without modifying the original `.astro` file.
 */
import type { Section } from "../contracts/section.js";

export interface ExtractedImageRef {
	src: string;
	alt: string;
	isLocal: boolean;
}

export interface AdoptedPageProposal {
	sourceFile: string;
	slug: string;
	status: "draft";
	title: string;
	description: string;
	headline: string;
	leadParagraph: string;
	images: ExtractedImageRef[];
	sections: Section[];
	warnings: string[];
}

function decodeHtmlEntities(input: string): string {
	return input
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#39;|&apos;/g, "'")
		.replace(/&nbsp;/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function stripTags(html: string): string {
	return decodeHtmlEntities(html.replace(/<[^>]+>/g, " "));
}

function stripNonContentBlocks(html: string): string {
	return html
		.replace(/<!--[\s\S]*?-->/g, "")
		.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
		.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");
}

function deriveSlug(filePath: string): string {
	const normalized = filePath.replace(/\\/g, "/");
	const pagesIdx = normalized.lastIndexOf("/src/pages/");
	let rel = pagesIdx >= 0 ? normalized.slice(pagesIdx + "/src/pages/".length) : normalized.replace(/^src\/pages\//, "");
	rel = rel.replace(/\.astro$/i, "");
	rel = rel.replace(/\/index$/i, "");
	if (rel === "index" || rel === "") return "home";
	return (
		rel
			.toLowerCase()
			.replace(/[^a-z0-9/_-]+/g, "-")
			.replace(/\//g, "-")
			.replace(/-+/g, "-")
			.replace(/^-|-$/g, "") || "adopted-page"
	);
}

function parseFrontmatterStrings(frontmatter: string): Record<string, string> {
	const vars: Record<string, string> = {};
	const declRe =
		/\b(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|`([^`\\]*(?:\\.[^`\\]*)*)`)/g;
	for (const match of frontmatter.matchAll(declRe)) {
		const name = match[1];
		const raw = match[2] ?? match[3] ?? match[4];
		if (name && raw !== undefined && !raw.includes("${")) {
			vars[name] = raw.replace(/\\(["'`\\])/g, "$1").trim();
		}
	}
	return vars;
}

function resolveExpression(raw: string, vars: Readonly<Record<string, string>>): string {
	const trimmed = raw.trim();
	const exprMatch = /^\{\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\}$/.exec(trimmed);
	if (exprMatch?.[1]) {
		return Object.hasOwn(vars, exprMatch[1]) ? (vars[exprMatch[1]] ?? "") : "";
	}
	if (trimmed.includes("{") && trimmed.includes("}")) return "";
	return trimmed;
}

function extractAttr(tag: string, attrName: string, vars: Readonly<Record<string, string>>): string | null {
	// Require leading whitespace or tag boundary so `data-src` never matches `src`.
	const quotedRe = new RegExp(`(?:^|[\\s<])${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
	const quoted = quotedRe.exec(tag);
	if (quoted) return decodeHtmlEntities(quoted[1] ?? quoted[2] ?? "");
	const exprRe = new RegExp(`(?:^|[\\s<])${attrName}\\s*=\\s*\\{\\s*([A-Za-z_$][A-Za-z0-9_$]*)\\s*\\}`, "i");
	const expr = exprRe.exec(tag);
	if (expr?.[1] && Object.hasOwn(vars, expr[1])) return vars[expr[1]] ?? null;
	return null;
}

function extractMetaDescription(body: string, vars: Readonly<Record<string, string>>): string {
	const metaRe = /<meta\b[^>]*>/gi;
	for (const match of body.matchAll(metaRe)) {
		const tag = match[0];
		const name = extractAttr(tag, "name", vars);
		if (name?.toLowerCase() === "description") {
			const content = extractAttr(tag, "content", vars);
			if (content) return content;
		}
	}
	const layoutRe = /<[A-Z][A-Za-z0-9]*Layout\b[^>]*>/g;
	for (const match of body.matchAll(layoutRe)) {
		const desc = extractAttr(match[0], "description", vars);
		if (desc) return desc;
	}
	return vars.description ?? vars.metaDescription ?? "";
}

function extractTitle(body: string, vars: Readonly<Record<string, string>>): string {
	const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(body);
	if (titleMatch?.[1]) {
		const resolved = resolveExpression(stripTags(titleMatch[1]), vars);
		if (resolved) return resolved;
	}
	const layoutRe = /<[A-Z][A-Za-z0-9]*Layout\b[^>]*>/g;
	for (const match of body.matchAll(layoutRe)) {
		const title = extractAttr(match[0], "title", vars);
		if (title) return title;
	}
	return vars.title ?? vars.pageTitle ?? "";
}

function extractImages(body: string, vars: Readonly<Record<string, string>>): ExtractedImageRef[] {
	const images: ExtractedImageRef[] = [];
	const imgRe = /<img\b[^>]*>/gi;
	for (const match of body.matchAll(imgRe)) {
		const tag = match[0];
		const src = extractAttr(tag, "src", vars);
		if (!src) continue;
		const alt = extractAttr(tag, "alt", vars) ?? "";
		const isLocal = !/^(?:https?:|data:|\/\/)/i.test(src) && !src.startsWith("/_emdash/");
		images.push({ src, alt, isLocal });
	}
	return images;
}

/**
 * Conservatively extracts page metadata, primary H1, lead paragraph, and local `<img>`
 * references from a static `.astro` file into a draft `Section[]` seed proposal.
 */
export function extractStaticAstroPage(source: string, filePath: string, nowIso = "2026-12-01T00:00:00.000Z"): AdoptedPageProposal {
	const warnings: string[] = [];
	const fmMatch = /^\s*---(?:\r?\n([\s\S]*?))?\r?\n---/.exec(source);
	const frontmatter = fmMatch?.[1] ?? "";
	const rawBody = fmMatch ? source.slice(fmMatch[0].length) : source;
	const hasInlineScript = /<script\b/i.test(rawBody);
	const body = stripNonContentBlocks(rawBody);
	const vars = parseFrontmatterStrings(frontmatter);

	const slug = deriveSlug(filePath);
	const title = extractTitle(body, vars);
	const description = extractMetaDescription(body, vars);

	const h1Match = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(body);
	const rawH1 = h1Match?.[1] ? resolveExpression(stripTags(h1Match[1]), vars) : "";
	const headline = rawH1 || title || slug.replace(/-/g, " ");

	// Prefer the first paragraph after <h1> if present, else the first <p> in body.
	const afterH1 = h1Match ? body.slice((h1Match.index ?? 0) + h1Match[0].length) : body;
	const pMatch = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(afterH1) ?? /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(body);
	const rawP = pMatch?.[1] ? resolveExpression(stripTags(pMatch[1]), vars) : "";
	const leadParagraph = rawP || description || `Draft section extracted from ${filePath}.`;

	const images = extractImages(body, vars);

	if (!title) warnings.push("No <title> or Layout title prop detected; defaulted from headline/slug.");
	if (!description) warnings.push('No <meta name="description"> detected; review SEO excerpt before publishing.');
	if (!rawH1) warnings.push("No <h1> element detected; headline fell back to title/slug.");
	const localImageCount = images.filter((img) => img.isLocal).length;
	if (localImageCount > 0) {
		warnings.push(
			`Found ${localImageCount} local <img> reference(s); run \`sektor media ingest ./public --rewrite-public\` to register them in EmDash Media.`,
		);
	}
	if (hasInlineScript) {
		warnings.push("Source .astro file contains inline <script> logic that requires manual migration into a typed section island.");
	}

	const safeSlugId = slug.replace(/[^a-z0-9]/g, "").slice(0, 12) || "page";
	const heroProps: Record<string, unknown> = {
		headline,
		subheadline: leadParagraph,
		align: "left",
	};
	const firstImage = images[0];
	if (firstImage) {
		heroProps.image = {
			src: firstImage.src,
			alt: firstImage.alt || headline,
		};
	}

	const sections: Section[] = [
		{
			id: `hero_${safeSlugId}01`,
			type: "hero",
			version: 2,
			props: heroProps,
			meta: {
				source: "plugin",
				updatedAt: nowIso,
			},
		},
	];

	return {
		sourceFile: filePath,
		slug,
		status: "draft",
		title: title || headline,
		description: description || leadParagraph,
		headline,
		leadParagraph,
		images,
		sections,
		warnings,
	};
}
