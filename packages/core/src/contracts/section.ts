import { z } from "zod";

import { SectionDefinitionError } from "../errors.js";
import { SECTION_ID_PATTERN } from "../util/id.js";

/** Maximum nesting depth for `children` (root sections are depth 1). */
export const MAX_SECTION_DEPTH = 3;
export const SECTION_SUMMARY_MAX = 120;
export const SECTION_TYPE_PATTERN = /^[a-z][a-z0-9-]{1,47}$/;
export const FACT_KEY_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
export const FACT_REF_PATTERN = /^facts\.([a-z][a-z0-9_]{0,63})$/;

export type TokenMap = Record<string, string>;

export interface SectionResponsiveStyles {
	sm?: TokenMap | undefined;
	md?: TokenMap | undefined;
	lg?: TokenMap | undefined;
}

export interface SectionStyles {
	tokens?: TokenMap | undefined;
	responsive?: SectionResponsiveStyles | undefined;
}

export type SectionSource = "human" | "agent" | "plugin";

export interface SectionMeta {
	source: SectionSource;
	createdBy?: string | undefined;
	updatedAt: string;
}

export interface Section {
	id: string;
	type: string;
	version: number;
	props: Record<string, unknown>;
	children?: Section[] | undefined;
	styles?: SectionStyles | undefined;
	/** JSON Pointer into `props` (e.g. `/plans/1/price`) -> `facts.<key>`. */
	dataBindings?: Record<string, string> | undefined;
	meta: SectionMeta;
}

export interface PageSeo {
	title?: string | undefined;
	description?: string | undefined;
	canonical?: string | undefined;
	ogImage?: string | undefined;
}

export interface PageDocument {
	slug: string;
	title: string;
	status?: string | undefined;
	seo: PageSeo;
	sections: Section[];
}

const tokenMapSchema = z.record(z.string(), z.string());

export const SectionStylesSchema = z
	.object({
		tokens: tokenMapSchema.optional(),
		responsive: z
			.object({
				sm: tokenMapSchema.optional(),
				md: tokenMapSchema.optional(),
				lg: tokenMapSchema.optional(),
			})
			.strict()
			.optional(),
	})
	.strict();

export const SectionMetaSchema = z
	.object({
		source: z.enum(["human", "agent", "plugin"]),
		createdBy: z.string().max(200).optional(),
		updatedAt: z.string().datetime({ offset: true }),
	})
	.strict();

export const SectionSchema: z.ZodType<Section> = z.lazy(() =>
	z
		.object({
			id: z.string().regex(SECTION_ID_PATTERN, "Section id must be 4-64 url-safe chars"),
			type: z.string().regex(SECTION_TYPE_PATTERN, "Section type must be a lowercase folder slug"),
			version: z.number().int().positive(),
			props: z.record(z.string(), z.unknown()),
			children: z.array(SectionSchema).optional(),
			styles: SectionStylesSchema.optional(),
			dataBindings: z.record(z.string(), z.string().regex(FACT_REF_PATTERN)).optional(),
			meta: SectionMetaSchema,
		})
		.strict(),
);

export const PageSeoSchema = z
	.object({
		title: z.string().optional(),
		description: z.string().optional(),
		canonical: z.string().optional(),
		ogImage: z.string().optional(),
	})
	.strict();

export const PageDocumentSchema: z.ZodType<PageDocument> = z
	.object({
		slug: z.string().min(1),
		title: z.string(),
		status: z.string().optional(),
		seo: PageSeoSchema,
		sections: z.array(SectionSchema),
	})
	.strict();

/** A blueprint slot: a named value the caller fills, injected into template sections. */
export const BlueprintSlotSchema = z
	.object({
		key: z.string().regex(/^[a-z][a-zA-Z0-9_]*$/),
		label: z.string(),
		type: z.enum(["string", "text", "url", "number", "boolean"]),
		required: z.boolean(),
		maxLength: z.number().int().positive().optional(),
	})
	.strict();

export const BlueprintTemplateSectionSchema = z
	.object({
		type: z.string().regex(SECTION_TYPE_PATTERN),
		/** Props merged over the section's defaults. String values may contain `{{slot.<key>}}`. */
		props: z.record(z.string(), z.unknown()),
		dataBindings: z.record(z.string(), z.string().regex(FACT_REF_PATTERN)).optional(),
	})
	.strict();

export const BlueprintDefinitionSchema = z
	.object({
		slug: z.string().regex(/^[a-z][a-z0-9-]{1,63}$/),
		title: z.string().min(1).max(120),
		description: z.string().max(300),
		slots: z.array(BlueprintSlotSchema),
		seo: z
			.object({
				title: z.string().optional(),
				description: z.string().optional(),
			})
			.strict(),
		sections: z.array(BlueprintTemplateSectionSchema).min(1),
	})
	.strict();

export type BlueprintSlot = z.infer<typeof BlueprintSlotSchema>;
export type BlueprintTemplateSection = z.infer<typeof BlueprintTemplateSectionSchema>;
export type BlueprintDefinition = z.infer<typeof BlueprintDefinitionSchema>;

/** Ordered upcasters keyed by the version they produce (`{ 2: v1 => v2 }`). */
export type SectionMigrations = Readonly<
	Record<number, (prev: Record<string, unknown>) => Record<string, unknown>>
>;

export type AnyZodObject = z.ZodObject;

export interface SectionDefinitionInput<TSchema extends AnyZodObject> {
	type: string;
	version: number;
	/** One-line catalog summary for the L0 brief (<= 120 chars). */
	summary: string;
	schema: TSchema;
	/** Whitelisted `--token-*` custom properties a section may override. */
	allowedTokens: readonly string[];
	defaults: z.input<TSchema>;
	migrations?: SectionMigrations;
	/** Per-section gzip budget for client islands, in KB. Defaults to the global 45 KB budget. */
	islandBudgetKb?: number;
	/** Optional Markdown renderer; generic serializer is used when absent. */
	toMarkdown?: (props: z.output<TSchema>) => string;
}

export interface SectionDefinition<TSchema extends AnyZodObject = AnyZodObject> {
	readonly type: string;
	readonly version: number;
	readonly summary: string;
	readonly schema: TSchema;
	readonly allowedTokens: readonly string[];
	readonly defaults: z.output<TSchema>;
	readonly migrations: SectionMigrations;
	readonly islandBudgetKb: number | undefined;
	readonly toMarkdown: ((props: z.output<TSchema>) => string) | undefined;
}

/** Erased definition for registries holding heterogeneous section types. */
export interface AnySectionDefinition {
	readonly type: string;
	readonly version: number;
	readonly summary: string;
	readonly schema: AnyZodObject;
	readonly allowedTokens: readonly string[];
	readonly defaults: Record<string, unknown>;
	readonly migrations: SectionMigrations;
	readonly islandBudgetKb: number | undefined;
	readonly toMarkdown: ((props: Record<string, unknown>) => string) | undefined;
}

export type SectionRegistryMap = ReadonlyMap<string, AnySectionDefinition>;

export const GLOBAL_ISLAND_BUDGET_KB = 45;

/**
 * Define a typed section. Validates the definition eagerly so broken sections fail
 * at import time (and in `sektor validate`), never at request time.
 */
export function defineSection<TSchema extends AnyZodObject>(
	input: SectionDefinitionInput<TSchema>,
): SectionDefinition<TSchema> {
	const problems: string[] = [];
	if (!SECTION_TYPE_PATTERN.test(input.type)) problems.push(`type "${input.type}" is not a lowercase folder slug`);
	if (!Number.isInteger(input.version) || input.version < 1) problems.push("version must be a positive integer");
	if (input.summary.length === 0 || input.summary.length > SECTION_SUMMARY_MAX) {
		problems.push(`summary must be 1-${SECTION_SUMMARY_MAX} chars (got ${input.summary.length})`);
	}
	for (const token of input.allowedTokens) {
		if (!token.startsWith("--token-")) problems.push(`allowedTokens entry "${token}" must start with --token-`);
	}
	const migrations = input.migrations ?? {};
	for (const key of Object.keys(migrations)) {
		const target = Number(key);
		if (!Number.isInteger(target) || target < 2 || target > input.version) {
			problems.push(`migration key ${key} must target a version in 2..${input.version}`);
		}
	}
	for (let target = 2; target <= input.version; target++) {
		if (typeof migrations[target] !== "function") problems.push(`missing migration producing v${target}`);
	}
	if (input.islandBudgetKb !== undefined && !(input.islandBudgetKb > 0)) {
		problems.push("islandBudgetKb must be positive");
	}
	const parsed = input.schema.safeParse(input.defaults);
	if (!parsed.success) {
		problems.push(
			...parsed.error.issues.map((issue) => `defaults${formatIssuePath(issue.path)}: ${issue.message}`),
		);
	}
	if (problems.length > 0 || !parsed.success) {
		throw new SectionDefinitionError(`Section "${input.type}" is invalid: ${problems.join("; ")}`, {
			sectionType: input.type,
			problems,
		});
	}
	return Object.freeze({
		type: input.type,
		version: input.version,
		summary: input.summary,
		schema: input.schema,
		allowedTokens: Object.freeze([...input.allowedTokens]),
		defaults: parsed.data,
		migrations: Object.freeze({ ...migrations }),
		islandBudgetKb: input.islandBudgetKb,
		toMarkdown: input.toMarkdown,
	});
}

/** Widen a typed definition into the registry-erased form. */
export function eraseSection<TSchema extends AnyZodObject>(
	definition: SectionDefinition<TSchema>,
): AnySectionDefinition {
	const toMarkdown = definition.toMarkdown;
	return {
		type: definition.type,
		version: definition.version,
		summary: definition.summary,
		schema: definition.schema,
		allowedTokens: definition.allowedTokens,
		defaults: definition.defaults as Record<string, unknown>,
		migrations: definition.migrations,
		islandBudgetKb: definition.islandBudgetKb,
		toMarkdown: toMarkdown
			? (props: Record<string, unknown>) => toMarkdown(definition.schema.parse(props))
			: undefined,
	};
}

export function createRegistryMap(definitions: readonly AnySectionDefinition[]): SectionRegistryMap {
	const map = new Map<string, AnySectionDefinition>();
	for (const definition of definitions) {
		if (map.has(definition.type)) {
			throw new SectionDefinitionError(`Duplicate section type "${definition.type}"`, {
				sectionType: definition.type,
			});
		}
		map.set(definition.type, definition);
	}
	return map;
}

export function formatIssuePath(path: ReadonlyArray<PropertyKey>): string {
	if (path.length === 0) return "";
	return `/${path.map((segment) => String(segment).replace(/~/g, "~0").replace(/\//g, "~1")).join("/")}`;
}

/** Walk every section (depth-first, pre-order) with its JSON Pointer inside the page. */
export function walkSections(
	sections: readonly Section[],
	visit: (section: Section, pointer: string, depth: number) => void,
	basePointer = "/sections",
	depth = 1,
): void {
	sections.forEach((section, index) => {
		const pointer = `${basePointer}/${index}`;
		visit(section, pointer, depth);
		if (section.children && section.children.length > 0) {
			walkSections(section.children, visit, `${pointer}/children`, depth + 1);
		}
	});
}

export function findSection(
	sections: readonly Section[],
	sectionId: string,
): { section: Section; pointer: string; depth: number } | undefined {
	let found: { section: Section; pointer: string; depth: number } | undefined;
	walkSections(sections, (section, pointer, depth) => {
		if (!found && section.id === sectionId) found = { section, pointer, depth };
	});
	return found;
}
