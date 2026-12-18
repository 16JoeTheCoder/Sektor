/**
 * Typed Sektor errors. Every error carries a stable machine-readable `code`
 * so MCP responses and CLI JSON output can surface it without string parsing.
 */

export type SektorErrorCode =
	| "SECTION_DEFINITION_INVALID"
	| "MIGRATION_CHAIN_BROKEN"
	| "MIGRATION_OUTPUT_INVALID"
	| "MIGRATION_THREW"
	| "SECTION_VERSION_AHEAD"
	| "PATCH_INVALID_POINTER"
	| "PATCH_FORBIDDEN_KEY"
	| "PATCH_PATH_NOT_FOUND"
	| "PATCH_TEST_FAILED"
	| "PATCH_INVALID_OP"
	| "PATCH_TOO_MANY_OPS"
	| "PATCH_PAYLOAD_TOO_LARGE"
	| "COLOR_PARSE_FAILED"
	| "TOKEN_UNRESOLVED";

export class SektorError extends Error {
	readonly code: SektorErrorCode;
	readonly details: Readonly<Record<string, unknown>>;

	constructor(code: SektorErrorCode, message: string, details: Record<string, unknown> = {}) {
		super(message);
		this.name = "SektorError";
		this.code = code;
		this.details = details;
	}

	toJSON(): { code: SektorErrorCode; message: string; details: Readonly<Record<string, unknown>> } {
		return { code: this.code, message: this.message, details: this.details };
	}
}

export class SectionDefinitionError extends SektorError {
	constructor(message: string, details: Record<string, unknown> = {}) {
		super("SECTION_DEFINITION_INVALID", message, details);
		this.name = "SectionDefinitionError";
	}
}

export class MigrationChainError extends SektorError {
	readonly sectionType: string;
	readonly fromVersion: number;
	readonly toVersion: number;

	constructor(
		code: "MIGRATION_CHAIN_BROKEN" | "MIGRATION_OUTPUT_INVALID" | "MIGRATION_THREW" | "SECTION_VERSION_AHEAD",
		message: string,
		info: { sectionType: string; fromVersion: number; toVersion: number; issues?: string[] },
	) {
		super(code, message, info);
		this.name = "MigrationChainError";
		this.sectionType = info.sectionType;
		this.fromVersion = info.fromVersion;
		this.toVersion = info.toVersion;
	}
}

export class PatchError extends SektorError {
	readonly opIndex: number;
	readonly pointer: string;

	constructor(
		code: Extract<SektorErrorCode, `PATCH_${string}`>,
		message: string,
		info: { opIndex: number; pointer: string },
	) {
		super(code, message, info);
		this.name = "PatchError";
		this.opIndex = info.opIndex;
		this.pointer = info.pointer;
	}
}

export function errorMessage(error: unknown): string {
	if (error instanceof Error) return error.message;
	if (typeof error === "string") return error;
	try {
		return JSON.stringify(error);
	} catch {
		return String(error);
	}
}
