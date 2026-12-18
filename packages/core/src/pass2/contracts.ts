/**
 * Frozen Pass 2 contracts. Every Pass 2 engine (core), runtime surface (plugin), CLI
 * command and benchmark imports its shapes from here so the wire format stays stable.
 * Pure types + constants: no I/O, no runtime-specific APIs.
 */
import type { PageDocument, SectionRegistryMap, TokenMap } from "../contracts/section.js";
import type { ContrastPair } from "../design/tokens.js";
import type { FactValues } from "../facts/graph.js";
import type { Rfc6902Op } from "../patch/rfc6902.js";
import type { PolicyViolation } from "../policy/gate.js";

// ----------------------------------------------------------------------------- budgets --
/** Estimated-token ceilings (estimateTokens = ceil(chars / 4) of compact JSON). */
export const PASS2_BUDGETS = {
	l0BriefTokens: 420,
	repairPacketTokens: 250,
	visualOracleTokens: 150,
	beaconGzipBytes: 1024,
	publicIslandGzipKb: 45,
} as const;

export const DEFAULT_BLAST_RADIUS = { maxPagesPerSession: 10, maxBytesPerSession: 262_144 } as const;

export interface BlastRadiusLimits {
	maxPagesPerSession: number;
	maxBytesPerSession: number;
}

export interface BlastRadiusReservation {
	sessionId: string;
	targetRef: string;
	bytes: number;
}

export type BlastRadiusDecision =
	| { ok: true; pagesUsed: number; bytesUsed: number }
	| { ok: false; reason: "pages" | "bytes"; pagesUsed: number; bytesUsed: number; limits: BlastRadiusLimits };

// ------------------------------------------------------------------------------ merge --
export interface MergeConflict {
	/** `null` for page-level fields (title, seo). */
	sectionId: string | null;
	/** JSON Pointer relative to the section object (or the page for page-level fields). */
	pointer: string;
	baseValue: unknown;
	mainValue: unknown;
	branchValue: unknown;
	resolutionHint: string;
}

export interface MergeResult {
	clean: boolean;
	/** Main with every non-conflicting branch change applied. Conflicting pointers keep main's value. */
	merged: PageDocument;
	conflicts: MergeConflict[];
	/** Counts of automatically merged changes, for reporting. */
	applied: { fromBranch: number; fromMain: number; sectionsAdded: number; sectionsRemoved: number; reordered: boolean };
}

export type PreviewTokenCheck = { ok: true } | { ok: false; reason: "malformed" | "expired" | "bad_signature" };

// ------------------------------------------------------------------------ shadow/causal --
export interface ShadowSiteContext {
	routes: readonly string[];
	themeTokens: TokenMap;
	facts: FactValues;
	pagePath?: string;
	contrastPairs?: readonly ContrastPair[];
}

export interface ShadowPatchInput {
	currentPage: PageDocument;
	ops: readonly Rfc6902Op[];
	siteContext: ShadowSiteContext;
	registry: SectionRegistryMap;
}

export interface ShadowPatchResult {
	valid: boolean;
	/** Set when the ops themselves could not be applied. */
	patchError: { code: string; message: string; opIndex: number; pointer: string } | null;
	nextPage: PageDocument | null;
	forwardOps: Rfc6902Op[];
	/** Applying `reverseOps` to `nextPage` yields `currentPage` exactly (verified). */
	reverseOps: Rfc6902Op[];
	invertible: boolean;
	policyScoreBefore: number;
	policyScoreAfter: number;
	scoreDelta: number;
	/** Errors present after the patch that were not present before. */
	policyViolations: PolicyViolation[];
	diff: { ops: number; lines: string[] };
}

export interface CausalSnapshot {
	id: string;
	seq: number;
	commitId: string;
	parentSnapshotId: string | null;
	targetRef: string;
	forwardOps: Rfc6902Op[];
	reverseOps: Rfc6902Op[];
	/** hashJson of the target document after this snapshot was applied. */
	afterHash: string;
	createdAt: string;
}

export interface RollbackStep {
	targetRef: string;
	/** Reverse ops, newest snapshot first, applied in order. */
	reverseOps: Rfc6902Op[];
	undoneSnapshotIds: string[];
	/** The current document must hash to this before applying (detects out-of-band edits). */
	expectedHeadHash: string;
	/** hashJson of the document after the rollback (the target snapshot's state). */
	restoredHash: string | null;
}

export type RollbackPlan =
	| { ok: true; targetSnapshotId: string; steps: RollbackStep[]; undone: number }
	| { ok: false; code: "SNAPSHOT_NOT_FOUND" | "CAUSAL_GAP" | "NOTHING_TO_UNDO"; message: string };

export type SavingsOpKind = "patch" | "restyle" | "reorder" | "blueprint" | "batch" | "merge" | "rollback" | "read" | "verify" | "memory";

// ---------------------------------------------------------------------------- sentinel --
export const SENTINEL_EVENT_KINDS = [
	"js_error",
	"unhandled_rejection",
	"hydration_error",
	"http_404",
	"http_500",
	"lcp",
	"cls",
	"inp",
] as const;
export type SentinelEventKind = (typeof SENTINEL_EVENT_KINDS)[number];

export type RepairSeverity = "low" | "medium" | "high" | "critical";
export type RepairStatus = "open" | "in_progress" | "resolved" | "ignored";

export interface SentinelEvent {
	kind: SentinelEventKind;
	route: string;
	message?: string | undefined;
	sectionId?: string | undefined;
	sectionType?: string | undefined;
	metricValue?: number | undefined;
	stack?: string | undefined;
	at: string;
}

export interface AnomalyCluster {
	signatureHash: string;
	kind: SentinelEventKind;
	route: string;
	sectionId: string | null;
	sectionType: string | null;
	normalizedMessage: string;
	stackDigest: string;
	occurrences: number;
	firstSeen: string;
	lastSeen: string;
	maxMetric: number | null;
}

export interface RepairPacket {
	id: string;
	signatureHash: string;
	severity: RepairSeverity;
	kind: SentinelEventKind;
	route: string;
	sectionType?: string;
	sectionId?: string;
	filePath?: string;
	occurrences: number;
	/** <= 200 chars. */
	stackDigest: string;
	reproPayload?: Record<string, string | number>;
	verifyCmd: string;
	agentPrompt: string;
}

/** Compact L0 tuple: [packetId, kind, route, sectionId | ""]. */
export type RepairAlertTuple = [string, string, string, string];

// ----------------------------------------------------------------------------- bandits --
export interface BanditVariantStats {
	id: string;
	impressions: number;
	conversions: number;
}

export interface BanditAllocationOptions {
	draws?: number;
	seed?: number;
	minExplorationWeight?: number;
	winThreshold?: number;
	minSamplePerVariant?: number;
}

export interface BanditAllocation {
	weights: Record<string, number>;
	winProbabilities: Record<string, number>;
	recommendedWinner: string | null;
	posteriorMeans: Record<string, number>;
	draws: number;
	samplesSatisfied: boolean;
}

export interface BanditVariant {
	id: string;
	label: string;
	/** RFC 6902 ops applied to the experiment section's `props` at SSR. Control = []. */
	ops: Rfc6902Op[];
}

// ------------------------------------------------------------------------------ oracle --
export interface ViewportFindings {
	/** scrollWidth - innerWidth in px (0 = no horizontal overflow). */
	overflow: number;
	brokenImages: number;
	consoleErrors: number;
	clippedInteractive: number;
	crowdedTapTargets: number;
}

export interface VisualOracleReport {
	route: string;
	launchScore: number;
	desktop: ViewportFindings;
	mobile: ViewportFindings;
	ariaIssues: number;
	pixelDiffPct?: number;
	/** Compact tags, e.g. `overflow-x:18px@375px`, `cta-clipped@375px`, `broken-img:1@1280px`. */
	failures: string[];
}

// ---------------------------------------------------------------------------- adapters --
export const ADAPTER_SEAMS = ["lock", "vectorMemory", "visualOracle", "workflow", "telemetry"] as const;
export type AdapterSeam = (typeof ADAPTER_SEAMS)[number];

export interface AdapterStatus {
	seam: AdapterSeam;
	mode: "free" | "paid";
	kind: string;
	binding: string | null;
}
