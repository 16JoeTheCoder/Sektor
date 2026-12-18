/**
 * Weekly maintenance (Cron Triggers -> EmDash scheduler -> plugin `cron` hook):
 * compacts episode memory, prunes orphaned episodes, persists lazily-upcasted
 * legacy sections and refreshes the media index.
 */
import { runBanditCron, type BanditCronReport } from "../bandits/service.js";
import type { SektorService, ServiceLog } from "../engine/service.js";
import { weekly404ToRedirectDrafts } from "../operators/runners.js";

export const MAINTENANCE_TASK = "sektor-maintenance";
export const MAINTENANCE_SCHEDULE = "0 3 * * 0"; // Sundays 03:00 UTC
/** Bandit optimisation loop (EmDash's 5-minute heartbeat dispatches it hourly). */
export const BANDIT_TASK = "sektor-bandits";
export const BANDIT_SCHEDULE = "0 * * * *";

export interface MaintenanceReport {
	compacted: number;
	pruned: number;
	sweptPages: number;
	sweptSections: number;
	sweepFailures: Array<{ slug: string; error: string }>;
	mediaIndexed: number;
	factPagesIndexed: number;
	bandits: BanditCronReport;
	redirectDrafts: number;
}

export async function runMaintenance(service: SektorService, log: ServiceLog): Promise<MaintenanceReport> {
	const episodes = await service.compactEpisodes();
	const sweep = await service.sweepLegacySections();
	const mediaIndexed = await service.syncMediaIndex();
	const factPagesIndexed = await service.rebuildFactRefs();
	const bandits = await runBanditCron(service);
	const redirects = await weekly404ToRedirectDrafts(service);
	const report: MaintenanceReport = {
		compacted: episodes.compacted,
		pruned: episodes.pruned,
		sweptPages: sweep.pages,
		sweptSections: sweep.sections,
		sweepFailures: sweep.failures,
		mediaIndexed,
		factPagesIndexed,
		bandits,
		redirectDrafts: Array.isArray(redirects.proposals) ? redirects.proposals.length : 0,
	};
	if (sweep.failures.length > 0) log.warn("[sektor] maintenance finished with sweep failures", report);
	else log.info("[sektor] maintenance finished", report);
	return report;
}

export async function runBanditTick(service: SektorService, log: ServiceLog): Promise<BanditCronReport> {
	await service.bootstrap();
	const report = await runBanditCron(service);
	log.info("[sektor] bandit tick", report);
	return report;
}
