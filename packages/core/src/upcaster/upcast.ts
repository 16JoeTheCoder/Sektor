import type { AnySectionDefinition, Section } from "../contracts/section.js";
import { formatIssuePath } from "../contracts/section.js";
import { MigrationChainError, errorMessage } from "../errors.js";
import { cloneJson } from "../util/json.js";

export interface UpcastResult {
	section: Section;
	upgraded: boolean;
	fromVersion: number;
	toVersion: number;
}

/**
 * Lazily upcast a stored section to its definition's current version.
 * Pure: never mutates the input. Chains v(k) -> v(k+1) -> ... -> definition.version,
 * then validates the final props against the definition schema.
 */
export function upcastSection(section: Section, definition: AnySectionDefinition): UpcastResult {
	const fromVersion = section.version;
	const toVersion = definition.version;
	const info = { sectionType: definition.type, fromVersion, toVersion };

	if (fromVersion > toVersion) {
		throw new MigrationChainError(
			"SECTION_VERSION_AHEAD",
			`Section ${section.id} (${definition.type}) is v${fromVersion} but the registry only knows v${toVersion}`,
			info,
		);
	}

	let props: Record<string, unknown> = cloneJson(section.props);
	for (let target = fromVersion + 1; target <= toVersion; target++) {
		const step = definition.migrations[target];
		if (typeof step !== "function") {
			throw new MigrationChainError(
				"MIGRATION_CHAIN_BROKEN",
				`No migration step produces ${definition.type} v${target} (from v${target - 1})`,
				info,
			);
		}
		try {
			props = step(cloneJson(props));
		} catch (error) {
			throw new MigrationChainError(
				"MIGRATION_THREW",
				`Migration ${definition.type} v${target - 1}->v${target} threw: ${errorMessage(error)}`,
				info,
			);
		}
	}

	const parsed = definition.schema.safeParse(props);
	if (!parsed.success) {
		const issues = parsed.error.issues.map((issue) => `${formatIssuePath(issue.path) || "/"}: ${issue.message}`);
		throw new MigrationChainError(
			"MIGRATION_OUTPUT_INVALID",
			`${definition.type} v${toVersion} props failed validation after upcast: ${issues.join("; ")}`,
			{ ...info, issues },
		);
	}

	const upgraded = fromVersion !== toVersion;
	return {
		section: {
			...cloneJson(section),
			version: toVersion,
			props: parsed.data as Record<string, unknown>,
		},
		upgraded,
		fromVersion,
		toVersion,
	};
}

export interface UpcastTreeResult {
	sections: Section[];
	upgradedIds: string[];
}

/** Upcast every known section in a tree. Unknown types are returned untouched. */
export function upcastSectionTree(
	sections: readonly Section[],
	registry: ReadonlyMap<string, AnySectionDefinition>,
): UpcastTreeResult {
	const upgradedIds: string[] = [];
	const visit = (list: readonly Section[]): Section[] =>
		list.map((section) => {
			const definition = registry.get(section.type);
			let next: Section = section;
			if (definition) {
				const result = upcastSection(section, definition);
				next = result.section;
				if (result.upgraded) upgradedIds.push(section.id);
			}
			if (next.children && next.children.length > 0) {
				return { ...next, children: visit(next.children) };
			}
			return next;
		});
	return { sections: visit(sections), upgradedIds };
}
