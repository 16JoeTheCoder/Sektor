/**
 * Autonomous edge bandits. Experiments live in D1; SSR resolves a sticky variant per
 * visitor (HMAC-hashed `sektor_vid` cookie, no PII) before HTML streams; the beacon
 * reports impressions/conversions/scroll; the cron loop re-weights traffic with
 * Thompson Sampling and drafts (or, with `autoPromote`, applies) the winner.
 */
import {
	PatchError,
	applyPatch,
	assignStickyVariant,
	computeBanditAllocation,
	findSection,
	hmacSha256Hex,
	stableHash,
	upcastSectionTree,
	utf8ByteLength,
	type BanditAllocation,
	type Section,
} from "@sektor/core";

import type { ExperimentRow, SektorRepository } from "../db/repository.js";
import { fail, pageState, type Failure, type Principal, type SektorService } from "../engine/service.js";
import { BanditCreatePayload, BanditRefPayload, type CmsMemoryArgs } from "../mcp/schemas.js";
import { createId } from "@sektor/core";

type Result = Record<string, unknown> | Failure;

export const VISITOR_COOKIE = "sektor_vid";

export interface BanditAssignment {
	experimentId: string;
	variantId: string;
	sectionId: string;
	ops: ExperimentRow["variants"][number]["ops"];
}

/** HMAC(secret, cookie id): the only visitor-derived value Sektor ever computes; never stored. */
export async function visitorHash(secret: string, visitorId: string): Promise<string> {
	return hmacSha256Hex(secret, `sektor-vid:${visitorId}`);
}

/** Resolve the running experiment (if any) for a page and the visitor's sticky variant. */
export async function resolveBanditAssignment(repo: SektorRepository, pageSlug: string, visitorHashHex: string): Promise<BanditAssignment | null> {
	const [experiment] = await repo.listExperiments({ status: "running", pageSlug });
	if (!experiment) return null;
	const variantId = assignStickyVariant(visitorHashHex, experiment.id, experiment.weights);
	const variant = experiment.variants.find((candidate) => candidate.id === variantId);
	if (!variant) return null;
	return { experimentId: experiment.id, variantId, sectionId: experiment.sectionId, ops: variant.ops };
}

/** Apply a variant's ops to the matching section props (SSR). Invalid ops fall back to control. */
export function applyBanditVariant(sections: readonly Section[], assignment: BanditAssignment): Section[] {
	return sections.map((section) => {
		if (section.id !== assignment.sectionId || assignment.ops.length === 0) return section;
		try {
			return { ...section, props: applyPatch(section.props, assignment.ops) };
		} catch (error) {
			if (error instanceof PatchError) return section;
			throw error;
		}
	});
}

export async function allocationFor(repo: SektorRepository, experiment: ExperimentRow, seed?: number): Promise<{ allocation: BanditAllocation; stats: Awaited<ReturnType<SektorRepository["listBanditStats"]>> }> {
	const stats = await repo.listBanditStats(experiment.id);
	const allocation = computeBanditAllocation(
		experiment.variants.map((variant) => {
			const row = stats.find((stat) => stat.variantId === variant.id);
			return { id: variant.id, impressions: row?.impressions ?? 0, conversions: row?.conversions ?? 0 };
		}),
		{ minSamplePerVariant: experiment.minSamples, winThreshold: experiment.winThreshold, seed: seed ?? Number.parseInt(stableHash(experiment.id).slice(0, 8), 16) },
	);
	return { allocation, stats };
}

/** Apply the winning variant to the page draft through the single write path (re-indexes facts/slugs/KV). */
export async function promoteVariant(svc: SektorService, experiment: ExperimentRow, variantId: string, principal: Principal): Promise<Result> {
	const variant = experiment.variants.find((candidate) => candidate.id === variantId);
	if (!variant) return fail("NOT_FOUND", `Experiment ${experiment.id} has no variant "${variantId}"`);
	const record = await svc.findPage("pages", experiment.pageSlug);
	if (!record) return fail("NOT_FOUND", `Page ${experiment.pageSlug} no longer exists`);
	const startedAt = Date.now();
	const before = { ...record.document, sections: upcastSectionTree(record.document.sections, svc.registry).sections };
	const found = findSection(before.sections, experiment.sectionId);
	if (!found) return fail("NOT_FOUND", `Section ${experiment.sectionId} no longer exists on ${experiment.pageSlug}`);
	let after;
	try {
		after = applyPatch(before, variant.ops.map((op) => ({ ...op, path: `${found.pointer}/props${op.path}`, ...("from" in op ? { from: `${found.pointer}/props${op.from}` } : {}) })));
	} catch (error) {
		if (error instanceof PatchError) return fail("PATCH_FAILED", `Variant ${variantId} no longer applies: ${error.message}`);
		throw error;
	}
	const touched = svc.stampTouched(before, after, principal);
	const evaluation = await svc.evaluateCandidate("pages", before, after, touched);
	if (evaluation.envelopeErrors.length > 0 || evaluation.blocking.length > 0) {
		return fail("VALIDATION_FAILED", `Promoting ${variantId} fails the policy gate`, { errors: evaluation.blocking.map((violation) => ({ code: violation.code, message: violation.message })) });
	}
	const committed = await svc.commitPage({
		collection: "pages",
		slug: experiment.pageSlug,
		record,
		after: pageState(after),
		principal,
		toolName: "bandit_promote",
		opKind: "patch",
		bytesIn: utf8ByteLength(JSON.stringify(variant.ops)),
		startedAt,
		policyScore: evaluation.afterGate.score,
	});
	if (!committed.ok) return committed;
	await svc.repository.updateExperiment(experiment.id, { status: "concluded", winnerVariantId: variantId });
	await svc.repository.addEpisode({ scopeSlug: experiment.pageSlug, sectionId: experiment.sectionId, summary: `Bandit ${experiment.id} promoted ${variantId}`, outcome: "promoted to draft" });
	return { ok: true, experimentId: experiment.id, promoted: variantId, newRev: committed.newRev, snapshotId: committed.snapshotId };
}

export interface BanditCronReport {
	evaluated: number;
	reweighted: number;
	drafted: string[];
	promoted: string[];
}

/** Cron optimisation loop: persist new weights; draft (or auto-promote) confident winners. */
export async function runBanditCron(svc: SektorService): Promise<BanditCronReport> {
	const repo = svc.repository;
	const report: BanditCronReport = { evaluated: 0, reweighted: 0, drafted: [], promoted: [] };
	for (const experiment of await repo.listExperiments({ status: "running" })) {
		report.evaluated++;
		const { allocation } = await allocationFor(repo, experiment);
		await repo.updateExperiment(experiment.id, { weights: allocation.weights, ...(allocation.recommendedWinner ? { winnerVariantId: allocation.recommendedWinner } : {}) });
		report.reweighted++;
		if (!allocation.recommendedWinner) continue;
		if (experiment.autoPromote) {
			const result = await promoteVariant(svc, experiment, allocation.recommendedWinner, { id: "sektor-cron", role: null, origin: "cron" });
			if (result.ok === true) report.promoted.push(experiment.id);
			continue;
		}
		const variant = experiment.variants.find((candidate) => candidate.id === allocation.recommendedWinner);
		await repo.upsertProposal({
			operator: "bandit",
			kind: "bandit_promotion",
			targetRef: `pages/${experiment.pageSlug}#${experiment.sectionId}`,
			payload: { experimentId: experiment.id, variantId: allocation.recommendedWinner, winProbability: allocation.winProbabilities[allocation.recommendedWinner] ?? 0, ops: variant?.ops ?? [], action: { tool: "cms_memory", action: "bandit_promote", payload: { experimentId: experiment.id, variantId: allocation.recommendedWinner } } },
		});
		report.drafted.push(experiment.id);
	}
	return report;
}

export async function banditAction(svc: SektorService, args: CmsMemoryArgs, principal: Principal): Promise<Result> {
	const repo = svc.repository;
	switch (args.action) {
		case "bandit_create": {
			const payload = BanditCreatePayload.safeParse(args.payload ?? {});
			if (!payload.success) return fail("BAD_REQUEST", payload.error.issues.map((issue) => issue.message).join("; "));
			const data = payload.data;
			const ids = new Set(data.variants.map((variant) => variant.id));
			if (ids.size !== data.variants.length) return fail("BAD_REQUEST", "variant ids must be unique");
			const record = await svc.findPage(data.collection ?? "pages", data.slug);
			if (!record) return fail("NOT_FOUND", `No page "${data.slug}"`);
			const sections = upcastSectionTree(record.document.sections, svc.registry).sections;
			const found = findSection(sections, data.sectionId);
			if (!found) return fail("NOT_FOUND", `Section ${data.sectionId} not found on ${data.slug}`);
			const definition = svc.registry.get(found.section.type);
			for (const variant of data.variants) {
				try {
					const props = applyPatch(found.section.props, variant.ops);
					const parsed = definition?.schema.safeParse(props);
					if (parsed && !parsed.success) return fail("VALIDATION_FAILED", `Variant ${variant.id} produces invalid ${found.section.type} props`, { issues: parsed.error.issues.slice(0, 5).map((issue) => issue.message) });
				} catch (error) {
					if (error instanceof PatchError) return fail("PATCH_FAILED", `Variant ${variant.id}: ${error.message}`);
					throw error;
				}
			}
			if ((await repo.listExperiments({ status: "running", pageSlug: data.slug })).length > 0) return fail("CONFLICT", `Page ${data.slug} already runs an experiment`);
			const weight = Math.round((1 / data.variants.length) * 10_000) / 10_000;
			const experiment = await repo.insertExperiment({
				id: createId("exp"),
				pageSlug: data.slug,
				sectionId: data.sectionId,
				status: "running",
				variants: data.variants,
				weights: Object.fromEntries(data.variants.map((variant) => [variant.id, weight])),
				winnerVariantId: null,
				minSamples: data.minSamples ?? 100,
				winThreshold: data.winThreshold ?? 0.95,
				autoPromote: data.autoPromote ?? false,
			});
			return { ok: true, experimentId: experiment.id, status: experiment.status, weights: experiment.weights };
		}
		case "bandit_status": {
			const payload = BanditRefPayload.safeParse(args.payload ?? {});
			if (!payload.success) return fail("BAD_REQUEST", payload.error.issues.map((issue) => issue.message).join("; "));
			const experiments = payload.data.experimentId ? [await repo.getExperiment(payload.data.experimentId)].filter((row): row is ExperimentRow => row !== undefined) : await repo.listExperiments();
			if (payload.data.experimentId && experiments.length === 0) return fail("NOT_FOUND", `No experiment ${payload.data.experimentId}`);
			const out = [];
			for (const experiment of experiments) {
				const { allocation, stats } = await allocationFor(repo, experiment);
				out.push({
					id: experiment.id,
					page: experiment.pageSlug,
					sectionId: experiment.sectionId,
					status: experiment.status,
					weights: experiment.weights,
					stats: stats.map((stat) => ({ variant: stat.variantId, impressions: stat.impressions, conversions: stat.conversions, scroll75: stat.scroll75Hits })),
					winProbabilities: allocation.winProbabilities,
					recommendedWinner: allocation.recommendedWinner,
					winner: experiment.winnerVariantId,
				});
			}
			return { ok: true, experiments: out };
		}
		case "bandit_promote": {
			const payload = BanditRefPayload.safeParse(args.payload ?? {});
			if (!payload.success || !payload.data.experimentId) return fail("BAD_REQUEST", "payload.experimentId is required");
			const experiment = await repo.getExperiment(payload.data.experimentId);
			if (!experiment) return fail("NOT_FOUND", `No experiment ${payload.data.experimentId}`);
			if (experiment.status === "concluded") return fail("CONFLICT", `Experiment ${experiment.id} already concluded (winner ${experiment.winnerVariantId ?? "none"})`);
			const { allocation } = await allocationFor(repo, experiment);
			const variantId = payload.data.variantId ?? allocation.recommendedWinner;
			if (!variantId) return fail("NO_WINNER", "No variant has reached the win threshold yet; pass variantId to force a promotion", { winProbabilities: allocation.winProbabilities });
			return promoteVariant(svc, experiment, variantId, principal);
		}
		default:
			return fail("BAD_REQUEST", `Unsupported bandit action ${args.action}`);
	}
}
