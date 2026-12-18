/**
 * Pass 3 Unified "Approve & Ship" Review Inbox service.
 * Aggregates pending EmDash agent drafts, active D1 branches, open Sentinel repair packets,
 * actionable bandit experiments, and pending declarative operator proposals.
 * Every 1-click mutation explicitly refreshes `sektor_facts_refs`, `sektor_slug_index`,
 * and invalidates the KV L0 brief cache (EmDash hook-bypass discipline).
 */
import {
	deepEqual,
	formatHumanDiff,
	type ReviewInboxActionInput,
	type ReviewInboxResponse,
	type ReviewItem,
	type ReviewItemKind,
	type Section,
} from "@sektor/core";

import { allocationFor } from "../bandits/service.js";
import { draftData, listAllEntries, liveData, toPageDocument } from "../content/pages.js";
import { pageState, type Principal, type SektorService } from "../engine/service.js";
import { listPresenceLeases } from "../presence/service.js";
import { collectionsOf, sectionsFieldOf } from "../site-config.js";

function severityOrder(severity: ReviewItem["severity"]): number {
	switch (severity) {
		case "critical":
			return 0;
		case "high":
			return 1;
		case "medium":
			return 2;
		case "low":
			return 3;
		default:
			return 4;
	}
}

export async function buildReviewInbox(
	service: SektorService,
	now: () => Date = () => new Date(),
): Promise<ReviewInboxResponse> {
	await service.bootstrap();
	const repo = service.repository;
	const field = sectionsFieldOf(service.siteConfig);
	const items: ReviewItem[] = [];

	// 1. Pending EmDash Agent Drafts
	for (const collection of collectionsOf(service.siteConfig)) {
		const entries = await listAllEntries(service.contentHost, collection);
		for (const item of entries) {
			const hasPendingDraft = item.draftRevisionId !== null || item.status !== "published";
			if (!hasPendingDraft) continue;
			const slug = item.slug ?? item.id;
			const draftRaw = await draftData(service.contentHost, collection, item);
			const liveRaw = await liveData(service.contentHost, collection, item);
			const draftDoc = toPageDocument(item, draftRaw, field);
			const liveDoc = liveRaw ? toPageDocument(item, liveRaw, field) : null;
			const liveSections: Section[] = liveDoc ? liveDoc.sections : [];
			const cards = formatHumanDiff(liveSections, draftDoc.sections);
			// Skip already-reverted published pages whose full PageState (title, SEO, sections) matches live
			if (item.status === "published" && liveDoc && deepEqual(pageState(liveDoc), pageState(draftDoc))) continue;
			const scoreResult = await service.scoreDraft(collection, draftDoc);
			const apcaPass = !scoreResult.errors.some((err) => err.check === "design");
			const lastAuthor =
				draftDoc.sections.find((sec) => sec.meta.source === "agent")?.meta.createdBy ??
				draftDoc.sections[0]?.meta.source ??
				"agent";

			items.push({
				id: `${collection}/${slug}`,
				kind: "draft",
				status: item.status === "published" ? "pending_draft" : item.status,
				title: draftDoc.title || `/${slug}`,
				summary:
					cards.length > 0
						? cards.map((card) => card.label).slice(0, 3).join(" · ")
						: item.status === "draft"
							? `New draft page (${draftDoc.sections.length} section${draftDoc.sections.length === 1 ? "" : "s"})`
							: "Draft revision ready for review",
				targetRef: `${collection}/${slug}`,
				pageSlug: slug,
				collection,
				createdAt: item.updatedAt,
				author: lastAuthor,
				launchScore: scoreResult.score,
				apcaPass,
				severity: scoreResult.pass ? null : "medium",
				canApprove: scoreResult.pass,
				canReject: liveRaw !== null,
				approveLabel: "Approve & Publish",
				rejectLabel: "Reject & Rollback",
				diff: {
					beforeSections: liveSections,
					afterSections: draftDoc.sections,
					cards,
				},
				metadata: {
					entryId: item.id,
					errors: scoreResult.errors.length,
					warnings: scoreResult.warnings.length,
					sectionCount: draftDoc.sections.length,
				},
			});
		}
	}

	// 2. Active D1 Copy-on-Write Branches
	for (const branch of await repo.listBranches()) {
		if (branch.status !== "active") continue;
		const entries = await repo.listBranchEntries(branch.slug);
		const primary = entries[0];
		const beforeSections: Section[] = primary?.base.sections ?? [];
		const afterSections: Section[] = primary?.sections ?? [];
		const cards = primary ? formatHumanDiff(beforeSections, afterSections) : [];
		let launchScore: number | null = null;
		let apcaPass: boolean | null = null;
		if (primary) {
			const scored = await service.scoreDraft(primary.collection, {
				slug: primary.entrySlug,
				title: primary.tokens.title ?? primary.base.title,
				seo: primary.seo,
				sections: primary.sections,
			});
			launchScore = scored.score;
			apcaPass = !scored.errors.some((err) => err.check === "design");
		}
		items.push({
			id: branch.slug,
			kind: "branch",
			status: branch.status,
			title: `Branch: ${branch.slug}`,
			summary:
				cards.length > 0
					? `${entries.length} page(s) · ${cards.map((c) => c.label).slice(0, 2).join(" · ")}`
					: branch.description || `${entries.length} forked page(s) ready for 3-way merge`,
			targetRef: `branch/${branch.slug}`,
			pageSlug: primary?.entrySlug ?? null,
			collection: primary?.collection ?? null,
			createdAt: branch.updatedAt,
			author: branch.createdBy,
			launchScore,
			apcaPass,
			severity: null,
			canApprove: entries.length > 0,
			canReject: true,
			approveLabel: "Approve & Merge",
			rejectLabel: "Discard Branch",
			diff: primary ? { beforeSections, afterSections, cards } : null,
			metadata: {
				pageCount: entries.length,
				pages: entries.map((e) => `${e.collection}/${e.entrySlug}`).join(", "),
			},
		});
	}

	// 3. Open Sentinel Repair Packets
	for (const row of await repo.listRepairPackets()) {
		if (row.status !== "open" && row.status !== "in_progress") continue;
		const packet = row.packet;
		items.push({
			id: row.id,
			kind: "repair",
			status: row.status,
			title: `[${packet.kind}] ${packet.route}${packet.sectionId ? `#${packet.sectionId}` : ""}`,
			summary: `${packet.occurrences}× seen · ${packet.agentPrompt.slice(0, 140)}`,
			targetRef: packet.filePath ?? packet.route,
			pageSlug: packet.route === "/" ? "home" : packet.route.replace(/^\//, ""),
			collection: null,
			createdAt: row.lastSeenAt,
			author: "sentinel",
			launchScore: null,
			apcaPass: null,
			severity: packet.severity,
			canApprove: true,
			canReject: true,
			approveLabel: "Mark Resolved",
			rejectLabel: "Ignore Packet",
			diff: null,
			metadata: {
				occurrences: packet.occurrences,
				filePath: packet.filePath ?? null,
				prUrl: row.prUrl,
				verifyCmd: packet.verifyCmd,
			},
		});
	}

	// 4. Actionable Bandit Experiments
	for (const experiment of await repo.listExperiments()) {
		if (experiment.status === "concluded") continue;
		const { allocation, stats } = await allocationFor(repo, experiment);
		const totalImpressions = stats.reduce((sum, s) => sum + s.impressions, 0);
		const bestVariant =
			allocation.recommendedWinner ??
			Object.entries(allocation.winProbabilities).sort((a, b) => b[1] - a[1])[0]?.[0] ??
			experiment.variants[0]?.id ??
			null;
		const bestProb = bestVariant ? Math.round((allocation.winProbabilities[bestVariant] ?? 0) * 100) : 0;
		items.push({
			id: experiment.id,
			kind: "bandit",
			status: experiment.status,
			title: `Bandit: /${experiment.pageSlug}#${experiment.sectionId}`,
			summary: allocation.recommendedWinner
				? `Winner ready: ${allocation.recommendedWinner} (${bestProb}% P(win), ${totalImpressions} impressions)`
				: `${experiment.variants.length} variants · ${totalImpressions} impressions · leading ${bestVariant ?? "—"} (${bestProb}%)`,
			targetRef: `pages/${experiment.pageSlug}#${experiment.sectionId}`,
			pageSlug: experiment.pageSlug,
			collection: "pages",
			createdAt: experiment.updatedAt,
			author: "bandit-engine",
			launchScore: null,
			apcaPass: true,
			severity: null,
			canApprove: bestVariant !== null,
			canReject: true,
			approveLabel: bestVariant ? `Promote ${bestVariant}` : "Promote Winner",
			rejectLabel: "Conclude Experiment",
			diff: null,
			metadata: {
				recommendedWinner: allocation.recommendedWinner,
				bestVariant,
				impressions: totalImpressions,
				winPct: bestProb,
			},
		});
	}

	// 5. Pending Operator Proposals
	for (const proposal of await repo.listProposals()) {
		if (proposal.status !== "pending" && proposal.status !== "draft") continue;
		items.push({
			id: proposal.id,
			kind: "proposal",
			status: proposal.status,
			title: `${proposal.operator} · ${proposal.kind}`,
			summary: `${proposal.targetRef} — ${JSON.stringify(proposal.payload).slice(0, 140)}`,
			targetRef: proposal.targetRef,
			pageSlug: null,
			collection: null,
			createdAt: proposal.createdAt,
			author: proposal.operator,
			launchScore: null,
			apcaPass: null,
			severity: "low",
			canApprove: true,
			canReject: true,
			approveLabel: "Approve Proposal",
			rejectLabel: "Dismiss",
			diff: null,
			metadata: {
				operator: proposal.operator,
				proposalKind: proposal.kind,
			},
		});
	}

	items.sort((a, b) => {
		const sev = severityOrder(a.severity) - severityOrder(b.severity);
		if (sev !== 0) return sev;
		return b.createdAt.localeCompare(a.createdAt);
	});

	const counts: Record<ReviewItemKind | "all", number> = {
		all: items.length,
		draft: 0,
		branch: 0,
		repair: 0,
		bandit: 0,
		proposal: 0,
	};
	for (const item of items) counts[item.kind]++;

	const presence = await listPresenceLeases(repo, service.env, now);
	return {
		ok: true,
		counts,
		items,
		presence,
		generatedAt: now().toISOString(),
	};
}

async function refreshPageState(service: SektorService, collection: string, slug: string): Promise<void> {
	const entries = await listAllEntries(service.contentHost, collection);
	const found = entries.find((entry) => (entry.slug ?? entry.id) === slug);
	if (found) {
		await service.onContentSaved(collection, { id: found.id });
	} else {
		await service.briefCache.invalidate();
	}
}

export async function executeReviewInboxAction(
	service: SektorService,
	input: ReviewInboxActionInput,
	principal: Principal,
): Promise<Record<string, unknown>> {
	await service.bootstrap();
	const repo = service.repository;
	const field = sectionsFieldOf(service.siteConfig);

	switch (input.kind) {
		case "draft": {
			const [parsedCollection, parsedSlug] = input.id.includes("/")
				? [input.id.split("/")[0]!, input.id.split("/").slice(1).join("/")]
				: [input.collection ?? "pages", input.slug ?? input.id];
			const collection = input.collection ?? parsedCollection;
			const slug = input.slug ?? parsedSlug;

			if (input.action === "approve") {
				const result = await service.verify({ action: "publish", collection, slug }, principal);
				await refreshPageState(service, collection, slug);
				return { ...result, kind: "draft", action: "approve", targetRef: `${collection}/${slug}` };
			}

			// Reject: restore prior live revision through `service.commitPage()` so the causal
			// snapshot hash chain stays intact and future `flight_rollback` calls always succeed.
			const targetRef = `${collection}/${slug}`;
			const record = await service.findPage(collection, slug);
			if (!record) return { ok: false, code: "NOT_FOUND", message: `Draft ${targetRef} not found.` };
			const liveRaw = await liveData(service.contentHost, collection, record.item);
			if (!liveRaw) return { ok: false, code: "NO_LIVE_REVISION", message: `Draft ${targetRef} has no prior live state to roll back to.` };
			const liveDoc = toPageDocument(record.item, liveRaw, field);
			const restoredState = pageState(liveDoc);
			const score = (await service.scoreDraft(collection, liveDoc)).score;
			const startedAt = Date.now();
			const lease = await service.adapterRegistry.lock.acquire(`page:${collection}:${slug}`, 15_000);
			if (!lease) return { ok: false, code: "LOCKED", message: `Page ${targetRef} is currently locked by another edit.` };
			try {
				const committed = await service.commitPage({
					collection,
					slug,
					record,
					after: restoredState,
					principal,
					toolName: "inbox_reject",
					opKind: "rollback",
					bytesIn: JSON.stringify(input).length,
					startedAt,
					policyScore: score,
					skipBlastRadius: true,
				});
				if (!committed.ok) return committed;
				await repo.logAudit({
					origin: principal.origin,
					principalId: principal.id,
					toolName: "inbox_action",
					argKeys: ["action", "id", "kind"],
					targetRef,
					status: "ok",
					bytesIn: JSON.stringify(input).length,
					bytesOut: 0,
				});
				await repo.addEpisode({
					scopeSlug: slug,
					summary: `Review Inbox rejected draft ${targetRef} (causal snapshot ${committed.snapshotId})`,
					outcome: "restored live revision",
				});
				return {
					ok: true,
					kind: "draft",
					action: "reject",
					targetRef,
					snapshotId: committed.snapshotId,
					newRev: committed.newRev,
					revertedSections: formatHumanDiff(record.document.sections, liveDoc.sections).length,
				};
			} finally {
				await lease.release();
			}
		}

		case "branch": {
			const branchEntries = await repo.listBranchEntries(input.id);
			if (input.action === "approve") {
				const merged = await service.memory(
					{ action: "branch_merge", payload: { branch: input.id } },
					principal,
				);
				for (const entry of branchEntries) {
					await refreshPageState(service, entry.collection, entry.entrySlug);
				}
				await service.briefCache.invalidate();
				return { ...merged, kind: "branch", action: "approve", branch: input.id };
			}
			const discarded = await service.memory(
				{ action: "branch_discard", payload: { branch: input.id } },
				principal,
			);
			await service.briefCache.invalidate();
			return { ...discarded, kind: "branch", action: "reject", branch: input.id };
		}

		case "repair": {
			if (input.action === "approve") {
				const resolved = await service.memory(
					{ action: "sentinel_resolve_packet", payload: { packetId: input.id } },
					principal,
				);
				await service.briefCache.invalidate();
				return { ...resolved, kind: "repair", action: "approve", packetId: input.id };
			}
			const updated = await repo.driver.run(`UPDATE sektor_repair_packets SET status = 'ignored' WHERE id = ?`, [input.id]);
			if (updated.changes === 0) return { ok: false, code: "NOT_FOUND", message: `Repair packet ${input.id} not found.` };
			await repo.logAudit({
				origin: principal.origin,
				principalId: principal.id,
				toolName: "inbox_action",
				argKeys: ["action", "id", "kind"],
				targetRef: `repair/${input.id}`,
				status: "ok",
				bytesIn: JSON.stringify(input).length,
				bytesOut: 0,
			});
			await service.briefCache.invalidate();
			return { ok: true, kind: "repair", action: "reject", packetId: input.id, status: "ignored" };
		}

		case "bandit": {
			const experiment = await repo.getExperiment(input.id);
			if (!experiment) return { ok: false, code: "NOT_FOUND", message: `Experiment ${input.id} not found.` };
			if (input.action === "approve") {
				const { allocation } = await allocationFor(repo, experiment);
				const variantId =
					allocation.recommendedWinner ??
					Object.entries(allocation.winProbabilities).sort((a, b) => b[1] - a[1])[0]?.[0] ??
					experiment.variants[0]?.id;
				const promoted = await service.memory(
					{ action: "bandit_promote", payload: { experimentId: input.id, ...(variantId ? { variantId } : {}) } },
					principal,
				);
				await refreshPageState(service, "pages", experiment.pageSlug);
				return { ...promoted, kind: "bandit", action: "approve", experimentId: input.id };
			}
			const at = new Date().toISOString();
			const updated = await repo.driver.run(`UPDATE sektor_bandit_experiments SET status = 'concluded', updated_at = ? WHERE id = ?`, [at, input.id]);
			if (updated.changes === 0) return { ok: false, code: "NOT_FOUND", message: `Experiment ${input.id} not found.` };
			await repo.logAudit({
				origin: principal.origin,
				principalId: principal.id,
				toolName: "inbox_action",
				argKeys: ["action", "id", "kind"],
				targetRef: `bandit/${input.id}`,
				status: "ok",
				bytesIn: JSON.stringify(input).length,
				bytesOut: 0,
			});
			await service.briefCache.invalidate();
			return { ok: true, kind: "bandit", action: "reject", experimentId: input.id, status: "concluded" };
		}

		case "proposal": {
			const nextStatus = input.action === "approve" ? "approved" : "dismissed";
			const updated = await repo.driver.run(`UPDATE sektor_proposals SET status = ? WHERE id = ?`, [nextStatus, input.id]);
			if (updated.changes === 0) return { ok: false, code: "NOT_FOUND", message: `Proposal ${input.id} not found.` };
			await repo.logAudit({
				origin: principal.origin,
				principalId: principal.id,
				toolName: "inbox_action",
				argKeys: ["action", "id", "kind"],
				targetRef: `proposal/${input.id}`,
				status: "ok",
				bytesIn: JSON.stringify(input).length,
				bytesOut: 0,
			});
			await service.briefCache.invalidate();
			return { ok: true, kind: "proposal", action: input.action, proposalId: input.id, status: nextStatus };
		}
	}
}
