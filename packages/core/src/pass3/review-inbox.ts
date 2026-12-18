/**
 * Pass 3 editorial workflow contracts: unified Review Inbox items,
 * 1-click approve/reject actions, live section presence leases, and agent connection info.
 */
import { z } from "zod";

import type { Section } from "../contracts/section.js";
import type { HumanDiffCard } from "./human-diff.js";

export const ReviewItemKindSchema = z.enum(["draft", "branch", "repair", "bandit", "proposal"]);
export type ReviewItemKind = z.infer<typeof ReviewItemKindSchema>;

export const ReviewActionKindSchema = z.enum(["approve", "reject"]);
export type ReviewActionKind = z.infer<typeof ReviewActionKindSchema>;

export interface ReviewItemDiffPreview {
	beforeSections: Section[];
	afterSections: Section[];
	cards: HumanDiffCard[];
}

export interface ReviewItem {
	id: string;
	kind: ReviewItemKind;
	status: string;
	title: string;
	summary: string;
	targetRef: string;
	pageSlug: string | null;
	collection: string | null;
	createdAt: string;
	author: string | null;
	launchScore: number | null;
	apcaPass: boolean | null;
	severity: "low" | "medium" | "high" | "critical" | null;
	canApprove: boolean;
	canReject: boolean;
	approveLabel: string;
	rejectLabel: string;
	diff: ReviewItemDiffPreview | null;
	metadata: Record<string, string | number | boolean | null>;
}

export interface PresenceLease {
	sectionId: string;
	slug: string;
	principal: string;
	expiresAt: string;
	source: "do" | "d1";
}

export interface ReviewInboxResponse {
	ok: true;
	counts: Record<ReviewItemKind | "all", number>;
	items: ReviewItem[];
	presence: PresenceLease[];
	generatedAt: string;
}

export const ReviewInboxActionInputSchema = z
	.object({
		kind: ReviewItemKindSchema,
		id: z.string().min(1).max(200),
		action: ReviewActionKindSchema,
		collection: z.string().min(1).max(64).optional(),
		slug: z.string().min(1).max(128).optional(),
	})
	.strict();

export type ReviewInboxActionInput = z.infer<typeof ReviewInboxActionInputSchema>;

export interface ConnectAgentSnippet {
	client: "claude-code" | "antigravity" | "codex" | "opencode";
	label: string;
	filename: string;
	snippet: string;
}

export interface ConnectAgentInfo {
	ok: true;
	siteName: string;
	mcpEndpoint: string;
	requiredScope: string;
	toolCount: number;
	tools: Array<{
		name: string;
		exposedName: string;
		destructive: boolean;
		summary: string;
	}>;
	snippets: ConnectAgentSnippet[];
}
