/**
 * Edge Sentinel anomaly clustering + Repair Packet synthesis. Deterministic: volatile
 * noise (query strings, chunk hashes, line:col, ids, numbers) is stripped before the
 * SHA-256 signature is computed, so the same defect always lands in the same cluster.
 */
import type { SectionRegistryMap } from "../contracts/section.js";
import { estimateTokens } from "../context/brief.js";
import { sha256Hex } from "../util/crypto.js";
import { truncate } from "../util/json.js";
import {
	PASS2_BUDGETS,
	type AnomalyCluster,
	type RepairAlertTuple,
	type RepairPacket,
	type RepairSeverity,
	type SentinelEvent,
	type SentinelEventKind,
} from "../pass2/contracts.js";

/** Core Web Vitals "poor" thresholds; values at or below are not anomalies. */
export const VITAL_THRESHOLDS: Readonly<Record<"lcp" | "cls" | "inp", number>> = { lcp: 4000, cls: 0.25, inp: 500 };

/** Scanner/bot noise that never counts towards a 404 spike. */
export const SCANNER_PATH_PATTERN = /^\/(wp-(login|admin|content|includes)|xmlrpc\.php|\.env|\.git|\.aws|\.ds_store|phpmyadmin|cgi-bin|vendor\/phpunit|server-status|config\.(php|json|yml)|admin\.php|boaform|actuator)(\/|$|\.)/i;
export const BOT_USER_AGENT_PATTERN = /bot|crawl|spider|slurp|scan|nikto|sqlmap|masscan|zgrab|httpclient|python-requests|go-http-client|libwww/i;

export function isScannerNoise(path: string, userAgent?: string | null): boolean {
	return SCANNER_PATH_PATTERN.test(path) || (userAgent !== undefined && userAgent !== null && BOT_USER_AGENT_PATTERN.test(userAgent));
}

/** `/blog/2026/hello?x=1` -> `/blog/:n/hello`; ids/hashes/uuids collapse to placeholders. */
export function normalizeRoute(route: string): string {
	const path = (route.split(/[?#]/)[0] ?? "/").trim() || "/";
	const parts = path
		.split("/")
		.filter((part) => part.length > 0)
		.map((part) => {
			if (/^[0-9]+$/.test(part)) return ":n";
			if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(part)) return ":uuid";
			if (/^[0-9a-f]{12,}$/i.test(part) || /^[A-Za-z0-9_-]{24,}$/.test(part)) return ":id";
			return part.toLowerCase();
		});
	return `/${parts.join("/")}`.slice(0, 200);
}

/** Strip volatile fragments so equivalent errors share one signature. */
export function normalizeMessage(message: string): string {
	return message
		.replace(/[^\s@<>()'"]+@[^\s@<>()'"]+\.[A-Za-z]{2,}/g, "[email]")
		.replace(/https?:\/\/[^\s)'"]+/g, (url) => url.replace(/^https?:\/\/[^/]+/, "").replace(/[?#].*$/, ""))
		.replace(/\.[A-Za-z0-9_-]{6,12}\.(m?js|css)\b/g, ".[hash].$1")
		.replace(/:\d+:\d+/g, ":L:C")
		.replace(/\bline \d+/gi, "line N")
		.replace(/\b[0-9a-f]{8,}\b/gi, "[hex]")
		.replace(/\b\d+(\.\d+)?\b/g, "N")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 300);
}

/** First meaningful stack frames, normalized, <= 200 chars. */
export function digestStack(stack: string | undefined): string {
	if (!stack) return "";
	const frames = stack
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0 && !/^(Error|TypeError|ReferenceError|RangeError|SyntaxError)\b/.test(line))
		.slice(0, 4)
		.map((line) => normalizeMessage(line.replace(/^at\s+/, "")));
	return truncate(frames.join(" < "), 200);
}

export async function signatureHash(kind: SentinelEventKind, route: string, sectionId: string | null | undefined, message: string | undefined): Promise<string> {
	const key = [kind, normalizeRoute(route), sectionId ?? "", normalizeMessage(message ?? "")].join("|");
	return (await sha256Hex(key)).slice(0, 16);
}

/** Whether an event is an anomaly worth clustering (vitals only above "poor" thresholds). */
export function isAnomaly(event: Pick<SentinelEvent, "kind" | "metricValue">): boolean {
	if (event.kind === "lcp" || event.kind === "cls" || event.kind === "inp") {
		return typeof event.metricValue === "number" && event.metricValue > VITAL_THRESHOLDS[event.kind];
	}
	return true;
}

export async function clusterEvents(events: readonly SentinelEvent[]): Promise<AnomalyCluster[]> {
	const clusters = new Map<string, AnomalyCluster>();
	for (const event of events) {
		if (!isAnomaly(event)) continue;
		const hash = await signatureHash(event.kind, event.route, event.sectionId, event.message);
		const existing = clusters.get(hash);
		const metric = typeof event.metricValue === "number" ? event.metricValue : null;
		if (existing) {
			existing.occurrences++;
			if (event.at < existing.firstSeen) existing.firstSeen = event.at;
			if (event.at > existing.lastSeen) existing.lastSeen = event.at;
			if (metric !== null) existing.maxMetric = Math.max(existing.maxMetric ?? metric, metric);
			if (!existing.stackDigest && event.stack) existing.stackDigest = digestStack(event.stack);
			if (!existing.sectionType && event.sectionType) existing.sectionType = event.sectionType;
			continue;
		}
		clusters.set(hash, {
			signatureHash: hash,
			kind: event.kind,
			route: normalizeRoute(event.route),
			sectionId: event.sectionId ?? null,
			sectionType: event.sectionType ?? null,
			normalizedMessage: normalizeMessage(event.message ?? ""),
			stackDigest: digestStack(event.stack),
			occurrences: 1,
			firstSeen: event.at,
			lastSeen: event.at,
			maxMetric: metric,
		});
	}
	return [...clusters.values()].sort((a, b) => b.occurrences - a.occurrences || a.signatureHash.localeCompare(b.signatureHash));
}

export function severityFor(cluster: Pick<AnomalyCluster, "kind" | "occurrences">): RepairSeverity {
	switch (cluster.kind) {
		case "http_500":
			return "critical";
		case "hydration_error":
		case "js_error":
		case "unhandled_rejection":
			return cluster.occurrences >= 5 ? "high" : "medium";
		case "http_404":
			return cluster.occurrences >= 5 ? "high" : "low";
		default:
			return "medium";
	}
}

function filePathFor(cluster: AnomalyCluster, registry: SectionRegistryMap): string | undefined {
	const type = cluster.sectionType;
	if (type && registry.has(type)) return `src/sections/${type}/Component.astro`;
	if (cluster.kind === "http_500") return "src/pages/[slug].astro";
	if (cluster.kind === "lcp" || cluster.kind === "cls" || cluster.kind === "inp") return "src/layouts/Base.astro";
	return undefined;
}

function promptFor(cluster: AnomalyCluster, filePath: string | undefined, verifyCmd: string): string {
	const where = filePath ? ` in ${filePath}` : "";
	switch (cluster.kind) {
		case "http_404":
			return `Route ${cluster.route} 404s (${cluster.occurrences}x). Add a 301 via cms_memory operator_run weekly404ToRedirectDrafts or restore the page. Verify: ${verifyCmd}`;
		case "lcp":
		case "cls":
		case "inp":
			return `Fix poor ${cluster.kind.toUpperCase()} (${cluster.maxMetric ?? "?"}) on ${cluster.route}${where}. Change only that file. Verify: ${verifyCmd}`;
		default:
			return `Fix ${cluster.kind} "${truncate(cluster.normalizedMessage, 90)}" on ${cluster.route}${cluster.sectionId ? `#${cluster.sectionId}` : ""}${where}. Change only that file. Verify: ${verifyCmd}`;
	}
}

/** Build a bounded (<= 250 estimated tokens) Repair Packet for one cluster. */
export function synthesizeRepairPacket(cluster: AnomalyCluster, registry: SectionRegistryMap): RepairPacket {
	const filePath = filePathFor(cluster, registry);
	const verifyCmd = cluster.kind === "http_404" ? `curl -sI ${cluster.route}` : `sektor verify --routes ${cluster.route} --json`;
	const build = (messageMax: number, digestMax: number, withRepro: boolean): RepairPacket => {
		const trimmed: AnomalyCluster = { ...cluster, normalizedMessage: truncate(cluster.normalizedMessage, messageMax) };
		return {
			id: `rp_${cluster.signatureHash.slice(0, 12)}`,
			signatureHash: cluster.signatureHash,
			severity: severityFor(cluster),
			kind: cluster.kind,
			route: cluster.route,
			...(cluster.sectionType ? { sectionType: cluster.sectionType } : {}),
			...(cluster.sectionId ? { sectionId: cluster.sectionId } : {}),
			...(filePath ? { filePath } : {}),
			occurrences: cluster.occurrences,
			stackDigest: truncate(cluster.stackDigest, digestMax),
			...(withRepro
				? { reproPayload: { route: cluster.route, ...(trimmed.normalizedMessage ? { message: trimmed.normalizedMessage } : {}), ...(cluster.maxMetric !== null ? { metric: cluster.maxMetric } : {}) } }
				: {}),
			verifyCmd,
			agentPrompt: promptFor(trimmed, filePath, verifyCmd),
		};
	};
	const attempts: Array<[number, number, boolean]> = [
		[160, 200, true],
		[100, 160, true],
		[80, 120, false],
		[48, 80, false],
		[24, 40, false],
	];
	let packet = build(160, 200, true);
	for (const [messageMax, digestMax, withRepro] of attempts) {
		packet = build(messageMax, digestMax, withRepro);
		if (estimateTokens(packet) <= PASS2_BUDGETS.repairPacketTokens) break;
	}
	return packet;
}

const SEVERITY_RANK: Readonly<Record<RepairSeverity, number>> = { critical: 0, high: 1, medium: 2, low: 3 };

/** Top-N open high/critical packets as compact L0 tuples. */
export function repairAlertTuples(packets: ReadonlyArray<Pick<RepairPacket, "id" | "kind" | "route" | "severity" | "occurrences"> & { sectionId?: string | undefined }>, limit = 3): RepairAlertTuple[] {
	return [...packets]
		.filter((packet) => packet.severity === "high" || packet.severity === "critical")
		.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.occurrences - a.occurrences || a.id.localeCompare(b.id))
		.slice(0, limit)
		.map((packet) => [packet.id, packet.kind, truncate(packet.route, 48), packet.sectionId ?? ""]);
}
