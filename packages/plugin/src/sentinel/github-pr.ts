/**
 * Optional GitHub Draft PR for a Repair Packet. Active only when `GITHUB_TOKEN` and
 * `GITHUB_REPO` ("owner/name") are configured; otherwise returns a structured config error.
 * Creates branch `sektor/repair-<packetId>`, commits `.sektor/repairs/<packetId>.md`
 * (packet + exact verify command) and opens a draft pull request.
 */
import type { RepairPacket } from "@sektor/core";

export type FetchLike = (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export type DraftPrResult =
	| { ok: true; url: string; branch: string; number: number }
	| { ok: false; code: "GITHUB_NOT_CONFIGURED"; message: string; missing: string[] }
	| { ok: false; code: "GITHUB_API_ERROR"; message: string; status: number; step: string };

function toBase64(text: string): string {
	let binary = "";
	for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
	return btoa(binary);
}

export function repairPrBody(packet: RepairPacket): string {
	return [
		`## Sektor Repair Packet \`${packet.id}\``,
		"",
		`- **Severity:** ${packet.severity} · **Kind:** ${packet.kind} · **Occurrences:** ${packet.occurrences}`,
		`- **Route:** \`${packet.route}\`${packet.sectionId ? ` · **Section:** \`${packet.sectionId}\`` : ""}${packet.sectionType ? ` (${packet.sectionType})` : ""}`,
		...(packet.filePath ? [`- **File:** \`${packet.filePath}\``] : []),
		...(packet.stackDigest ? ["", "```", packet.stackDigest, "```"] : []),
		"",
		"### Agent prompt",
		packet.agentPrompt,
		"",
		"### Verify",
		"```bash",
		packet.verifyCmd,
		"```",
		"",
		"```json",
		JSON.stringify(packet, null, 2),
		"```",
	].join("\n");
}

export async function openDraftRepairPr(env: Readonly<Record<string, unknown>>, packet: RepairPacket, fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<DraftPrResult> {
	const token = typeof env.GITHUB_TOKEN === "string" ? env.GITHUB_TOKEN : "";
	const repo = typeof env.GITHUB_REPO === "string" ? env.GITHUB_REPO : "";
	const missing = [...(token ? [] : ["GITHUB_TOKEN"]), ...(/^[\w.-]+\/[\w.-]+$/.test(repo) ? [] : ["GITHUB_REPO"])];
	if (missing.length > 0) return { ok: false, code: "GITHUB_NOT_CONFIGURED", message: `Set ${missing.join(" + ")} (wrangler secret put) to open draft PRs`, missing };
	const api = `https://api.github.com/repos/${repo}`;
	const headers = { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "sektor-sentinel", "x-github-api-version": "2022-11-28", "content-type": "application/json" };
	const call = async (step: string, path: string, init: { method?: string; body?: unknown } = {}, allow: number[] = []): Promise<Record<string, unknown> | DraftPrResult> => {
		const response = await fetchImpl(`${api}${path}`, { method: init.method ?? "GET", headers, ...(init.body ? { body: JSON.stringify(init.body) } : {}) });
		const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
		if (!response.ok && !allow.includes(response.status)) {
			return { ok: false, code: "GITHUB_API_ERROR", message: String(data.message ?? `HTTP ${response.status}`), status: response.status, step };
		}
		return data;
	};
	const isError = (value: Record<string, unknown> | DraftPrResult): value is DraftPrResult => value.ok === false && "code" in value;

	const meta = await call("repo", "");
	if (isError(meta)) return meta;
	const base = typeof env.GITHUB_BASE_BRANCH === "string" && env.GITHUB_BASE_BRANCH ? env.GITHUB_BASE_BRANCH : String(meta.default_branch ?? "main");
	const ref = await call("base-ref", `/git/ref/heads/${encodeURIComponent(base)}`);
	if (isError(ref)) return ref;
	const sha = String((ref.object as Record<string, unknown> | undefined)?.sha ?? "");
	const branch = `sektor/repair-${packet.id}`;
	const created = await call("branch", "/git/refs", { method: "POST", body: { ref: `refs/heads/${branch}`, sha } }, [422]);
	if (isError(created)) return created;
	const file = await call("file", `/contents/.sektor/repairs/${packet.id}.md`, {
		method: "PUT",
		body: { message: `sektor: repair packet ${packet.id} (${packet.kind} on ${packet.route})`, content: toBase64(repairPrBody(packet)), branch },
	}, [422]);
	if (isError(file)) return file;
	const pr = await call("pull", "/pulls", {
		method: "POST",
		body: { title: `Sektor repair: ${packet.kind} on ${packet.route}`, head: branch, base, body: repairPrBody(packet), draft: true },
	});
	if (isError(pr)) return pr;
	return { ok: true, url: String(pr.html_url ?? ""), branch, number: Number(pr.number ?? 0) };
}
