/**
 * Server-side Mission Control payload (route `admin_mission`). Aggregates the five tabs in
 * one read: health + repair queue, flight recorder, branches, bandits/operators, adapters
 * + facts + key-only audit. Never imported by public bundles (no React here either).
 */
import type { SektorService } from "../engine/service.js";
import { allocationFor } from "../bandits/service.js";
import { compactSnapshot } from "../telemetry/recorder.js";

export async function missionControl(service: SektorService): Promise<Record<string, unknown>> {
	const repo = service.repository;
	const health = await service.health();
	const packets = await repo.listRepairPackets();
	const snapshots = await repo.listSnapshots({ limit: 40 });
	const branches = [];
	for (const branch of await repo.listBranches()) {
		const entries = await repo.listBranchEntries(branch.slug);
		branches.push({ slug: branch.slug, status: branch.status, description: branch.description, pages: entries.map((entry) => `${entry.collection}/${entry.entrySlug}`), createdAt: branch.createdAt });
	}
	const experiments = [];
	for (const experiment of await repo.listExperiments()) {
		const { allocation, stats } = await allocationFor(repo, experiment);
		experiments.push({
			id: experiment.id,
			page: experiment.pageSlug,
			sectionId: experiment.sectionId,
			status: experiment.status,
			autoPromote: experiment.autoPromote,
			weights: experiment.weights,
			winProbabilities: allocation.winProbabilities,
			recommendedWinner: allocation.recommendedWinner,
			winner: experiment.winnerVariantId,
			variants: experiment.variants.map((variant) => {
				const stat = stats.find((row) => row.variantId === variant.id);
				return { id: variant.id, label: variant.label, impressions: stat?.impressions ?? 0, conversions: stat?.conversions ?? 0, scroll75: stat?.scroll75Hits ?? 0 };
			}),
		});
	}
	return {
		...health,
		adapters: service.adapterStatus,
		mediaDelivery: service.adapterRegistry.mediaDelivery?.kind ?? null,
		repair: {
			packets: packets.map((row) => ({ ...row.packet, status: row.status, prUrl: row.prUrl, firstSeen: row.firstSeenAt, lastSeen: row.lastSeenAt })),
			githubConfigured: typeof service.env.GITHUB_TOKEN === "string" && typeof service.env.GITHUB_REPO === "string",
		},
		flight: {
			sessions: await repo.listSessions(20),
			snapshots: snapshots.map((row) => ({ ...compactSnapshot(row), forward: row.forwardOps.slice(0, 12), reverse: row.reverseOps.slice(0, 12) })),
			estTokensSavedTotal: await repo.totalTokensSaved(),
		},
		branches,
		bandits: experiments,
		proposals: (await repo.listProposals()).slice(0, 50),
		blastRadius: service.blastRadius,
	};
}
