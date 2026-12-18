/**
 * Single source of truth for benchmark telemetry rendered on `/` and `/benchmarks`.
 * Imports directly from `apps/benchmark/results/latest.json` and validates with Zod.
 * Zero hardcoded numbers anywhere in `apps/showcase`.
 */
import { z } from "zod";

import rawLatest from "../../../benchmark/results/latest.json";

const CallSchema = z.object({
	tool: z.string(),
	requestTokens: z.number(),
	responseTokens: z.number(),
	ok: z.boolean(),
});

const StepSideSchema = z.object({
	roundTrips: z.number(),
	inputTokens: z.number(),
	outputTokens: z.number(),
	calls: z.array(CallSchema),
});

const StepSchema = z.object({
	step: z.number(),
	title: z.string(),
	baseline: StepSideSchema,
	sektor: StepSideSchema,
});

const SideSummarySchema = z.object({
	toolCount: z.number(),
	toolSchemaTokensPerTurn: z.number(),
	coldStartInputTokens: z.number(),
	totalRoundTrips: z.number(),
	totalInputTokens: z.number(),
	totalOutputTokens: z.number(),
	totalSessionTokens: z.number(),
	defectsCaughtBeforePublish: z.number(),
	injectedDefectsShipped: z.number(),
	defectsShipped: z.array(z.object({ slug: z.string(), code: z.string() })),
});

export const BenchmarkLatestSchema = z.object({
	tokenizer: z.string(),
	generatedAt: z.string(),
	commit: z.string(),
	versions: z.object({
		sektor: z.string(),
		node: z.string(),
	}),
	accounting: z.string(),
	toolSchemaTokensPerTurn: z.object({
		baseline: z.number(),
		sektor: z.number(),
	}),
	baseline: SideSummarySchema,
	sektor: SideSummarySchema,
	coldStartReductionPct: z.number(),
	totalSessionReductionPct: z.number(),
	targets: z.object({
		coldStartReductionPct: z.number(),
		totalSessionReductionPct: z.number(),
	}),
	steps: z.array(StepSchema),
	pass: z.boolean(),
});

export type BenchmarkLatest = z.infer<typeof BenchmarkLatestSchema>;

export const BENCHMARK_DATA: BenchmarkLatest = BenchmarkLatestSchema.parse(rawLatest);
