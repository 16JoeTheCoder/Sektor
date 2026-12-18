/**
 * Zod input contracts for the 5-tool MCP gateway. Descriptions are deliberately
 * terse: every character here is paid for in every agent's context window.
 */
import { Rfc6902OpSchema, type Rfc6902Op } from "@sektor/core";
import { z } from "zod";

/*
 * Advertised (wire) shapes are deliberately lean: no lengths, patterns or nested
 * strictness in `tools/list`, because every agent pays those tokens on every turn. The
 * same constraints are enforced, strictly, by the `superRefine` checks below (refinements
 * are never advertised), so invalid input is still rejected with precise issue paths.
 */
const BRANCH_SLUG = /^[a-z0-9][a-z0-9-]{1,47}$/;
const slug = z.string();
const collection = z.string().default("pages");
const rev = z.string();
const reason = z.string();
const tokenMap = z.object({}).catchall(z.string());
/** D1 copy-on-write branch to read/write instead of production. */
const branch = z.string().optional();
const genericObject = z.object({}).catchall(z.unknown());

type Ctx = z.RefinementCtx;
function lengthCheck(ctx: Ctx, path: string, value: string | undefined, min: number, max: number): void {
	if (value === undefined) return;
	if (value.length < min || value.length > max) ctx.addIssue({ code: "custom", path: [path], message: `${path} must be ${min}-${max} chars` });
}
function branchCheck(ctx: Ctx, value: string | undefined): void {
	if (value !== undefined && !BRANCH_SLUG.test(value)) ctx.addIssue({ code: "custom", path: ["branch"], message: "branch must be a lowercase slug (2-48 chars)" });
}
function nested<T>(ctx: Ctx, path: (string | number)[], schema: z.ZodType<T>, value: unknown): void {
	if (value === undefined) return;
	const parsed = schema.safeParse(value);
	if (!parsed.success) for (const issue of parsed.error.issues.slice(0, 4)) ctx.addIssue({ code: "custom", path: [...path, ...issue.path.map((segment) => (typeof segment === "symbol" ? String(segment) : segment))], message: issue.message });
}

export const SiteBriefInput = z.object({ forceRefresh: z.boolean().optional() }).strict();

export const MediaFilterSchema = z
	.object({
		aspectRatio: z.string().max(16).optional(),
		tone: z.enum(["light", "dark", "neutral"]).optional(),
		tags: z.array(z.string().max(40)).max(10).optional(),
		limit: z.number().int().min(1).max(50).optional(),
	})
	.strict();

export const CmsReadInput = z
	.object({
		target: z.enum(["page", "section", "schema", "media"]),
		collection: z.string().optional(),
		slug: slug.optional(),
		sectionId: z.string().optional(),
		sectionType: z.string().optional(),
		depth: z.enum(["L1", "L2", "L3"]).optional(),
		intent: z.string().optional(),
		branch,
		/** page L1: attach JSON Schemas for these section types (to insert new sections). */
		schemas: z.array(z.string()).optional(),
		/** {aspectRatio?, tone?: light|dark|neutral, tags?, limit?} */
		mediaFilter: genericObject.optional(),
	})
	.strict()
	.superRefine((value, ctx) => {
		lengthCheck(ctx, "slug", value.slug, 1, 200);
		nested(ctx, ["schemas"], z.array(z.string().max(48)).max(8), value.schemas);
		lengthCheck(ctx, "collection", value.collection, 1, 64);
		lengthCheck(ctx, "intent", value.intent, 0, 300);
		branchCheck(ctx, value.branch);
		nested(ctx, ["mediaFilter"], MediaFilterSchema, value.mediaFilter);
	});

/**
 * Wire shape of one RFC 6902 op. Deliberately flat (a single object instead of a 6-way
 * union) so `tools/list` stays small; `applyPatch` re-validates every op strictly with
 * core's `Rfc6902OpSchema` before anything is applied.
 */
const WireOp = z.object({
	op: z.enum(["add", "remove", "replace", "move", "copy", "test"]),
	path: z.string(),
	from: z.string().optional(),
	value: z.unknown().optional(),
});
const StrictWireOp = WireOp.strict();

const breakpointTokens = z.record(z.enum(["sm", "md", "lg"]), tokenMap);

export const PatchActionInput = z
	.object({
		mode: z.enum(["patch", "restyle", "reorder"]),
		ops: z.array(StrictWireOp).min(1).optional(),
		sectionId: z.string().optional(),
		tokens: tokenMap.optional(),
		responsive: breakpointTokens.optional(),
		orderedIds: z.array(z.string()).min(1).optional(),
	})
	.strict();

type ModeFields = { ops?: unknown[] | undefined; sectionId?: string | undefined; tokens?: unknown; responsive?: unknown; orderedIds?: unknown[] | undefined };

function requireModeFields(value: ModeFields & { mode: string }, ctx: z.RefinementCtx, prefix: (string | number)[] = []): void {
	const need = (ok: boolean, field: string, message: string) => {
		if (!ok) ctx.addIssue({ code: "custom", path: [...prefix, field], message });
	};
	if (value.mode === "patch") need(Array.isArray(value.ops) && value.ops.length > 0, "ops", "mode patch requires ops");
	if (value.mode === "restyle") {
		need(typeof value.sectionId === "string", "sectionId", "mode restyle requires sectionId");
		need(value.tokens !== undefined || value.responsive !== undefined, "tokens", "mode restyle requires tokens or responsive");
	}
	if (value.mode === "reorder") need(Array.isArray(value.orderedIds) && value.orderedIds.length > 0, "orderedIds", "mode reorder requires orderedIds");
}

/**
 * One strict object (MCP `inputSchema` must be `type: object`) with a `mode` enum;
 * per-mode requirements are enforced by the refinement (not advertised, so cheap).
 */
export const CmsPatchInput = z
	.object({
		mode: z.enum(["patch", "restyle", "reorder", "blueprint", "batch"]),
		collection,
		slug,
		expectedRev: rev.optional(),
		reason,
		dryRun: z.boolean().optional(),
		branch,
		ops: z.array(WireOp).optional(),
		sectionId: z.string().optional(),
		tokens: tokenMap.optional(),
		/** {sm|md|lg: tokenMap} */
		responsive: genericObject.optional(),
		orderedIds: z.array(z.string()).optional(),
		title: z.string().optional(),
		blueprintSlug: z.string().optional(),
		slotValues: genericObject.optional(),
		/** batch: [{mode: patch|restyle|reorder, ops?|sectionId+tokens?|orderedIds?}] */
		actions: z.array(genericObject).optional(),
	})
	.strict()
	.superRefine((value, ctx) => {
		lengthCheck(ctx, "slug", value.slug, 1, 200);
		lengthCheck(ctx, "collection", value.collection, 1, 64);
		lengthCheck(ctx, "expectedRev", value.expectedRev, 1, 200);
		lengthCheck(ctx, "reason", value.reason, 3, 500);
		lengthCheck(ctx, "title", value.title, 1, 200);
		branchCheck(ctx, value.branch);
		nested(ctx, ["ops"], z.array(StrictWireOp).min(1), value.ops);
		nested(ctx, ["responsive"], breakpointTokens, value.responsive);
		nested(ctx, ["orderedIds"], z.array(z.string()).min(1), value.orderedIds);
		nested(ctx, ["actions"], z.array(PatchActionInput).min(1).max(16), value.actions);
		if (value.mode !== "blueprint" && value.expectedRev === undefined) ctx.addIssue({ code: "custom", path: ["expectedRev"], message: `mode ${value.mode} requires expectedRev` });
		if (value.mode === "blueprint") {
			if (!value.title) ctx.addIssue({ code: "custom", path: ["title"], message: "mode blueprint requires title" });
			if (!value.blueprintSlug) ctx.addIssue({ code: "custom", path: ["blueprintSlug"], message: "mode blueprint requires blueprintSlug" });
			if (!value.slotValues) ctx.addIssue({ code: "custom", path: ["slotValues"], message: "mode blueprint requires slotValues" });
		} else if (value.mode === "batch") {
			if (!value.actions) ctx.addIssue({ code: "custom", path: ["actions"], message: "mode batch requires actions" });
			value.actions?.forEach((action, index) => {
				const parsed = PatchActionInput.safeParse(action);
				if (parsed.success) requireModeFields(parsed.data, ctx, ["actions", index]);
			});
		} else requireModeFields(value, ctx);
	});

export const CmsVerifyInput = z
	.object({
		collection,
		slug,
		action: z.enum(["audit", "preview_diff", "publish", "visual_audit"]).optional(),
		expectedRev: rev.optional(),
		branch,
	})
	.strict()
	.superRefine((value, ctx) => {
		lengthCheck(ctx, "slug", value.slug, 1, 200);
		lengthCheck(ctx, "collection", value.collection, 1, 64);
		lengthCheck(ctx, "expectedRev", value.expectedRev, 1, 200);
		branchCheck(ctx, value.branch);
	});

export const CMS_MEMORY_ACTIONS = [
	"query",
	"write_decision",
	"write_playbook",
	"forget",
	"list_facts",
	"update_fact",
	"branch_create",
	"branch_list",
	"branch_preview_url",
	"branch_diff",
	"branch_merge",
	"branch_discard",
	"sentinel_list_packets",
	"sentinel_resolve_packet",
	"sentinel_open_pr",
	"bandit_create",
	"bandit_status",
	"bandit_promote",
	"flight_sessions",
	"flight_rollback",
	"operator_run",
] as const;

export const CmsMemoryInput = z
	.object({
		action: z.enum(CMS_MEMORY_ACTIONS),
		query: z.string().optional(),
		scopeSlug: z.string().optional(),
		payload: z.unknown().optional(),
	})
	.strict()
	.superRefine((value, ctx) => {
		lengthCheck(ctx, "query", value.query, 0, 300);
		lengthCheck(ctx, "scopeSlug", value.scopeSlug, 0, 200);
		nested(ctx, ["payload"], z.record(z.string(), z.unknown()), value.payload);
	});

export const DecisionPayload = z
	.object({
		ruleKey: z.string().regex(/^[a-z0-9][a-z0-9._-]{1,79}$/),
		content: z.string().min(3).max(1000),
		sectionType: z.string().max(48).optional(),
		pinned: z.boolean().optional(),
	})
	.strict();

export const PlaybookPayload = z
	.object({
		slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/),
		title: z.string().min(1).max(120),
		steps: z.array(z.string().min(1).max(500)).min(1).max(40),
	})
	.strict();

export const ForgetPayload = z.object({ kind: z.enum(["decision", "playbook", "blueprint"]), key: z.string().min(1).max(200) }).strict();

const branchSlug = z.string().regex(/^[a-z0-9][a-z0-9-]{1,47}$/);
export const BranchCreatePayload = z
	.object({ branch: branchSlug, description: z.string().max(200).optional(), pages: z.array(z.string().min(1).max(200)).max(20).optional(), collection: z.string().max(64).optional() })
	.strict();
export const BranchRefPayload = z.object({ branch: branchSlug }).strict();
export const BranchPreviewPayload = z
	.object({ branch: branchSlug, slug: z.string().max(200).optional(), collection: z.string().max(64).optional(), ttlSeconds: z.number().int().min(60).max(604_800).optional() })
	.strict();
export const PacketRefPayload = z.object({ packetId: z.string().min(3).max(64), status: z.enum(["resolved", "ignored", "in_progress", "open"]).optional() }).strict();
export const PacketListPayload = z.object({ status: z.enum(["open", "in_progress", "resolved", "ignored"]).optional() }).strict();
export const BanditCreatePayload = z
	.object({
		slug: z.string().min(1).max(200),
		collection: z.string().max(64).optional(),
		sectionId: z.string().min(4).max(64),
		variants: z
			.array(z.object({ id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/), label: z.string().min(1).max(60), ops: z.array(Rfc6902OpSchema).max(16) }).strict())
			.min(2)
			.max(4),
		minSamples: z.number().int().min(10).max(100_000).optional(),
		winThreshold: z.number().min(0.5).max(0.999).optional(),
		autoPromote: z.boolean().optional(),
	})
	.strict();
export const BanditRefPayload = z.object({ experimentId: z.string().min(3).max(64).optional(), variantId: z.string().max(32).optional() }).strict();
export const FlightSessionsPayload = z.object({ sessionId: z.string().max(200).optional(), targetRef: z.string().max(300).optional(), limit: z.number().int().min(1).max(200).optional() }).strict();
export const FlightRollbackPayload = z.object({ snapshotId: z.string().min(3).max(64), dryRun: z.boolean().optional() }).strict();
export const OperatorRunPayload = z
	.object({
		operator: z.enum(["onBlogPublishLinkDrafts", "weekly404ToRedirectDrafts"]),
		slug: z.string().max(200).optional(),
		days: z.number().int().min(1).max(90).optional(),
		minHits: z.number().int().min(1).max(10_000).optional(),
		durable: z.boolean().optional(),
	})
	.strict();

export const UpdateFactPayload = z
	.object({
		key: z.string(),
		value: z.union([z.string(), z.number(), z.boolean()]),
		applyCascade: z.boolean().optional(),
	})
	.strict();

export type SiteBriefArgs = z.infer<typeof SiteBriefInput>;
export type CmsReadArgs = z.infer<typeof CmsReadInput>;
export type CmsPatchArgs = z.infer<typeof CmsPatchInput>;
export type CmsVerifyArgs = z.infer<typeof CmsVerifyInput>;
export type CmsMemoryArgs = z.infer<typeof CmsMemoryInput>;
export type PatchModeAction =
	| { mode: "patch"; ops: Rfc6902Op[] }
	| { mode: "restyle"; sectionId: string; tokens?: Record<string, string>; responsive?: Partial<Record<"sm" | "md" | "lg", Record<string, string>>> }
	| { mode: "reorder"; orderedIds: string[] };

/** Typed command recovered from the flat wire args (the refinement guarantees the fields). */
export type PatchCommand =
	| PatchModeAction
	| { mode: "batch"; actions: PatchModeAction[] }
	| { mode: "blueprint"; title: string; blueprintSlug: string; slotValues: Record<string, unknown> };

function actionOf(value: ModeFields & { mode: "patch" | "restyle" | "reorder"; tokens?: Record<string, string> | undefined; responsive?: unknown }): PatchModeAction {
	if (value.mode === "patch") return { mode: "patch", ops: (value.ops ?? []) as Rfc6902Op[] };
	if (value.mode === "restyle") {
		const responsive = value.responsive === undefined ? undefined : breakpointTokens.parse(value.responsive);
		return { mode: "restyle", sectionId: value.sectionId ?? "", ...(value.tokens ? { tokens: value.tokens } : {}), ...(responsive ? { responsive } : {}) };
	}
	return { mode: "reorder", orderedIds: (value.orderedIds ?? []) as string[] };
}

export function patchCommand(args: CmsPatchArgs): PatchCommand {
	if (args.mode === "blueprint") return { mode: "blueprint", title: args.title ?? "", blueprintSlug: args.blueprintSlug ?? "", slotValues: args.slotValues ?? {} };
	if (args.mode === "batch") return { mode: "batch", actions: (args.actions ?? []).map((action) => actionOf(PatchActionInput.parse(action))) };
	return actionOf({ ...args, mode: args.mode });
}
