/**
 * `/_sektor/telemetry` ingest + middleware 404/500 trap. Host-agnostic: runs in the Astro
 * edge middleware (no plugin context) with a `SektorRepository` over `getDb()`.
 * Stores only signatures, routes, section ids/types, metric values and normalized stack
 * digests: never raw messages, IPs, user agents, cookies or visitor ids.
 */
import {
	SECTION_ID_PATTERN,
	SECTION_TYPE_PATTERN,
	digestStack,
	isAnomaly,
	isScannerNoise,
	normalizeMessage,
	normalizeRoute,
	signatureHash,
	synthesizeRepairPacket,
	type SectionRegistryMap,
	type SentinelEventKind,
	type TelemetrySinkAdapter,
} from "@sektor/core";
import { z } from "zod";

import type { SektorRepository } from "../db/repository.js";
import { BEACON_KIND_CODES } from "./beacon.js";

export const MAX_TELEMETRY_BYTES = 16_384;
/** Max stored events per signature per minute (excess is dropped and counted). */
export const SIGNATURE_RATE_LIMIT_PER_MINUTE = 20;

/** Accepts the beacon's single-letter codes and full kind names (curl, tests, other clients). */
const ClientKind = z
	.enum(["j", "u", "h", "l", "c", "n", "js_error", "unhandled_rejection", "hydration_error", "lcp", "cls", "inp"])
	.transform((code): SentinelEventKind => (code.length === 1 ? BEACON_KIND_CODES[code as keyof typeof BEACON_KIND_CODES] : (code as SentinelEventKind)));

export const TelemetryPayloadSchema = z
	.object({
		r: z.string().min(1).max(300).regex(/^\//),
		s: z
			.array(
				z
					.object({
						k: ClientKind,
						m: z.string().max(300).optional(),
						v: z.number().finite().min(0).max(10_000_000).optional(),
						i: z.string().regex(SECTION_ID_PATTERN).optional(),
						y: z.string().regex(SECTION_TYPE_PATTERN).optional(),
						t: z.string().max(500).optional(),
					})
					.strict(),
			)
			.max(20)
			.optional(),
		b: z
			.array(
				z
					.object({
						x: z.string().min(1).max(64),
						a: z.string().min(1).max(32),
						e: z.enum(["i", "c", "s"]),
					})
					.strict(),
			)
			.max(20)
			.optional(),
	})
	.strict()
	.refine((payload) => (payload.s?.length ?? 0) + (payload.b?.length ?? 0) > 0, { message: "payload carries no events" });

export type TelemetryPayload = z.infer<typeof TelemetryPayloadSchema>;

export interface IngestDeps {
	repo: SektorRepository;
	registry: SectionRegistryMap;
	now: () => Date;
	telemetry?: TelemetrySinkAdapter | undefined;
}

export interface IngestOutcome {
	accepted: number;
	dropped: number;
	packets: string[];
	bandit: number;
}

interface RawEvent {
	kind: SentinelEventKind;
	route: string;
	message?: string | undefined;
	metric?: number | undefined;
	sectionId?: string | undefined;
	sectionType?: string | undefined;
	stack?: string | undefined;
}

/** Record one anomaly: rate-limit by signature, store the event, upsert its Repair Packet. */
export async function recordAnomaly(deps: IngestDeps, event: RawEvent): Promise<{ stored: boolean; packetId?: string }> {
	if (!isAnomaly({ kind: event.kind, metricValue: event.metric })) return { stored: false };
	const at = deps.now();
	const iso = at.toISOString();
	const route = normalizeRoute(event.route);
	const hash = await signatureHash(event.kind, route, event.sectionId, event.message);
	const recent = await deps.repo.countSentinelEventsSince(hash, new Date(at.getTime() - 60_000).toISOString());
	if (recent >= SIGNATURE_RATE_LIMIT_PER_MINUTE) return { stored: false };
	const stackDigest = digestStack(event.stack);
	await deps.repo.insertSentinelEvent({
		signatureHash: hash,
		kind: event.kind,
		route,
		sectionId: event.sectionId ?? null,
		sectionType: event.sectionType ?? null,
		metricValue: event.metric ?? null,
		stackDigest,
		createdAt: iso,
	});
	const existing = await deps.repo.getRepairPacketBySignature(hash);
	const occurrences = (existing?.occurrences ?? 0) + 1;
	const packet = synthesizeRepairPacket(
		{
			signatureHash: hash,
			kind: event.kind,
			route,
			sectionId: event.sectionId ?? existing?.packet.sectionId ?? null,
			sectionType: event.sectionType ?? existing?.packet.sectionType ?? null,
			normalizedMessage: normalizeMessage(event.message ?? ""),
			stackDigest: stackDigest || existing?.packet.stackDigest || "",
			occurrences,
			firstSeen: existing?.firstSeenAt ?? iso,
			lastSeen: iso,
			maxMetric: event.metric ?? null,
		},
		deps.registry,
	);
	const row = await deps.repo.upsertRepairPacket({ packet, occurrencesDelta: 1, at: iso });
	await deps.telemetry?.emit({
		name: `sentinel.${event.kind}`,
		at: iso,
		attributes: { signature: hash, route, section: event.sectionId ?? "", metric: event.metric ?? 0 },
	});
	return { stored: true, packetId: row.id };
}

/** Parse + ingest a beacon body. Returns `null` for malformed payloads (caller answers 400). */
export async function ingestTelemetry(deps: IngestDeps, body: string): Promise<IngestOutcome | null> {
	if (body.length === 0 || body.length > MAX_TELEMETRY_BYTES) return null;
	let raw: unknown;
	try {
		raw = JSON.parse(body);
	} catch {
		return null;
	}
	const parsed = TelemetryPayloadSchema.safeParse(raw);
	if (!parsed.success) return null;
	const payload = parsed.data;
	const outcome: IngestOutcome = { accepted: 0, dropped: 0, packets: [], bandit: 0 };
	for (const event of payload.s ?? []) {
		const result = await recordAnomaly(deps, { kind: event.k, route: payload.r, message: event.m, metric: event.v, sectionId: event.i, sectionType: event.y, stack: event.t });
		if (result.stored) {
			outcome.accepted++;
			if (result.packetId && !outcome.packets.includes(result.packetId)) outcome.packets.push(result.packetId);
		} else outcome.dropped++;
	}
	for (const event of payload.b ?? []) {
		const field = event.e === "i" ? "impressions" : event.e === "c" ? "conversions" : "scroll_75_hits";
		const experiment = await deps.repo.getExperiment(event.x);
		if (experiment?.status === "running" && experiment.variants.some((variant) => variant.id === event.a) && (await deps.repo.incrementBanditStat(event.x, event.a, field))) {
			outcome.bandit++;
		} else outcome.dropped++;
	}
	return outcome;
}

/** Middleware trap: unhandled 500s and non-bot 404s (scanner paths like /wp-login.php are ignored). */
export async function recordHttpAnomaly(deps: IngestDeps, input: { status: number; path: string; userAgent: string | null; message?: string }): Promise<boolean> {
	if (input.status !== 404 && input.status < 500) return false;
	if (input.status === 404 && isScannerNoise(input.path, input.userAgent)) return false;
	const result = await recordAnomaly(deps, { kind: input.status === 404 ? "http_404" : "http_500", route: input.path, message: input.message ?? `HTTP ${input.status}` });
	return result.stored;
}
