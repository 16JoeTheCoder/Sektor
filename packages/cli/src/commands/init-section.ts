/** `sektor init-section <type-slug>` — scaffold a fully compliant section folder. */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { SECTION_TYPE_PATTERN } from "@sektor/core";

export interface InitSectionResult {
	ok: boolean;
	dir: string;
	files: string[];
	error?: string;
}

function pascal(slug: string): string {
	return slug
		.split("-")
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join("");
}

function title(slug: string): string {
	return slug
		.split("-")
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join(" ");
}

export function sectionTemplates(slug: string): Record<string, string> {
	const name = pascal(slug);
	return {
		"schema.ts": `import { z } from "zod";

export const schema = z.object({
	eyebrow: z.string().max(60).optional(),
	heading: z.string().min(3).max(100),
	body: z.string().max(400).optional(),
	cta: z.object({ label: z.string().min(1).max(40), href: z.string().min(1).max(300) }).optional(),
});

export type Props = z.infer<typeof schema>;

export const meta = {
	type: "${slug}",
	version: 1,
	summary: "${title(slug)} section (edit this one-line summary; it appears in the L0 brief).",
	allowedTokens: ["--token-bg", "--token-fg", "--token-muted", "--token-accent"],
};
`,
		"defaults.ts": `import type { Props } from "./schema";

export const defaults: Props = {
	heading: "${title(slug)}",
	body: "Describe what this section communicates in one or two sentences.",
};
`,
		"migrate.ts": `import type { SectionMigrations } from "@sektor/core";

/**
 * Upcasters keyed by the version they PRODUCE: { 2: (v1Props) => v2Props }.
 * When you bump meta.version, add the step here and a v(N-1) sample to \`fixtures\`.
 */
export const migrations: SectionMigrations = {};

export const fixtures = {};
`,
		"Component.astro": `---
import type { Props as SectionProps } from "./schema";

type Props = SectionProps;
const { eyebrow, heading, body, cta } = Astro.props;
---

<section class="bg-bg text-fg">
	<div class="mx-auto max-w-6xl px-6 py-20 md:py-28">
		{eyebrow && <p class="mb-4 text-sm font-semibold tracking-[0.18em] text-accent uppercase">{eyebrow}</p>}
		<h2 class="font-display text-4xl leading-tight tracking-tight text-balance">{heading}</h2>
		{body && <p class="mt-4 max-w-2xl text-lg leading-relaxed text-muted">{body}</p>}
		{cta && (
			<a href={cta.href} class="mt-8 inline-flex min-h-11 items-center rounded-full bg-accent px-6 font-semibold text-accent-fg">
				{cta.label}
			</a>
		)}
	</div>
</section>
`,
		"Preview.tsx": `import type { Props } from "./schema";

/** React 19 admin mirror of Component.astro — keep markup and classes in sync. */
export default function ${name}Preview({ eyebrow, heading, body, cta }: Props) {
	return (
		<section className="bg-bg text-fg">
			<div className="mx-auto max-w-6xl px-6 py-20 md:py-28">
				{eyebrow ? <p className="mb-4 text-sm font-semibold tracking-[0.18em] text-accent uppercase">{eyebrow}</p> : null}
				<h2 className="font-display text-4xl leading-tight tracking-tight text-balance">{heading}</h2>
				{body ? <p className="mt-4 max-w-2xl text-lg leading-relaxed text-muted">{body}</p> : null}
				{cta ? (
					<a href={cta.href} className="mt-8 inline-flex min-h-11 items-center rounded-full bg-accent px-6 font-semibold text-accent-fg">
						{cta.label}
					</a>
				) : null}
			</div>
		</section>
	);
}
`,
	};
}

export function initSection(root: string, slug: string): InitSectionResult {
	const dir = resolve(root, "src", "sections", slug);
	if (!SECTION_TYPE_PATTERN.test(slug)) {
		return { ok: false, dir, files: [], error: `"${slug}" is not a valid section slug (lowercase letters, digits, dashes; 2-48 chars)` };
	}
	if (existsSync(dir)) return { ok: false, dir, files: [], error: `${dir} already exists` };
	mkdirSync(dir, { recursive: true });
	const files = Object.entries(sectionTemplates(slug));
	for (const [file, body] of files) writeFileSync(join(dir, file), body);
	return { ok: true, dir, files: files.map(([file]) => file) };
}
