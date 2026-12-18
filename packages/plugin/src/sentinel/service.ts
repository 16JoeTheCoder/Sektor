/** `cms_memory` sentinel actions: list / resolve Repair Packets and open optional draft PRs. */
import { fail, type Failure, type Principal, type SektorService } from "../engine/service.js";
import { PacketListPayload, PacketRefPayload, type CmsMemoryArgs } from "../mcp/schemas.js";
import { openDraftRepairPr, type FetchLike } from "./github-pr.js";

type Result = Record<string, unknown> | Failure;

/** Injectable fetch for the GitHub client (tests); defaults to global fetch. */
export const sentinelRuntime: { fetch?: FetchLike | undefined } = {};

export async function sentinelAction(svc: SektorService, args: CmsMemoryArgs, principal: Principal): Promise<Result> {
	const repo = svc.repository;
	switch (args.action) {
		case "sentinel_list_packets": {
			const payload = PacketListPayload.safeParse(args.payload ?? {});
			if (!payload.success) return fail("BAD_REQUEST", payload.error.issues.map((issue) => issue.message).join("; "));
			const rows = await repo.listRepairPackets(payload.data.status ?? "open");
			return {
				ok: true,
				packets: rows.slice(0, 10).map((row) => ({ ...row.packet, status: row.status, prUrl: row.prUrl, lastSeen: row.lastSeenAt })),
				total: rows.length,
				githubConfigured: typeof svc.env.GITHUB_TOKEN === "string" && typeof svc.env.GITHUB_REPO === "string",
			};
		}
		case "sentinel_resolve_packet": {
			const payload = PacketRefPayload.safeParse(args.payload ?? {});
			if (!payload.success) return fail("BAD_REQUEST", payload.error.issues.map((issue) => issue.message).join("; "));
			const status = payload.data.status ?? "resolved";
			if (!(await repo.setRepairPacketStatus(payload.data.packetId, status))) return fail("NOT_FOUND", `No repair packet ${payload.data.packetId}`);
			await svc.briefCache.invalidate();
			await repo.addEpisode({ scopeSlug: "*", summary: `Repair packet ${payload.data.packetId} marked ${status}`, outcome: `by ${principal.origin}` });
			return { ok: true, packetId: payload.data.packetId, status };
		}
		case "sentinel_open_pr": {
			const payload = PacketRefPayload.safeParse(args.payload ?? {});
			if (!payload.success) return fail("BAD_REQUEST", payload.error.issues.map((issue) => issue.message).join("; "));
			const row = await repo.getRepairPacket(payload.data.packetId);
			if (!row) return fail("NOT_FOUND", `No repair packet ${payload.data.packetId}`);
			if (row.prUrl) return { ok: true, packetId: row.id, prUrl: row.prUrl, existing: true };
			const result = await openDraftRepairPr(svc.env, row.packet, sentinelRuntime.fetch);
			if (!result.ok) return { ...result };
			await repo.setRepairPacketStatus(row.id, "in_progress", result.url);
			await svc.briefCache.invalidate();
			return { ok: true, packetId: row.id, prUrl: result.url, branch: result.branch };
		}
		default:
			return fail("BAD_REQUEST", `Unsupported sentinel action ${args.action}`);
	}
}
