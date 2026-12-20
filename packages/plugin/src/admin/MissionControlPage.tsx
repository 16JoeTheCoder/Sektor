/**
 * Sektor Mission Control (`/_emdash/admin/plugins/sektor/health`), admin bundle only.
 * Five dense operational tabs, plain tables + inline SVG bars, no chart dependencies:
 *  1 Health & Repair Queue · 2 Flight Recorder & Rollback · 3 Branches & Previews ·
 *  4 Bandits & Operators · 5 Adapters, Facts & Audit.
 * Actions go through the same private routes as MCP (`mcp_cms_memory`), so every click is
 * validated, audited (keys only) and flight-recorded exactly like an agent call.
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";

import type { AdapterStatus, MergeConflict, RepairPacket } from "@sektor/core";

import type { AuditRow, ProposalRow, SessionSummary } from "../db/repository.js";
import { formatSelfHealPrompt, type SelfHealAlert } from "../engine/self-heal.js";
import type { RegistryDriftAlert, SectionFilePresence } from "../registry/loader.js";
import type { SektorAdminSiteConfig } from "../site-config.js";
import { callSektor } from "./api.js";
import { ConnectAgentTab } from "./ConnectAgentTab.js";
import { ReviewInboxTab } from "./ReviewInboxTab.js";
import { ADMIN_CSS } from "./styles.js";
import { SyncDriftCard } from "./SyncDriftCard.js";
import { ThemeStudioTab } from "./ThemeStudioTab.js";

type Packet = RepairPacket & { status: string; prUrl: string | null; firstSeen: string; lastSeen: string };
interface SnapshotView {
	id: string;
	seq: number;
	tool: string;
	target: string;
	ops: number;
	reverseOps: number;
	score: number | null;
	estTokensSaved: number;
	at: string;
	branch?: string;
	forward: unknown[];
	reverse: unknown[];
}
interface Experiment {
	id: string;
	page: string;
	sectionId: string;
	status: string;
	autoPromote: boolean;
	weights: Record<string, number>;
	winProbabilities: Record<string, number>;
	recommendedWinner: string | null;
	winner: string | null;
	variants: Array<{ id: string; label: string; impressions: number; conversions: number; scroll75: number }>;
}
interface MissionReport {
	ok: true;
	registry: { sections: Array<{ type: string; version: number; summary: string; files: SectionFilePresence | null }>; drift: RegistryDriftAlert[] };
	legacy: { total: number; pages: Array<{ slug: string; sectionIds: string[] }> };
	policy: Array<{ slug: string; score: number; errors: number }>;
	facts: Array<{ key: string; value: string | number | boolean | null; refs: Array<{ slug: string; sectionId: string; propPath: string }> }>;
	audit: AuditRow[];
	alerts: SelfHealAlert[];
	searchMode: string | null;
	cache: string;
	adapters: AdapterStatus[];
	mediaDelivery: string | null;
	repair: { packets: Packet[]; githubConfigured: boolean };
	flight: { sessions: SessionSummary[]; snapshots: SnapshotView[]; estTokensSavedTotal: number };
	branches: Array<{ slug: string; status: string; description: string; pages: string[]; createdAt: string }>;
	bandits: Experiment[];
	proposals: ProposalRow[];
	blastRadius: { maxPagesPerSession: number; maxBytesPerSession: number };
}

type Json = Record<string, unknown>;
const TABS = [
	["inbox", "Review Inbox"],
	["sync", "Sync & Drift"],
	["theme", "Theme Studio"],
	["connect", "Connect Agent"],
	["health", "Health & Repair Queue"],
	["flight", "Flight Recorder"],
	["branches", "Branches & Previews"],
	["bandits", "Bandits & Operators"],
	["adapters", "Adapters, Facts & Audit"],
] as const;
type Tab = (typeof TABS)[number][0];

const memory = (action: string, payload: Json = {}) => callSektor<Json>("mcp_cms_memory", { action, payload });

function Mark({ ok }: { ok: boolean }) {
	return <span aria-label={ok ? "present" : "missing"}>{ok ? "✓" : "✕"}</span>;
}

function Bar({ value, label }: { value: number; label: string }) {
	const pct = Math.max(0, Math.min(1, value));
	return (
		<svg width="120" height="10" role="img" aria-label={`${label} ${(pct * 100).toFixed(1)}%`}>
			<rect width="120" height="10" rx="3" fill="currentColor" opacity="0.12" />
			<rect width={Math.round(pct * 120)} height="10" rx="3" fill="currentColor" opacity="0.7" />
		</svg>
	);
}

function CopyButton({ text, label }: { text: string; label: string }) {
	const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
	return (
		<button type="button" onClick={() => navigator.clipboard.writeText(text).then(() => setState("copied")).catch(() => setState("failed"))}>
			{state === "copied" ? "Copied ✓" : state === "failed" ? "Clipboard blocked" : label}
		</button>
	);
}

function packetPrompt(packet: RepairPacket): string {
	return [
		"You are repairing a Sektor site (Code Lane). Scope: ONLY the file named below.",
		packet.agentPrompt,
		`filePath: ${packet.filePath ?? "(content lane)"}`,
		`route: ${packet.route}${packet.sectionId ? `#${packet.sectionId}` : ""} · occurrences: ${packet.occurrences}`,
		packet.stackDigest ? `stack: ${packet.stackDigest}` : "",
		`Verify with: ${packet.verifyCmd}`,
	]
		.filter(Boolean)
		.join("\n");
}

export function MissionControlPage({ config }: { config?: SektorAdminSiteConfig | undefined } = {}): ReactNode {
	const [report, setReport] = useState<MissionReport | null>(null);
	const [tab, setTab] = useState<Tab>("inbox");
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const [detail, setDetail] = useState<Json | null>(null);

	const load = useCallback(() => {
		setError(null);
		callSektor<MissionReport>("admin_mission")
			.then(setReport)
			.catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
	}, []);
	useEffect(load, [load]);

	const act = (key: string, run: () => Promise<Json>) => {
		setBusy(key);
		setNotice(null);
		run()
			.then((result) => {
				setDetail(result);
				setNotice(result.ok === false ? `✕ ${String(result.code)}: ${String(result.message)}` : `✓ ${key} done`);
				load();
			})
			.catch((reason: unknown) => setNotice(`✕ ${reason instanceof Error ? reason.message : String(reason)}`))
			.finally(() => setBusy(null));
	};

	if (error) return <p role="alert">Sektor Mission Control failed to load: {error}</p>;
	if (!report) return <p>Loading Sektor Mission Control…</p>;
	const openPackets = report.repair.packets.filter((packet) => packet.status === "open" || packet.status === "in_progress");

	return (
		<div className="sektor-health sektor-mission">
			<style>{ADMIN_CSS}</style>
			<div className="sektor-mc-tabs" role="tablist" aria-label="Mission Control">
				{TABS.map(([id, label]) => (
					<button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>
						{label}
						{id === "health" && openPackets.length > 0 ? ` (${openPackets.length})` : ""}
					</button>
				))}
				<button type="button" onClick={load} aria-label="Refresh">↻</button>
			</div>
			{notice ? <p role="status">{notice}</p> : null}

			{tab === "inbox" ? <ReviewInboxTab config={config} onMutated={load} /> : null}
			{tab === "sync" ? <SyncDriftCard onRepaired={load} /> : null}
			{tab === "theme" ? <ThemeStudioTab /> : null}
			{tab === "connect" ? <ConnectAgentTab /> : null}

			{tab === "health" ? (
				<>
					<section>
						<h2>Repair queue ({openPackets.length} open)</h2>
						<table>
							<thead>
								<tr><th>Severity</th><th>Kind</th><th>Route / section</th><th>File</th><th>Seen</th><th>Actions</th></tr>
							</thead>
							<tbody>
								{report.repair.packets.map((packet) => (
									<tr key={packet.id}>
										<td><span className={`sektor-badge sev-${packet.severity}`}>{packet.severity}</span> <span className="sektor-muted">{packet.status}</span></td>
										<td>{packet.kind}</td>
										<td><code>{packet.route}</code>{packet.sectionId ? <> #{packet.sectionId}</> : null}</td>
										<td><code>{packet.filePath ?? "—"}</code></td>
										<td>{packet.occurrences}× · {packet.lastSeen.slice(0, 16).replace("T", " ")}</td>
										<td className="sektor-actions">
											<CopyButton text={packetPrompt(packet)} label="Copy Self-Heal Agent Prompt" />
											{packet.prUrl ? <a href={packet.prUrl} target="_blank" rel="noreferrer">Draft PR ↗</a> : report.repair.githubConfigured ? <button type="button" disabled={busy !== null} onClick={() => act("open-pr", () => memory("sentinel_open_pr", { packetId: packet.id }))}>Open Draft PR</button> : null}
											{packet.status !== "resolved" ? <button type="button" disabled={busy !== null} onClick={() => act("resolve", () => memory("sentinel_resolve_packet", { packetId: packet.id }))}>Resolve</button> : null}
										</td>
									</tr>
								))}
							</tbody>
						</table>
						{report.repair.packets.length === 0 ? <p>No Sentinel anomalies. The beacon reports errors, poor vitals and 404/500 spikes here.</p> : null}
					</section>
					<section>
						<h2>Registry &amp; policy alerts ({report.alerts.length})</h2>
						<ul>
							{report.alerts.map((alert) => (
								<li key={alert.id}><strong>[{alert.kind}]</strong> {alert.title} <code>{alert.packet.filePath}</code> <CopyButton text={formatSelfHealPrompt(alert)} label="Copy Self-Heal Agent Prompt" /></li>
							))}
						</ul>
						<table>
							<thead><tr><th>Type</th><th>v</th><th>schema</th><th>Component</th><th>Preview</th><th>defaults</th><th>migrate</th></tr></thead>
							<tbody>
								{report.registry.sections.map((section) => (
									<tr key={section.type}>
										<td>{section.type}</td><td>{section.version}</td>
										<td><Mark ok={section.files?.schema ?? false} /></td><td><Mark ok={section.files?.component ?? false} /></td><td><Mark ok={section.files?.preview ?? false} /></td><td><Mark ok={section.files?.defaults ?? false} /></td><td><Mark ok={section.files?.migrate ?? false} /></td>
									</tr>
								))}
							</tbody>
						</table>
						<p>
							Legacy sections: {report.legacy.total}{" "}
							<button type="button" disabled={busy !== null || report.legacy.total === 0} onClick={() => act("sweep", () => callSektor<Json>("admin_sweep"))}>Run upcaster sweep</button>{" "}
							<button type="button" disabled={busy !== null} onClick={() => act("maintenance", () => callSektor<Json>("admin_maintenance"))}>Run full maintenance</button>
						</p>
						<p className="sektor-muted">Launch scores: {report.policy.map((row) => `${row.slug} ${row.score}`).join(" · ")}</p>
					</section>
				</>
			) : null}

			{tab === "flight" ? (
				<>
					<section>
						<h2>Sessions · ≈{report.flight.estTokensSavedTotal.toLocaleString()} tokens saved vs. CRUD (estimate)</h2>
						<p className="sektor-muted">Blast radius per session: {report.blastRadius.maxPagesPerSession} pages / {report.blastRadius.maxBytesPerSession.toLocaleString()} bytes.</p>
						<table>
							<thead><tr><th>Session</th><th>Commits</th><th>Pages</th><th>Bytes in</th><th>Saved</th><th>Last</th></tr></thead>
							<tbody>
								{report.flight.sessions.map((session) => (
									<tr key={session.sessionId}><td><code>{session.sessionId}</code></td><td>{session.commits}</td><td>{session.pages}</td><td>{session.bytesIn}</td><td>{session.estTokensSaved}</td><td>{session.lastAt.slice(0, 16).replace("T", " ")}</td></tr>
								))}
							</tbody>
						</table>
					</section>
					<section>
						<h2>Snapshot timeline</h2>
						<table>
							<thead><tr><th>#</th><th>Tool</th><th>Target</th><th>Δ ops (fwd/rev)</th><th>Score</th><th>At</th><th /></tr></thead>
							<tbody>
								{report.flight.snapshots.map((snapshot) => (
									<tr key={snapshot.id}>
										<td>{snapshot.seq}</td>
										<td>{snapshot.tool}</td>
										<td><code>{snapshot.target}</code></td>
										<td>
											<details>
												<summary>{snapshot.ops}/{snapshot.reverseOps}</summary>
												<pre className="sektor-pre">{JSON.stringify({ forward: snapshot.forward, reverse: snapshot.reverse }, null, 1)}</pre>
											</details>
										</td>
										<td>{snapshot.score ?? "—"}</td>
										<td>{snapshot.at.slice(11, 19)}</td>
										<td><button type="button" disabled={busy !== null} onClick={() => act("rollback", () => memory("flight_rollback", { snapshotId: snapshot.id }))}>Rollback to Snapshot</button></td>
									</tr>
								))}
							</tbody>
						</table>
					</section>
				</>
			) : null}

			{tab === "branches" ? (
				<section>
					<h2>D1 copy-on-write branches</h2>
					<form
						onSubmit={(event) => {
							event.preventDefault();
							const data = new FormData(event.currentTarget);
							act("branch-create", () => memory("branch_create", { branch: String(data.get("branch") ?? ""), pages: String(data.get("pages") ?? "").split(",").map((slug) => slug.trim()).filter(Boolean) }));
						}}
					>
						<label>Branch <input name="branch" pattern="[a-z0-9][a-z0-9-]{1,47}" required placeholder="spring-launch" /></label>{" "}
						<label>Fork pages <input name="pages" placeholder="home, pricing" /></label> <button type="submit" disabled={busy !== null}>Create</button>
					</form>
					<table>
						<thead><tr><th>Branch</th><th>Status</th><th>Pages</th><th>Actions</th></tr></thead>
						<tbody>
							{report.branches.map((branch) => (
								<tr key={branch.slug}>
									<td><code>{branch.slug}</code></td>
									<td>{branch.status}</td>
									<td>{branch.pages.join(", ") || "—"}</td>
									<td className="sektor-actions">
										{branch.status === "active" ? (
											<>
												<button type="button" disabled={busy !== null} onClick={() => act("preview", () => memory("branch_preview_url", { branch: branch.slug }))}>Preview URL</button>
												<button type="button" disabled={busy !== null} onClick={() => act("diff", () => memory("branch_diff", { branch: branch.slug }))}>3-way diff</button>
												<button type="button" disabled={busy !== null} onClick={() => act("merge", () => memory("branch_merge", { branch: branch.slug }))}>Merge</button>
												<button type="button" disabled={busy !== null} onClick={() => act("discard", () => memory("branch_discard", { branch: branch.slug }))}>Discard</button>
											</>
										) : null}
									</td>
								</tr>
							))}
						</tbody>
					</table>
					{detail && (detail.url || detail.pages || detail.conflicts) ? (
						<div>
							{typeof detail.url === "string" ? <p>Preview (noindex): <a href={detail.url} target="_blank" rel="noreferrer">{detail.url}</a></p> : null}
							{Array.isArray(detail.conflicts) ? (
								<ul>{(detail.conflicts as Array<MergeConflict & { slug: string }>).map((conflict, index) => <li key={index}><code>{conflict.slug}#{conflict.sectionId ?? "page"}{conflict.pointer}</code>: main {JSON.stringify(conflict.mainValue)} vs branch {JSON.stringify(conflict.branchValue)} — {conflict.resolutionHint}</li>)}</ul>
							) : null}
							{Array.isArray(detail.pages) ? <pre className="sektor-pre">{JSON.stringify(detail.pages, null, 1)}</pre> : null}
						</div>
					) : null}
				</section>
			) : null}

			{tab === "bandits" ? (
				<>
					<section>
						<h2>Thompson Sampling experiments</h2>
						{report.bandits.length === 0 ? <p>No experiments. Create one with <code>cms_memory bandit_create</code>.</p> : null}
						{report.bandits.map((experiment) => (
							<div key={experiment.id} className="sektor-card">
								<p><strong>{experiment.page}#{experiment.sectionId}</strong> · {experiment.status}{experiment.autoPromote ? " · auto-promote" : ""}{experiment.winner ? ` · winner ${experiment.winner}` : ""}</p>
								<table>
									<thead><tr><th>Variant</th><th>Impr.</th><th>Conv.</th><th>CR</th><th>Weight</th><th>P(win)</th></tr></thead>
									<tbody>
										{experiment.variants.map((variant) => (
											<tr key={variant.id}>
												<td>{variant.label} <code>{variant.id}</code></td>
												<td>{variant.impressions}</td><td>{variant.conversions}</td>
												<td>{variant.impressions > 0 ? `${((variant.conversions / variant.impressions) * 100).toFixed(1)}%` : "—"}</td>
												<td><Bar value={experiment.weights[variant.id] ?? 0} label="weight" /> {((experiment.weights[variant.id] ?? 0) * 100).toFixed(1)}%</td>
												<td><Bar value={experiment.winProbabilities[variant.id] ?? 0} label="win probability" /> {((experiment.winProbabilities[variant.id] ?? 0) * 100).toFixed(1)}%</td>
											</tr>
										))}
									</tbody>
								</table>
								{experiment.status === "running" ? (
									<button type="button" disabled={busy !== null || !experiment.recommendedWinner} onClick={() => act("promote", () => memory("bandit_promote", { experimentId: experiment.id }))}>
										{experiment.recommendedWinner ? `Promote Winner (${experiment.recommendedWinner})` : "Promote Winner (not yet confident)"}
									</button>
								) : null}
							</div>
						))}
						<p>
							<button type="button" disabled={busy !== null} onClick={() => act("cron-tick", () => callSektor<Json>("admin_maintenance"))}>Run Cron tick (maintenance + bandits)</button>
						</p>
					</section>
					<section>
						<h2>Operators (draft proposals only)</h2>
						<button type="button" disabled={busy !== null} onClick={() => act("redirect-drafts", () => memory("operator_run", { operator: "weekly404ToRedirectDrafts" }))}>Dry-run weekly404ToRedirectDrafts</button>
						<table>
							<thead><tr><th>Operator</th><th>Kind</th><th>Target</th><th>Proposal</th></tr></thead>
							<tbody>
								{report.proposals.map((proposal) => (
									<tr key={proposal.id}><td>{proposal.operator}</td><td>{proposal.kind}</td><td><code>{proposal.targetRef}</code></td><td><code className="sektor-clip">{JSON.stringify(proposal.payload).slice(0, 160)}</code></td></tr>
								))}
							</tbody>
						</table>
					</section>
				</>
			) : null}

			{tab === "adapters" ? (
				<>
					<section>
						<h2>Adapter seams</h2>
						<table>
							<thead><tr><th>Seam</th><th>Mode</th><th>Adapter</th><th>Binding</th></tr></thead>
							<tbody>
								{report.adapters.map((adapter) => (
									<tr key={adapter.seam}><td>{adapter.seam}</td><td><span className={`sektor-badge ${adapter.mode === "paid" ? "ok" : ""}`}>{adapter.mode === "paid" ? "Paid Adapter Active" : "Free Core"}</span></td><td>{adapter.kind}</td><td><code>{adapter.binding ?? "—"}</code></td></tr>
								))}
							</tbody>
						</table>
						<p className="sektor-muted">Cloudflare Images helper: {report.mediaDelivery ?? "off (set CF_IMAGES_DELIVERY_URL)"} · memory search: {report.searchMode ?? "?"} · brief cache: {report.cache}</p>
					</section>
					<section>
						<h2>Fact dependency graph</h2>
						<table>
							<thead><tr><th>Fact</th><th>Value</th><th>Bound by</th></tr></thead>
							<tbody>
								{report.facts.map((fact) => (
									<tr key={fact.key}><td><code>facts.{fact.key}</code></td><td>{fact.value === null ? "—" : String(fact.value)}</td><td>{fact.refs.length === 0 ? "unbound" : fact.refs.map((ref) => `${ref.slug}#${ref.sectionId} ${ref.propPath}`).join(" · ")}</td></tr>
								))}
							</tbody>
						</table>
					</section>
					<section>
						<h2>Audit log (keys only, no argument values)</h2>
						<table>
							<thead><tr><th>When</th><th>Origin</th><th>Tool</th><th>Arg keys</th><th>Target</th><th>Status</th><th>Bytes</th></tr></thead>
							<tbody>
								{report.audit.map((row) => (
									<tr key={row.id}><td>{row.createdAt.replace("T", " ").slice(0, 19)}</td><td>{row.origin}</td><td>{row.toolName}</td><td><code>{row.argKeys.join(", ")}</code></td><td>{row.targetRef ?? "—"}</td><td>{row.status}</td><td>{row.bytesIn}/{row.bytesOut}</td></tr>
								))}
							</tbody>
						</table>
					</section>
				</>
			) : null}
		</div>
	);
}

export function createMissionControlPage(config: SektorAdminSiteConfig): () => ReactNode {
	return function ConfiguredMissionControlPage() {
		return <MissionControlPage config={config} />;
	};
}
