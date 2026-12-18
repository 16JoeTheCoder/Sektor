import { z } from "zod";

import { PatchError } from "../errors.js";
import { cloneJson, deepEqual, isPlainObject, truncate, utf8ByteLength } from "../util/json.js";
import { escapePointerSegment, isArrayIndex, joinPointer, parsePointer } from "./pointer.js";

export const DEFAULT_MAX_PATCH_OPS = 64;
export const DEFAULT_MAX_PATCH_BYTES = 128 * 1024;

export const Rfc6902OpSchema = z.discriminatedUnion("op", [
	z.object({ op: z.literal("add"), path: z.string(), value: z.unknown() }).strict(),
	z.object({ op: z.literal("remove"), path: z.string() }).strict(),
	z.object({ op: z.literal("replace"), path: z.string(), value: z.unknown() }).strict(),
	z.object({ op: z.literal("move"), from: z.string(), path: z.string() }).strict(),
	z.object({ op: z.literal("copy"), from: z.string(), path: z.string() }).strict(),
	z.object({ op: z.literal("test"), path: z.string(), value: z.unknown() }).strict(),
]);

export type Rfc6902Op =
	| { op: "add"; path: string; value: unknown }
	| { op: "remove"; path: string }
	| { op: "replace"; path: string; value: unknown }
	| { op: "move"; from: string; path: string }
	| { op: "copy"; from: string; path: string }
	| { op: "test"; path: string; value: unknown };

export interface ApplyPatchOptions {
	maxOps?: number;
	maxPayloadBytes?: number;
}

type Container = Record<string, unknown> | unknown[];

function segmentsOrThrow(pointer: string, opIndex: number): string[] {
	const parsed = parsePointer(pointer);
	if (!parsed.ok) {
		const code = parsed.reason.includes("forbidden") ? "PATCH_FORBIDDEN_KEY" : "PATCH_INVALID_POINTER";
		throw new PatchError(code, parsed.reason, { opIndex, pointer });
	}
	return parsed.segments;
}

function resolveParent(
	document: unknown,
	segments: string[],
	pointer: string,
	opIndex: number,
): { parent: Container; key: string } {
	let current: unknown = document;
	for (let i = 0; i < segments.length - 1; i++) {
		const segment = segments[i] as string;
		if (Array.isArray(current)) {
			if (!isArrayIndex(segment) || Number(segment) >= current.length) {
				throw new PatchError("PATCH_PATH_NOT_FOUND", `Path ${pointer} does not exist`, { opIndex, pointer });
			}
			current = current[Number(segment)];
		} else if (isPlainObject(current) && Object.hasOwn(current, segment)) {
			current = current[segment];
		} else {
			throw new PatchError("PATCH_PATH_NOT_FOUND", `Path ${pointer} does not exist`, { opIndex, pointer });
		}
	}
	if (!Array.isArray(current) && !isPlainObject(current)) {
		throw new PatchError("PATCH_PATH_NOT_FOUND", `Parent of ${pointer} is not a container`, { opIndex, pointer });
	}
	return { parent: current, key: segments[segments.length - 1] as string };
}

function readValue(document: unknown, pointer: string, opIndex: number): unknown {
	const segments = segmentsOrThrow(pointer, opIndex);
	if (segments.length === 0) return document;
	const { parent, key } = resolveParent(document, segments, pointer, opIndex);
	if (Array.isArray(parent)) {
		if (!isArrayIndex(key) || Number(key) >= parent.length) {
			throw new PatchError("PATCH_PATH_NOT_FOUND", `Path ${pointer} does not exist`, { opIndex, pointer });
		}
		return parent[Number(key)];
	}
	if (!Object.hasOwn(parent, key)) {
		throw new PatchError("PATCH_PATH_NOT_FOUND", `Path ${pointer} does not exist`, { opIndex, pointer });
	}
	return parent[key];
}

/** Returns the new root (root replacement is allowed by RFC 6902). */
function addValue(document: unknown, pointer: string, value: unknown, opIndex: number): unknown {
	const segments = segmentsOrThrow(pointer, opIndex);
	if (segments.length === 0) return value;
	const { parent, key } = resolveParent(document, segments, pointer, opIndex);
	if (Array.isArray(parent)) {
		if (key === "-") {
			parent.push(value);
		} else if (isArrayIndex(key) && Number(key) <= parent.length) {
			parent.splice(Number(key), 0, value);
		} else {
			throw new PatchError("PATCH_PATH_NOT_FOUND", `Array index in ${pointer} is out of bounds`, { opIndex, pointer });
		}
	} else {
		parent[key] = value;
	}
	return document;
}

function removeValue(document: unknown, pointer: string, opIndex: number): { root: unknown; removed: unknown } {
	const segments = segmentsOrThrow(pointer, opIndex);
	if (segments.length === 0) {
		throw new PatchError("PATCH_INVALID_OP", "Removing the document root is not allowed", { opIndex, pointer });
	}
	const { parent, key } = resolveParent(document, segments, pointer, opIndex);
	if (Array.isArray(parent)) {
		if (!isArrayIndex(key) || Number(key) >= parent.length) {
			throw new PatchError("PATCH_PATH_NOT_FOUND", `Path ${pointer} does not exist`, { opIndex, pointer });
		}
		const [removed] = parent.splice(Number(key), 1);
		return { root: document, removed };
	}
	if (!Object.hasOwn(parent, key)) {
		throw new PatchError("PATCH_PATH_NOT_FOUND", `Path ${pointer} does not exist`, { opIndex, pointer });
	}
	const removed = parent[key];
	delete parent[key];
	return { root: document, removed };
}

function replaceValue(document: unknown, pointer: string, value: unknown, opIndex: number): unknown {
	const segments = segmentsOrThrow(pointer, opIndex);
	if (segments.length === 0) return value;
	const { parent, key } = resolveParent(document, segments, pointer, opIndex);
	if (Array.isArray(parent)) {
		if (!isArrayIndex(key) || Number(key) >= parent.length) {
			throw new PatchError("PATCH_PATH_NOT_FOUND", `Path ${pointer} does not exist`, { opIndex, pointer });
		}
		parent[Number(key)] = value;
	} else {
		if (!Object.hasOwn(parent, key)) {
			throw new PatchError("PATCH_PATH_NOT_FOUND", `Path ${pointer} does not exist`, { opIndex, pointer });
		}
		parent[key] = value;
	}
	return document;
}

function assertForbiddenKeysAbsent(value: unknown, opIndex: number, pointer: string): void {
	if (Array.isArray(value)) {
		for (const item of value) assertForbiddenKeysAbsent(item, opIndex, pointer);
		return;
	}
	if (value !== null && typeof value === "object") {
		for (const key of Object.keys(value)) {
			if (key === "__proto__" || key === "constructor" || key === "prototype") {
				throw new PatchError("PATCH_FORBIDDEN_KEY", `Value contains forbidden key "${key}"`, { opIndex, pointer });
			}
			assertForbiddenKeysAbsent((value as Record<string, unknown>)[key], opIndex, pointer);
		}
	}
}

/** Validate raw input into typed ops and enforce op-count / payload-size limits. */
export function parsePatch(input: unknown, options: ApplyPatchOptions = {}): Rfc6902Op[] {
	const maxOps = options.maxOps ?? DEFAULT_MAX_PATCH_OPS;
	const maxBytes = options.maxPayloadBytes ?? DEFAULT_MAX_PATCH_BYTES;
	if (!Array.isArray(input)) {
		throw new PatchError("PATCH_INVALID_OP", "Patch must be an array of operations", { opIndex: -1, pointer: "" });
	}
	if (input.length > maxOps) {
		throw new PatchError("PATCH_TOO_MANY_OPS", `Patch has ${input.length} ops (max ${maxOps})`, {
			opIndex: maxOps,
			pointer: "",
		});
	}
	const bytes = utf8ByteLength(JSON.stringify(input));
	if (bytes > maxBytes) {
		throw new PatchError("PATCH_PAYLOAD_TOO_LARGE", `Patch payload is ${bytes} bytes (max ${maxBytes})`, {
			opIndex: -1,
			pointer: "",
		});
	}
	return input.map((raw, opIndex) => {
		const parsed = Rfc6902OpSchema.safeParse(raw);
		if (!parsed.success) {
			const message = parsed.error.issues.map((issue) => issue.message).join("; ");
			throw new PatchError("PATCH_INVALID_OP", `Operation ${opIndex} is malformed: ${message}`, {
				opIndex,
				pointer: "",
			});
		}
		const op = parsed.data as Rfc6902Op;
		if ((op.op === "add" || op.op === "replace" || op.op === "test") && op.value === undefined) {
			throw new PatchError("PATCH_INVALID_OP", `Operation ${opIndex} (${op.op}) requires a value`, {
				opIndex,
				pointer: op.path,
			});
		}
		return op;
	});
}

/**
 * Apply an RFC 6902 patch immutably. The input document is never mutated; on any
 * failure a `PatchError` is thrown and no partial result escapes (atomic semantics).
 */
export function applyPatch<T>(document: T, ops: readonly Rfc6902Op[] | unknown, options: ApplyPatchOptions = {}): T {
	const parsedOps = parsePatch(ops, options);
	let working: unknown = cloneJson(document);
	parsedOps.forEach((op, opIndex) => {
		switch (op.op) {
			case "add":
				assertForbiddenKeysAbsent(op.value, opIndex, op.path);
				working = addValue(working, op.path, cloneJson(op.value), opIndex);
				break;
			case "remove":
				working = removeValue(working, op.path, opIndex).root;
				break;
			case "replace":
				assertForbiddenKeysAbsent(op.value, opIndex, op.path);
				working = replaceValue(working, op.path, cloneJson(op.value), opIndex);
				break;
			case "move": {
				if (op.path === op.from) break;
				if (op.path.startsWith(`${op.from}/`)) {
					throw new PatchError("PATCH_INVALID_OP", `Cannot move ${op.from} into its own child ${op.path}`, {
						opIndex,
						pointer: op.path,
					});
				}
				const { root, removed } = removeValue(working, op.from, opIndex);
				working = addValue(root, op.path, removed, opIndex);
				break;
			}
			case "copy": {
				const value = readValue(working, op.from, opIndex);
				working = addValue(working, op.path, cloneJson(value), opIndex);
				break;
			}
			case "test": {
				const value = readValue(working, op.path, opIndex);
				if (!deepEqual(value, op.value)) {
					throw new PatchError("PATCH_TEST_FAILED", `Test failed at ${op.path}`, { opIndex, pointer: op.path });
				}
				break;
			}
		}
	});
	return working as T;
}

/**
 * Deterministic structural diff producing RFC 6902 ops that transform `before` into `after`.
 * Objects diff key-wise (sorted keys); arrays diff element-wise with tail add/remove.
 */
export function diffDocuments(before: unknown, after: unknown, basePointer = ""): Rfc6902Op[] {
	const ops: Rfc6902Op[] = [];
	diffInto(before, after, basePointer, ops);
	return ops;
}

function diffInto(before: unknown, after: unknown, pointer: string, ops: Rfc6902Op[]): void {
	if (deepEqual(before, after)) return;
	if (Array.isArray(before) && Array.isArray(after)) {
		const common = Math.min(before.length, after.length);
		for (let i = 0; i < common; i++) diffInto(before[i], after[i], `${pointer}/${i}`, ops);
		for (let i = before.length - 1; i >= after.length; i--) ops.push({ op: "remove", path: `${pointer}/${i}` });
		for (let i = before.length; i < after.length; i++) {
			ops.push({ op: "add", path: `${pointer}/${i}`, value: cloneJson(after[i]) });
		}
		return;
	}
	if (isPlainObject(before) && isPlainObject(after)) {
		const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
		for (const key of [...keys].sort()) {
			const childPointer = `${pointer}/${escapePointerSegment(key)}`;
			const hasBefore = Object.hasOwn(before, key) && before[key] !== undefined;
			const hasAfter = Object.hasOwn(after, key) && after[key] !== undefined;
			if (hasBefore && !hasAfter) ops.push({ op: "remove", path: childPointer });
			else if (!hasBefore && hasAfter) ops.push({ op: "add", path: childPointer, value: cloneJson(after[key]) });
			else if (hasBefore && hasAfter) diffInto(before[key], after[key], childPointer, ops);
		}
		return;
	}
	ops.push({ op: "replace", path: pointer, value: cloneJson(after) });
}

function preview(value: unknown, max = 48): string {
	if (value === undefined) return "∅";
	const text = typeof value === "string" ? JSON.stringify(value) : JSON.stringify(value) ?? String(value);
	return truncate(text, max);
}

/** Compact human/agent-readable lines for a patch (one per op, bounded length). */
export function summarizeOps(ops: readonly Rfc6902Op[], before?: unknown, maxLines = 24): string[] {
	const lines = ops.slice(0, maxLines).map((op) => {
		switch (op.op) {
			case "add":
				return `+ ${op.path} = ${preview(op.value)}`;
			case "remove":
				return `- ${op.path}`;
			case "replace": {
				if (before !== undefined) {
					const prev = readOrUndefined(before, op.path);
					return `~ ${op.path}: ${preview(prev)} → ${preview(op.value)}`;
				}
				return `~ ${op.path} = ${preview(op.value)}`;
			}
			case "move":
				return `> ${op.from} → ${op.path}`;
			case "copy":
				return `© ${op.from} → ${op.path}`;
			case "test":
				return `? ${op.path} == ${preview(op.value)}`;
		}
	});
	if (ops.length > maxLines) lines.push(`… ${ops.length - maxLines} more op(s)`);
	return lines;
}

function readOrUndefined(document: unknown, pointer: string): unknown {
	try {
		return readValue(document, pointer, -1);
	} catch (error) {
		if (error instanceof PatchError) return undefined;
		throw error;
	}
}

export { joinPointer };
