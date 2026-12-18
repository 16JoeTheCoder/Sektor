/**
 * Auto-discovery section registry. Consumes `import.meta.glob` maps from the host
 * site's `src/sections/<type>/` folders and audits registry health (drift alerts).
 *
 * Folder contract per section:
 *   schema.ts      -> `export const schema = z.object(...)` + `export const meta = { type, version, summary, allowedTokens, islandBudgetKb? }`
 *   defaults.ts    -> `export const defaults = {...}` (validated against schema)
 *   migrate.ts     -> `export const migrations = { 2: (v1) => v2, ... }`
 *   Component.astro (public SSR) and Preview.tsx (React 19 admin mirror)
 */
import {
	SectionDefinitionError,
	createRegistryMap,
	defineSection,
	eraseSection,
	errorMessage,
	type AnySectionDefinition,
	type SectionMigrations,
	type SectionRegistryMap,
} from "@sektor/core";
import { z } from "zod";

export type SectionFileKind = "schema" | "component" | "preview" | "defaults" | "migrate";

export const SECTION_FILES: Readonly<Record<SectionFileKind, string>> = {
	schema: "schema.ts",
	component: "Component.astro",
	preview: "Preview.tsx",
	defaults: "defaults.ts",
	migrate: "migrate.ts",
};

export type RegistryDriftCode =
	| "MISSING_SCHEMA"
	| "MISSING_COMPONENT"
	| "MISSING_PREVIEW"
	| "MISSING_DEFAULTS"
	| "MISSING_MIGRATE"
	| "INVALID_SCHEMA_MODULE"
	| "INVALID_DEFAULTS"
	| "BROKEN_MIGRATION_CHAIN"
	| "TYPE_MISMATCH"
	| "ORPHANED_FILE";

export interface RegistryDriftAlert {
	code: RegistryDriftCode;
	severity: "error" | "warning";
	sectionType: string;
	filePath: string;
	message: string;
}

/** Glob map: path -> eager module namespace OR lazy loader function. */
export type GlobMap = Readonly<Record<string, unknown>>;

/** Omitting a map skips that file kind's presence audit (e.g. the admin bundle omits components). */
export interface SectionRegistryInput {
	schemas: GlobMap;
	components?: GlobMap;
	previews?: GlobMap;
	defaults?: GlobMap;
	migrations?: GlobMap;
	/** Folder prefix used in drift messages (default `src/sections`). */
	baseDir?: string;
}

export interface SectionFilePresence {
	schema: boolean;
	component: boolean;
	preview: boolean;
	defaults: boolean;
	migrate: boolean;
}

export interface SektorSectionRegistry {
	definitions: SectionRegistryMap;
	files: Readonly<Record<string, SectionFilePresence>>;
	drift: readonly RegistryDriftAlert[];
	/** Raw module values keyed by section type (Component/Preview loaders stay lazy). */
	components: Readonly<Record<string, unknown>>;
	previews: Readonly<Record<string, unknown>>;
}

const SECTION_PATH = /sections\/([^/]+)\/(schema\.ts|Component\.astro|Preview\.tsx|defaults\.ts|migrate\.ts)$/;

export const SectionManifestSchema = z
	.object({
		type: z.string(),
		version: z.number().int().positive(),
		summary: z.string(),
		allowedTokens: z.array(z.string()),
		islandBudgetKb: z.number().positive().optional(),
	})
	.strict();

export type SectionManifest = z.infer<typeof SectionManifestSchema>;

function folderOf(path: string): string | undefined {
	return SECTION_PATH.exec(path.replace(/\\/g, "/"))?.[1];
}

function indexByFolder(map: GlobMap | undefined): Map<string, { path: string; value: unknown }> {
	const out = new Map<string, { path: string; value: unknown }>();
	for (const [path, value] of Object.entries(map ?? {})) {
		const folder = folderOf(path);
		if (folder) out.set(folder, { path, value });
	}
	return out;
}

/** Structural check (not instanceof) so schemas from a different zod module instance still register. */
function isZodObject(value: unknown): value is z.ZodObject {
	if (value instanceof z.ZodObject) return true;
	if (value === null || typeof value !== "object") return false;
	const candidate = value as { safeParse?: unknown; shape?: unknown; def?: { type?: unknown } };
	return typeof candidate.safeParse === "function" && typeof candidate.shape === "object" && candidate.def?.type === "object";
}

function moduleExport(module: unknown, name: string): unknown {
	if (module === null || typeof module !== "object") return undefined;
	return (module as Record<string, unknown>)[name];
}

function isMigrations(value: unknown): value is SectionMigrations {
	if (value === null || typeof value !== "object") return false;
	return Object.values(value).every((step) => typeof step === "function");
}

export function createSectionRegistry(input: SectionRegistryInput): SektorSectionRegistry {
	const baseDir = input.baseDir ?? "src/sections";
	const schemas = indexByFolder(input.schemas);
	const components = indexByFolder(input.components);
	const previews = indexByFolder(input.previews);
	const defaults = indexByFolder(input.defaults);
	const migrations = indexByFolder(input.migrations);
	const drift: RegistryDriftAlert[] = [];
	const definitions: AnySectionDefinition[] = [];
	const files: Record<string, SectionFilePresence> = {};
	const componentByType: Record<string, unknown> = {};
	const previewByType: Record<string, unknown> = {};

	const folders = new Set([...schemas.keys(), ...components.keys(), ...previews.keys(), ...defaults.keys(), ...migrations.keys()]);
	for (const folder of [...folders].sort()) {
		const filePath = (kind: SectionFileKind) => `${baseDir}/${folder}/${SECTION_FILES[kind]}`;
		const presence: SectionFilePresence = {
			schema: schemas.has(folder),
			component: components.has(folder),
			preview: previews.has(folder),
			defaults: defaults.has(folder),
			migrate: migrations.has(folder),
		};
		files[folder] = presence;
		const schemaEntry = schemas.get(folder);
		if (!schemaEntry) {
			for (const kind of ["component", "preview", "defaults", "migrate"] as const) {
				if (presence[kind]) {
					drift.push({
						code: "ORPHANED_FILE",
						severity: "warning",
						sectionType: folder,
						filePath: filePath(kind),
						message: `${SECTION_FILES[kind]} exists but ${folder}/schema.ts is missing`,
					});
				}
			}
			drift.push({ code: "MISSING_SCHEMA", severity: "error", sectionType: folder, filePath: filePath("schema"), message: "schema.ts is missing" });
			continue;
		}
		const missing: Array<[SectionFileKind, RegistryDriftCode]> = [
			["component", "MISSING_COMPONENT"],
			["preview", "MISSING_PREVIEW"],
			["defaults", "MISSING_DEFAULTS"],
			["migrate", "MISSING_MIGRATE"],
		];
		const provided: Record<SectionFileKind, boolean> = {
			schema: true,
			component: input.components !== undefined,
			preview: input.previews !== undefined,
			defaults: input.defaults !== undefined,
			migrate: input.migrations !== undefined,
		};
		for (const [kind, code] of missing) {
			if (provided[kind] && !presence[kind]) {
				drift.push({
					code,
					severity: kind === "migrate" ? "warning" : "error",
					sectionType: folder,
					filePath: filePath(kind),
					message: `${SECTION_FILES[kind]} is missing for section "${folder}"`,
				});
			}
		}
		const schema = moduleExport(schemaEntry.value, "schema");
		const manifest = SectionManifestSchema.safeParse(moduleExport(schemaEntry.value, "meta"));
		if (!isZodObject(schema) || !manifest.success) {
			drift.push({
				code: "INVALID_SCHEMA_MODULE",
				severity: "error",
				sectionType: folder,
				filePath: filePath("schema"),
				message: !isZodObject(schema)
					? "schema.ts must export `schema` (a z.object)"
					: `schema.ts \`meta\` is invalid: ${manifest.error?.issues.map((issue) => issue.message).join("; ") ?? ""}`,
			});
			continue;
		}
		if (manifest.data.type !== folder) {
			drift.push({
				code: "TYPE_MISMATCH",
				severity: "error",
				sectionType: folder,
				filePath: filePath("schema"),
				message: `meta.type "${manifest.data.type}" does not match folder "${folder}"`,
			});
			continue;
		}
		const defaultsValue = moduleExport(defaults.get(folder)?.value, "defaults");
		const migrationValue = moduleExport(migrations.get(folder)?.value, "migrations") ?? {};
		if (!isMigrations(migrationValue)) {
			drift.push({
				code: "BROKEN_MIGRATION_CHAIN",
				severity: "error",
				sectionType: folder,
				filePath: filePath("migrate"),
				message: "migrate.ts `migrations` must map target versions to functions",
			});
			continue;
		}
		try {
			const definition = defineSection({
				type: manifest.data.type,
				version: manifest.data.version,
				summary: manifest.data.summary,
				schema,
				allowedTokens: manifest.data.allowedTokens,
				defaults: (defaultsValue ?? {}) as z.input<typeof schema>,
				migrations: migrationValue,
				...(manifest.data.islandBudgetKb !== undefined ? { islandBudgetKb: manifest.data.islandBudgetKb } : {}),
			});
			definitions.push(eraseSection(definition));
			if (presence.component) componentByType[folder] = components.get(folder)?.value;
			if (presence.preview) previewByType[folder] = previews.get(folder)?.value;
		} catch (error) {
			if (!(error instanceof SectionDefinitionError)) throw error;
			const problems = Array.isArray(error.details.problems) ? (error.details.problems as string[]) : [errorMessage(error)];
			const migrationProblem = problems.some((problem) => problem.includes("migration"));
			drift.push({
				code: migrationProblem ? "BROKEN_MIGRATION_CHAIN" : "INVALID_DEFAULTS",
				severity: "error",
				sectionType: folder,
				filePath: filePath(migrationProblem ? "migrate" : "defaults"),
				message: problems.join("; "),
			});
		}
	}

	return {
		definitions: createRegistryMap(definitions),
		files,
		drift,
		components: componentByType,
		previews: previewByType,
	};
}
