/**
 * Dual-surface serializers: deterministic Markdown rendered straight from typed
 * `Section[]` JSON (zero HTML noise) and `llms.txt` / `llms-full.txt` generation.
 */
import type { PageDocument, Section, SectionRegistryMap } from "../contracts/section.js";
import { isPlainObject } from "../util/json.js";

const HEADING_KEYS = ["headline", "heading", "title", "name"] as const;
const EYEBROW_KEYS = ["eyebrow", "kicker", "badge", "label"] as const;
const BODY_KEYS = ["subheadline", "subtitle", "tagline", "description", "body", "text", "copy", "summary"] as const;
const PRICE_KEYS = ["price", "amount", "cost"] as const;
const ITEM_TITLE_KEYS = ["title", "name", "label", "heading", "question"] as const;
const ITEM_BODY_KEYS = ["description", "body", "text", "answer", "summary", "detail"] as const;

/** Strip HTML tags/entities and collapse whitespace. */
export function plainText(value: string): string {
	return value
		.replace(/<[^>]*>/g, " ")
		.replace(/&nbsp;/g, " ")
		.replace(/&amp;/g, "&")
		.replace(/&lt;|&gt;/g, " ")
		.replace(/[<>]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function firstString(record: Record<string, unknown>, keys: readonly string[]): { key: string; value: string } | undefined {
	for (const key of keys) {
		const value = record[key];
		if (typeof value === "string" && plainText(value).length > 0) return { key, value: plainText(value) };
		if (typeof value === "number") return { key, value: String(value) };
	}
	return undefined;
}

function isLink(value: unknown): value is { label: string; href: string } {
	return isPlainObject(value) && typeof value.label === "string" && typeof value.href === "string";
}

function isImage(value: unknown): value is { src: string; alt?: string } {
	return isPlainObject(value) && typeof value.src === "string";
}

function linkMd(link: { label: string; href: string }): string {
	return `[${plainText(link.label)}](${link.href.replace(/\s/g, "%20")})`;
}

function itemLine(item: unknown): string | undefined {
	if (typeof item === "string") return `- ${plainText(item)}`;
	if (typeof item === "number" || typeof item === "boolean") return `- ${String(item)}`;
	if (!isPlainObject(item)) return undefined;
	if (isLink(item)) return `- ${linkMd(item)}`;
	const title = firstString(item, ITEM_TITLE_KEYS);
	const body = firstString(item, ITEM_BODY_KEYS);
	const price = firstString(item, PRICE_KEYS);
	const parts: string[] = [];
	if (title) parts.push(`**${title.value}**`);
	if (price) {
		const period = typeof item.period === "string" ? `/${plainText(item.period)}` : "";
		const currency = typeof item.currency === "string" ? plainText(item.currency) : "";
		parts.push(`${currency}${price.value}${period}`);
	}
	if (body) parts.push(body.value);
	const nested = Object.entries(item)
		.filter(([, value]) => Array.isArray(value) && value.every((entry) => typeof entry === "string"))
		.flatMap(([, value]) => (value as string[]).map((entry) => plainText(entry)));
	let line = parts.length > 0 ? `- ${parts.join(" — ")}` : undefined;
	if (nested.length > 0) line = `${line ?? "-"}\n${nested.map((entry) => `  - ${entry}`).join("\n")}`;
	const cta = Object.values(item).find(isLink);
	if (cta && line) line = `${line} ${linkMd(cta)}`;
	return line;
}

/** Generic, deterministic section -> Markdown renderer. */
export function genericSectionMarkdown(section: Section, headingLevel = 2): string {
	const props = section.props;
	const lines: string[] = [];
	const consumed = new Set<string>();
	const eyebrow = firstString(props, EYEBROW_KEYS);
	const heading = firstString(props, HEADING_KEYS);
	if (eyebrow && eyebrow.key !== heading?.key) {
		lines.push(`*${eyebrow.value}*`);
		consumed.add(eyebrow.key);
	}
	if (heading) {
		lines.push(`${"#".repeat(Math.min(6, headingLevel))} ${heading.value}`);
		consumed.add(heading.key);
	}
	for (const key of BODY_KEYS) {
		const value = props[key];
		if (typeof value === "string" && plainText(value).length > 0) {
			lines.push(plainText(value));
			consumed.add(key);
		}
	}
	const rest = Object.keys(props)
		.filter((key) => !consumed.has(key))
		.sort();
	const links: string[] = [];
	for (const key of rest) {
		const value = props[key];
		if (isLink(value)) {
			links.push(linkMd(value));
		} else if (isImage(value)) {
			const alt = typeof value.alt === "string" ? plainText(value.alt) : "";
			lines.push(`![${alt}](${value.src})`);
		} else if (typeof value === "string" && /\s/.test(value.trim()) && plainText(value).length >= 12) {
			// Free-text props outside the well-known keys (e.g. a pricing `note`) are content too.
			lines.push(plainText(value));
		} else if (Array.isArray(value)) {
			if (value.every(isLink)) {
				links.push(...value.map(linkMd));
				continue;
			}
			const items = value.map(itemLine).filter((line): line is string => line !== undefined);
			if (items.length > 0) lines.push(items.join("\n"));
		}
	}
	if (links.length > 0) lines.push(links.join(" · "));
	for (const child of section.children ?? []) {
		const childMd = genericSectionMarkdown(child, headingLevel + 1);
		if (childMd.length > 0) lines.push(childMd);
	}
	return lines.join("\n\n");
}

export function serializeSectionToMarkdown(section: Section, registry?: SectionRegistryMap): string {
	const definition = registry?.get(section.type);
	if (definition?.toMarkdown) {
		const custom = definition.toMarkdown(section.props);
		const childMd = (section.children ?? []).map((child) => serializeSectionToMarkdown(child, registry));
		return [custom.replace(/<[^>]*>/g, "").trim(), ...childMd]
			.filter((part) => part.length > 0)
			.join("\n\n");
	}
	return genericSectionMarkdown(section);
}

/**
 * Render a page to Markdown. `resolvedSections` should already have canonical facts
 * applied (see `resolvePageFacts`); this function performs no I/O.
 */
export function serializePageToMarkdown(
	page: Pick<PageDocument, "title" | "seo">,
	resolvedSections: readonly Section[],
	registry?: SectionRegistryMap,
): string {
	const parts = [`# ${plainText(page.title)}`];
	const description = page.seo.description ? plainText(page.seo.description) : "";
	if (description.length > 0) parts.push(`> ${description}`);
	for (const section of resolvedSections) {
		const md = serializeSectionToMarkdown(section, registry);
		if (md.length > 0) parts.push(md);
	}
	return `${parts.join("\n\n")}\n`;
}

export interface LlmsSite {
	name: string;
	description: string;
	url: string;
}

export interface LlmsPage {
	title: string;
	path: string;
	description?: string | undefined;
}

function absolute(url: string, path: string): string {
	return `${url.replace(/\/+$/, "")}${path.startsWith("/") ? path : `/${path}`}`;
}

/** `/llms.txt` per llmstxt.org: H1, blockquote summary, then a link list of pages. */
export function generateLlmsTxt(site: LlmsSite, pages: readonly LlmsPage[]): string {
	const lines = [`# ${plainText(site.name)}`, "", `> ${plainText(site.description)}`, "", "## Pages", ""];
	for (const page of [...pages].sort((a, b) => a.path.localeCompare(b.path))) {
		const description = page.description ? `: ${plainText(page.description)}` : "";
		lines.push(`- [${plainText(page.title)}](${absolute(site.url, page.path)})${description}`);
	}
	lines.push("", "## Agent access", "", `- Markdown: request any page with \`Accept: text/markdown\``);
	lines.push(`- Full dump: ${absolute(site.url, "/llms-full.txt")}`);
	return `${lines.join("\n")}\n`;
}

/** `/llms-full.txt`: every published page rendered to Markdown, separated by rules. */
export function generateLlmsFullTxt(site: LlmsSite, pages: ReadonlyArray<{ path: string; markdown: string }>): string {
	const header = `# ${plainText(site.name)}\n\n> ${plainText(site.description)}\n`;
	const bodies = [...pages]
		.sort((a, b) => a.path.localeCompare(b.path))
		.map((page) => `Source: ${absolute(site.url, page.path)}\n\n${page.markdown.trim()}\n`);
	return [header, ...bodies].join("\n---\n\n");
}
