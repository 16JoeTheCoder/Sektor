/**
 * The 5-tool routed MCP gateway. Each tool is backed by a private POST JSON route
 * (EmDash requirement), inherits Bearer auth + RBAC via the route `permission`, and is
 * exposed on `/_emdash/api/mcp` as `sektor__<tool>`. Every invocation is written to
 * `sektor_audit_log` with argument KEYS only — never argument values.
 */
import { errorMessage, isPlainObject } from "@sektor/core";
import type { z } from "zod";

import type { SektorRepository } from "../db/repository.js";
import type { Principal, SektorService } from "../engine/service.js";
import { CmsMemoryInput, CmsPatchInput, CmsReadInput, CmsVerifyInput, SiteBriefInput } from "./schemas.js";

/** Exactly 5 tools. EmDash prefixes the plugin id, so clients see `sektor__site_brief` etc. */
export const SEKTOR_TOOL_NAMES = ["site_brief", "cms_read", "cms_patch", "cms_verify", "cms_memory"] as const;
export const SEKTOR_MCP_SCOPE = "mcp:tools:sektor";
export type SektorToolName = (typeof SEKTOR_TOOL_NAMES)[number];

/** Recursive key paths (no values). Arrays contribute `[]`; depth-limited. */
export function argKeyPaths(input: unknown, prefix = "", depth = 0, out: Set<string> = new Set()): string[] {
	if (depth > 3) return [...out];
	if (Array.isArray(input)) {
		for (const item of input.slice(0, 32)) argKeyPaths(item, `${prefix}[]`, depth + 1, out);
		return [...out].sort();
	}
	if (isPlainObject(input)) {
		for (const key of Object.keys(input)) {
			const path = prefix ? `${prefix}.${key}` : key;
			out.add(path);
			argKeyPaths(input[key], path, depth + 1, out);
		}
	}
	return [...out].sort();
}

/** Agent session id: MCP session header, explicit Sektor header, else none (service derives a window). */
export function sessionOf(request: Request | undefined): string | undefined {
	const header = request?.headers.get("mcp-session-id") ?? request?.headers.get("x-sektor-session") ?? null;
	if (!header) return undefined;
	const clean = header.trim().slice(0, 128);
	return /^[A-Za-z0-9._:-]+$/.test(clean) ? clean : undefined;
}

export function originOf(request: Request | undefined, fallback: Principal["origin"] = "api"): Principal["origin"] {
	if (!request) return fallback;
	const url = new URL(request.url);
	if (url.pathname.endsWith("/_emdash/api/mcp") || url.pathname.includes("/api/mcp")) return "mcp";
	if (request.headers.get("x-sektor-origin") === "admin") return "admin";
	return fallback;
}

export interface ToolInvocation {
	input: unknown;
	request?: Request | undefined;
	user?: { id: string; role: number } | undefined;
}

export interface ToolDefinition<TSchema extends z.ZodType> {
	name: SektorToolName;
	route: string;
	description: string;
	permission: "content:read_drafts" | "content:edit_any";
	destructive: boolean;
	input: TSchema;
	run(service: SektorService, args: z.output<TSchema>, principal: Principal): Promise<Record<string, unknown>>;
}

export interface InputIssue {
	path: string;
	message: string;
}

/** Schema-erased tool: validation happens inside `execute`, so heterogeneous tools share one type. */
export interface ErasedTool {
	name: SektorToolName;
	route: string;
	description: string;
	permission: "content:read_drafts" | "content:edit_any";
	destructive: boolean;
	input: z.ZodType;
	execute(
		service: SektorService,
		input: unknown,
		principal: Principal,
	): Promise<{ invalid: InputIssue[] } | { result: Record<string, unknown> }>;
}

function define<TSchema extends z.ZodType>(definition: ToolDefinition<TSchema>): ErasedTool {
	return {
		name: definition.name,
		route: definition.route,
		description: definition.description,
		permission: definition.permission,
		destructive: definition.destructive,
		input: definition.input,
		async execute(service, input, principal) {
			const parsed = definition.input.safeParse(input);
			if (!parsed.success) {
				return {
					invalid: parsed.error.issues.slice(0, 8).map((issue) => ({ path: `/${issue.path.join("/")}`, message: issue.message })),
				};
			}
			return { result: await definition.run(service, parsed.data, principal) };
		},
	};
}

export const TOOL_DEFINITIONS: readonly ErasedTool[] = [
	define({
		name: "site_brief",
		route: "mcp_site_brief",
		description: "Call first. L0 capsule: routes, token keys, section catalog, facts, alerts, repair packets, branches, adapters.",
		permission: "content:read_drafts",
		destructive: false,
		input: SiteBriefInput,
		run: async (service, args) => {
			const result = await service.siteBrief(args.forceRefresh ?? false);
			return { ok: true, brief: result.brief, tokens: result.tokens, hash: result.hash, blueprints: result.blueprints, cached: result.cached };
		},
	}),
	define({
		name: "cms_read",
		route: "mcp_cms_read",
		description: "page L1: outline+_rev (+schemas of listed types); section L2: one section+schema; L3: +memory+facts; schema; media. branch: read overlay.",
		permission: "content:read_drafts",
		destructive: false,
		input: CmsReadInput,
		run: (service, args) => service.read(args),
	}),
	define({
		name: "cms_patch",
		route: "mcp_cms_patch",
		description: "Atomic validated draft write (schema+APCA+policy). patch: RFC6902 ops; restyle: sectionId+tokens; reorder; blueprint; batch. dryRun: shadow report. branch: overlay only.",
		permission: "content:edit_any",
		destructive: false,
		input: CmsPatchInput,
		run: (service, args, principal) => service.patch(args, principal, { bytesIn: JSON.stringify(args).length }),
	}),
	define({
		name: "cms_verify",
		route: "mcp_cms_verify",
		description: "audit (policy score) | preview_diff (draft vs live) | publish (gated) | visual_audit. branch: audit overlay.",
		permission: "content:read_drafts",
		destructive: true,
		input: CmsVerifyInput,
		run: (service, args, principal) => service.verify(args, principal),
	}),
	define({
		name: "cms_memory",
		route: "mcp_cms_memory",
		description: "Memory, facts, branches, Sentinel packets, bandits, flight recorder and operators. Action arguments go in payload.",
		permission: "content:edit_any",
		destructive: false,
		input: CmsMemoryInput,
		run: (service, args, principal) => service.memory(args, principal),
	}),
];

function targetRef(input: unknown): string | null {
	if (!isPlainObject(input)) return null;
	const collection = typeof input.collection === "string" ? input.collection : "pages";
	if (typeof input.slug === "string") return `${collection}/${input.slug}`;
	if (typeof input.sectionType === "string") return `schema/${input.sectionType}`;
	if (typeof input.action === "string" && typeof input.scopeSlug === "string") return `memory/${input.scopeSlug}`;
	return null;
}

/** Validate, run and audit one tool invocation. Errors are logged then rethrown. */
export async function invokeTool(
	tool: ErasedTool,
	service: SektorService,
	repo: SektorRepository,
	invocation: ToolInvocation,
): Promise<Record<string, unknown>> {
	const sessionId = sessionOf(invocation.request);
	const principal: Principal = {
		id: invocation.user?.id ?? "token",
		role: invocation.user?.role ?? null,
		origin: originOf(invocation.request),
		...(sessionId ? { sessionId } : {}),
	};
	const bytesIn = JSON.stringify(invocation.input ?? null).length;
	const audit = async (status: "ok" | "rejected" | "error", bytesOut: number) =>
		repo.logAudit({
			origin: principal.origin,
			principalId: principal.id,
			toolName: tool.name,
			argKeys: argKeyPaths(invocation.input),
			targetRef: targetRef(invocation.input),
			status,
			bytesIn,
			bytesOut,
		});
	try {
		const outcome = await tool.execute(service, invocation.input, principal);
		if ("invalid" in outcome) {
			const result = { ok: false, code: "BAD_REQUEST", message: "Input failed validation", issues: outcome.invalid };
			await audit("rejected", JSON.stringify(result).length);
			return result;
		}
		const result = outcome.result;
		await audit(result.ok === false ? "rejected" : "ok", JSON.stringify(result).length);
		return result;
	} catch (error) {
		await audit("error", 0);
		throw new Error(`${tool.name} failed: ${errorMessage(error)}`, { cause: error });
	}
}
