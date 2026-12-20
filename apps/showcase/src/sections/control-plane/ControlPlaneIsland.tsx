/**
 * Live BYO-Site Control Plane (`/dashboard`).
 * Mode 1: Live Demo Workspace (default) — reads live read-only telemetry from `/api/showcase-state`.
 * Mode 2: Connect Your Sektor Site (BYO Worker) — stores Worker URL & `mcp:tools:sektor` Bearer token
 *         strictly in browser `sessionStorage` (NEVER written to showcase D1!) and runs live MCP &
 *         Review Inbox operations directly against that Worker.
 */
import type { ReviewItem, ThemePreset } from "@sektor/core";
import { domAnimation, LazyMotion, m } from "motion/react";
import { useCallback, useEffect, useState, type SyntheticEvent } from "react";

interface ShowcaseStatePayload {
	ok: true;
	siteName: string;
	origin: string;
	l0: { estimatedTokens: number; budgetCeiling: number; toolCount: number; tools: string[] };
	routes: Array<{ slug: string; path: string; title: string; status: string; policyState: string }>;
	facts: Record<string, string | number | boolean>;
	branches: Array<{ slug: string; status: string; description: string; updatedAt: string }>;
	repairs: Array<{ id: string; severity: string; kind: string; route: string; status: string; occurrences: number }>;
	bandits: Array<{ id: string; pageSlug: string; sectionId: string; status: string; variants: number }>;
	theme: {
		activePresetId: string;
		tokens: Record<string, string>;
		validation: { ok: boolean; minBodyLc: number; minDisplayLc: number };
		presets: ThemePreset[];
	};
	benchmark: { coldStartReductionPct: number; totalSessionReductionPct: number; defectsCaughtBeforePublish: number };
	generatedAt: string;
}

interface ByoRouteRow {
	slug: string;
	path: string;
	title?: string | undefined;
	status?: string | undefined;
}

interface ByoAuditResult {
	slug: string;
	pass: boolean;
	score?: number | undefined;
	errors?: number | undefined;
	summary: string;
}

interface ByoWorkspaceState {
	origin: string;
	brief: Record<string, unknown>;
	routes: ByoRouteRow[];
	branches: Array<Record<string, unknown>>;
	repairs: Array<Record<string, unknown>>;
	bandits: Array<Record<string, unknown>>;
	inbox: ReviewItem[];
	inboxNote: string | null;
	audits: Record<string, ByoAuditResult>;
	lastRaw: Record<string, unknown>;
}

export interface ControlPlaneIslandProps {
	initialL0Tokens: number;
}

const STORAGE_URL = "sektor_byo_worker_url";
const STORAGE_TOKEN = "sektor_byo_worker_token";

function parseMcpBody(rawText: string): Record<string, unknown> {
	const trimmed = rawText.trim();
	const tryParse = (input: string): Record<string, unknown> | null => {
		try {
			const val = JSON.parse(input) as unknown;
			return val && typeof val === "object" && !Array.isArray(val) ? (val as Record<string, unknown>) : null;
		} catch {
			return null;
		}
	};

	const direct = tryParse(trimmed);
	if (direct) return direct;

	// Streamable HTTP SSE frame fallback (`data: {...}`)
	const dataLines = trimmed
		.split(/\r?\n/)
		.filter((line) => line.startsWith("data:"))
		.map((line) => line.slice(5).trim())
		.filter(Boolean);
	for (let i = dataLines.length - 1; i >= 0; i--) {
		const parsed = tryParse(dataLines[i]!);
		if (parsed) return parsed;
	}
	return { raw: trimmed.slice(0, 800) };
}

function unwrapMcpPayload(envelope: Record<string, unknown>): Record<string, unknown> {
	const result = envelope.result as Record<string, unknown> | undefined;
	if (result && typeof result === "object") {
		if (result.structuredContent && typeof result.structuredContent === "object") {
			return result.structuredContent as Record<string, unknown>;
		}
		const content = result.content;
		if (Array.isArray(content)) {
			for (const part of content) {
				if (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string") {
					try {
						const parsed = JSON.parse((part as { text: string }).text) as unknown;
						if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
							return parsed as Record<string, unknown>;
						}
					} catch {
						return { text: (part as { text: string }).text };
					}
				}
			}
		}
		return result;
	}
	return envelope;
}

function extractByoRoutes(briefPayload: Record<string, unknown>): ByoRouteRow[] {
	const inner =
		briefPayload.brief && typeof briefPayload.brief === "object" && !Array.isArray(briefPayload.brief)
			? (briefPayload.brief as Record<string, unknown>)
			: briefPayload;
	const raw = inner.routes ?? inner.pages;
	if (!Array.isArray(raw)) return [];
	return raw
		.map((entry): ByoRouteRow | null => {
			if (Array.isArray(entry) && typeof entry[0] === "string") {
				const rawPath = entry[0];
				const path = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
				const slug = path === "/" ? "home" : path.replace(/^\/+/, "");
				const statusCode = typeof entry[2] === "string" ? entry[2] : undefined;
				const status = statusCode === "P" ? "published" : statusCode === "D" ? "draft" : statusCode;
				return {
					slug,
					path,
					title: typeof entry[1] === "string" ? entry[1] : undefined,
					status,
				};
			}
			if (typeof entry === "string") {
				const slug = entry === "/" ? "home" : entry.replace(/^\/+/, "");
				return { slug, path: entry.startsWith("/") ? entry : `/${entry}` };
			}
			if (entry && typeof entry === "object") {
				const obj = entry as Record<string, unknown>;
				const slug =
					typeof obj.slug === "string"
						? obj.slug
						: typeof obj.path === "string"
							? obj.path.replace(/^\/+/, "") || "home"
							: "";
				const path = typeof obj.path === "string" ? obj.path : slug === "home" ? "/" : `/${slug}`;
				if (!slug) return null;
				return {
					slug,
					path,
					title: typeof obj.title === "string" ? obj.title : undefined,
					status: typeof obj.status === "string" ? obj.status : undefined,
				};
			}
			return null;
		})
		.filter((row): row is ByoRouteRow => row !== null);
}

async function invokeByoMcp(
	origin: string,
	token: string,
	toolName: string,
	args: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; envelope: Record<string, unknown>; payload: Record<string, unknown> }> {
	const res = await fetch(`${origin}/_emdash/api/mcp`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			authorization: `Bearer ${token}`,
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: Date.now(),
			method: "tools/call",
			params: { name: toolName, arguments: args },
		}),
	});
	const envelope = parseMcpBody(await res.text());
	return { ok: res.ok && !envelope.error, status: res.status, envelope, payload: unwrapMcpPayload(envelope) };
}

export default function ControlPlaneIsland({ initialL0Tokens }: ControlPlaneIslandProps) {
	const [mode, setMode] = useState<"demo" | "byo">("demo");
	const [tab, setTab] = useState<"overview" | "routes" | "queues" | "themes">("overview");
	const [hasSwitchedTab, setHasSwitchedTab] = useState(false);
	const [demo, setDemo] = useState<ShowcaseStatePayload | null>(null);
	const [demoErr, setDemoErr] = useState<string | null>(null);

	const [workerUrl, setWorkerUrl] = useState("");
	const [bearerToken, setBearerToken] = useState("");
	const [byoBusy, setByoBusy] = useState(false);
	const [byoActionBusy, setByoActionBusy] = useState<string | null>(null);
	const [byoStatus, setByoStatus] = useState<string | null>(null);
	const [byoTab, setByoTab] = useState<"brief" | "branches" | "repairs" | "bandits" | "inbox">("brief");
	const [byoState, setByoState] = useState<ByoWorkspaceState | null>(null);

	const loadDemo = useCallback(() => {
		setDemoErr(null);
		fetch("/api/showcase-state")
			.then(async (res) => {
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				return (await res.json()) as ShowcaseStatePayload;
			})
			.then(setDemo)
			.catch((err: unknown) => setDemoErr(err instanceof Error ? err.message : String(err)));
	}, []);

	useEffect(() => {
		loadDemo();
		if (typeof window !== "undefined") {
			setWorkerUrl(window.sessionStorage.getItem(STORAGE_URL) ?? "");
			setBearerToken(window.sessionStorage.getItem(STORAGE_TOKEN) ?? "");
		}
	}, [loadDemo]);

	const fetchByoInbox = async (origin: string, token: string): Promise<{ items: ReviewItem[]; note: string | null }> => {
		try {
			const res = await fetch(`${origin}/_emdash/api/plugins/sektor/inbox`, {
				headers: { accept: "application/json", authorization: `Bearer ${token}` },
			});
			if (!res.ok) {
				return {
					items: [],
					note: `Admin Inbox route returned HTTP ${res.status}. Open ${origin}/_emdash/admin to sign in as Editor/Admin for 1-click Review Inbox approvals.`,
				};
			}
			const raw = (await res.json()) as { data?: { items?: ReviewItem[] }; items?: ReviewItem[] };
			const payload = raw.data ?? raw;
			return { items: Array.isArray(payload.items) ? payload.items : [], note: null };
		} catch {
			return {
				items: [],
				note: `Admin Inbox endpoint unreachable cross-origin. Open ${origin}/_emdash/admin directly for Review Inbox actions.`,
			};
		}
	};

	const connectByo = async (event: SyntheticEvent<HTMLFormElement>) => {
		event.preventDefault();
		const rawUrl = workerUrl.trim();
		const token = bearerToken.trim();
		if (!rawUrl || !token) {
			setByoStatus("Enter both your deployed Sektor Worker URL and mcp:tools:sektor Bearer token.");
			return;
		}
		let parsed: URL;
		try {
			parsed = new URL(rawUrl);
		} catch {
			setByoStatus("Enter a valid Worker origin (e.g. https://my-site.workers.dev).");
			return;
		}
		const isLocalHttp = parsed.protocol === "http:" && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
		if (parsed.protocol !== "https:" && !isLocalHttp) {
			setByoStatus("Refused: Bearer tokens may only be sent over HTTPS (or http://localhost / http://127.0.0.1 for local dev).");
			return;
		}
		if (parsed.username || parsed.password) {
			setByoStatus("Refused: Worker URL must not embed credentials.");
			return;
		}

		const origin = parsed.origin;
		window.sessionStorage.setItem(STORAGE_URL, origin);
		window.sessionStorage.setItem(STORAGE_TOKEN, token);
		setByoBusy(true);
		setByoStatus(null);

		try {
			const [briefRes, branchRes, repairRes, banditRes, inboxRes] = await Promise.all([
				invokeByoMcp(origin, token, "sektor__site_brief", {}),
				invokeByoMcp(origin, token, "sektor__cms_memory", { action: "branch_list" }).catch(() => null),
				invokeByoMcp(origin, token, "sektor__cms_memory", { action: "sentinel_list_packets" }).catch(() => null),
				invokeByoMcp(origin, token, "sektor__cms_memory", { action: "bandit_status" }).catch(() => null),
				fetchByoInbox(origin, token),
			]);

			const branches = Array.isArray(branchRes?.payload.branches)
				? (branchRes.payload.branches as Array<Record<string, unknown>>)
				: [];
			const repairs = Array.isArray(repairRes?.payload.packets)
				? (repairRes.payload.packets as Array<Record<string, unknown>>)
				: [];
			const bandits = Array.isArray(banditRes?.payload.experiments)
				? (banditRes.payload.experiments as Array<Record<string, unknown>>)
				: [];

			setByoState({
				origin,
				brief: briefRes.payload,
				routes: extractByoRoutes(briefRes.payload),
				branches,
				repairs,
				bandits,
				inbox: inboxRes.items,
				inboxNote: inboxRes.note,
				audits: {},
				lastRaw: briefRes.envelope,
			});

			setByoStatus(
				briefRes.ok
					? `Connected to ${origin} (HTTP ${briefRes.status}). Token stored in sessionStorage only.`
					: `Worker responded HTTP ${briefRes.status}. Verify CORS and mcp:tools:sektor scope.`,
			);
		} catch (err) {
			setByoStatus(
				`Browser fetch failed (${err instanceof Error ? err.message : String(err)}). Ensure your Worker allows cross-origin requests from this origin.`,
			);
		} finally {
			setByoBusy(false);
		}
	};

	const runByoAudit = async (slug: string) => {
		if (!byoState || !bearerToken.trim()) return;
		setByoActionBusy(`audit:${slug}`);
		try {
			const res = await invokeByoMcp(byoState.origin, bearerToken.trim(), "sektor__cms_verify", {
				slug,
				action: "audit",
			});
			const policy = (res.payload.policy ?? res.payload) as Record<string, unknown>;
			const pass = Boolean(policy.pass ?? res.ok);
			const score = typeof policy.score === "number" ? policy.score : typeof policy.launchScore === "number" ? policy.launchScore : undefined;
			const errors = Array.isArray(policy.errors) ? policy.errors.length : typeof policy.errors === "number" ? policy.errors : undefined;
			setByoState((prev) =>
				prev
					? {
							...prev,
							audits: {
								...prev.audits,
								[slug]: {
									slug,
									pass,
									score,
									errors,
									summary: score !== undefined ? `Score ${score}/100 · ${pass ? "PASS" : "BLOCKED"}` : pass ? "PASS" : "CHECK RAW",
								},
							},
							lastRaw: res.envelope,
						}
					: prev,
			);
		} catch (err) {
			setByoStatus(`Audit failed for /${slug}: ${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setByoActionBusy(null);
		}
	};

	const runByoInboxDecision = async (item: ReviewItem, decision: "approve" | "reject") => {
		if (!byoState || !bearerToken.trim()) return;
		setByoActionBusy(`inbox:${item.id}`);
		try {
			const res = await fetch(`${byoState.origin}/_emdash/api/plugins/sektor/inbox_action`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					accept: "application/json",
					authorization: `Bearer ${bearerToken.trim()}`,
				},
				body: JSON.stringify({
					action: decision,
					kind: item.kind,
					id: item.id,
					...(item.pageSlug ? { slug: item.pageSlug } : {}),
					...(item.collection ? { collection: item.collection } : {}),
				}),
			});
			const rawBody = parseMcpBody(await res.text());
			const body = (rawBody.data && typeof rawBody.data === "object" && !Array.isArray(rawBody.data)
				? rawBody.data
				: rawBody) as Record<string, unknown>;
			const refreshed = await fetchByoInbox(byoState.origin, bearerToken.trim());
			setByoState((prev) =>
				prev ? { ...prev, inbox: refreshed.items, inboxNote: refreshed.note, lastRaw: rawBody } : prev,
			);
			const succeeded = res.ok && body.ok !== false;
			setByoStatus(
				succeeded
					? `Inbox ${decision.toUpperCase()} succeeded for "${item.title}".`
					: `Inbox ${decision.toUpperCase()} failed (${typeof body.message === "string" ? body.message : `HTTP ${res.status}`}).`,
			);
		} catch (err) {
			setByoStatus(`Inbox action failed: ${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setByoActionBusy(null);
		}
	};

	const disconnectByo = () => {
		window.sessionStorage.removeItem(STORAGE_URL);
		window.sessionStorage.removeItem(STORAGE_TOKEN);
		setWorkerUrl("");
		setBearerToken("");
		setByoState(null);
		setByoStatus("Cleared sessionStorage credentials.");
	};

	return (
		<LazyMotion features={domAnimation}>
			<div className="space-y-6">
				{/* Mode switcher */}
				<div className="draft-frame flex min-w-0 flex-col justify-between gap-3 p-4 lg:flex-row lg:items-center">
					<div className="flex flex-wrap gap-2.5" role="tablist" aria-label="Control plane mode">
						<button
							type="button"
							role="tab"
							aria-selected={mode === "demo"}
							onClick={() => setMode("demo")}
							className={`inline-flex min-h-11 items-center whitespace-nowrap rounded-xs border px-3.5 font-mono text-xs font-semibold ${
								mode === "demo" ? "border-accent bg-accent text-accent-fg" : "border-border bg-bg text-fg hover:border-fg"
							}`}
						>
							01 · Live Demo Workspace
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={mode === "byo"}
							onClick={() => setMode("byo")}
							className={`inline-flex min-h-11 items-center whitespace-nowrap rounded-xs border px-3.5 font-mono text-xs font-semibold ${
								mode === "byo" ? "border-accent bg-accent text-accent-fg" : "border-border bg-bg text-fg hover:border-fg"
							}`}
						>
							02 · Connect Your Sektor Site (BYO)
						</button>
					</div>
					<span className="shrink-0 font-mono text-[11px] text-muted">
						BROWSER SESSIONSTORAGE ONLY · ZERO D1 SECRETS
					</span>
				</div>

				{mode === "demo" ? (
					<div className="space-y-6">
						{demoErr ? (
							<div className="draft-frame p-5 font-mono text-xs text-fg">
								Live state request failed: {demoErr}.{" "}
								<button type="button" onClick={loadDemo} className="text-accent underline">
									Retry
								</button>
							</div>
						) : null}

						{/* KPI Row */}
						<div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
							<div className="draft-frame p-4">
								<span className="font-mono text-[11px] text-muted">L0 SITE BRIEF</span>
								<p className="mt-1 font-mono text-2xl font-bold tabular-nums text-accent">
									{demo ? `${demo.l0.estimatedTokens} tok` : `${initialL0Tokens} tok`}
								</p>
								<span className="font-mono text-[11px] text-muted">Ceiling: 420 tokens</span>
							</div>
							<div className="draft-frame p-4">
								<span className="font-mono text-[11px] text-muted">MCP TOOLS</span>
								<p className="mt-1 font-mono text-2xl font-bold tabular-nums text-fg">
									{demo ? `${demo.l0.toolCount}/5` : "5/5"}
								</p>
								<span className="font-mono text-[11px] text-muted">Exact ceiling enforced</span>
							</div>
							<div className="draft-frame p-4">
								<span className="font-mono text-[11px] text-muted">PUBLISHED ROUTES</span>
								<p className="mt-1 font-mono text-2xl font-bold tabular-nums text-fg">
									{demo ? demo.routes.length : 5}
								</p>
								<span className="font-mono text-[11px] text-muted">O(1) slug index</span>
							</div>
							<div className="draft-frame p-4">
								<span className="font-mono text-[11px] text-muted">APCA BODY Lc</span>
								<p className="mt-1 font-mono text-2xl font-bold tabular-nums text-telemetry">
									{demo ? `Lc ${demo.theme.validation.minBodyLc}` : "Lc 70+"}
								</p>
								<span className="font-mono text-[11px] text-muted">{demo?.theme.activePresetId ?? "architectural-vellum"}</span>
							</div>
						</div>

						{/* Workspace sub-tabs */}
						<div className="draft-frame min-w-0 p-5">
							<div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
								<div className="flex flex-wrap gap-2.5" role="tablist" aria-label="Workspace telemetry views">
									{(
										[
											["overview", "L0 Brief & Facts"],
											["routes", "Routes & Policy"],
											["queues", "Branches, Repairs & Bandits"],
											["themes", "APCA Theme Presets"],
										] as const
									).map(([id, label]) => (
										<button
											key={id}
											type="button"
											role="tab"
											aria-selected={tab === id}
											onClick={() => {
												setHasSwitchedTab(true);
												setTab(id);
											}}
											className={`inline-flex min-h-11 items-center rounded-xs border px-3 font-mono text-xs font-semibold ${
												tab === id ? "border-accent bg-[#EFF6FF] text-accent" : "border-border bg-bg text-fg hover:border-fg"
											}`}
										>
											{label}
										</button>
									))}
								</div>
								<button type="button" onClick={loadDemo} className="draft-btn-secondary font-mono text-xs">
									Refresh Live D1 ↻
								</button>
							</div>

							<m.div
								key={tab}
								initial={hasSwitchedTab ? { opacity: 0 } : false}
								animate={{ opacity: 1 }}
								transition={{ duration: 0.16 }}
								className="mt-5"
							>
								{tab === "overview" ? (
									<div className="grid gap-5 lg:grid-cols-2">
										<div className="min-w-0">
											<h2 className="font-mono text-xs font-bold uppercase text-muted">Registered 5-Tool MCP Surface</h2>
											<ul className="mt-3 space-y-2 font-mono text-xs">
												{(
													demo?.l0.tools ?? [
														"sektor__site_brief",
														"sektor__cms_read",
														"sektor__cms_patch",
														"sektor__cms_verify",
														"sektor__cms_memory",
													]
												).map((tool) => (
													<li
														key={tool}
														className="flex flex-wrap items-center justify-between gap-2 rounded-xs border border-border bg-bg px-3 py-2"
													>
														<code className="break-all text-fg">{tool}</code>
														<span className="text-accent">mcp:tools:sektor</span>
													</li>
												))}
											</ul>
										</div>
										<div className="min-w-0">
											<h2 className="font-mono text-xs font-bold uppercase text-muted">Canonical Facts (Resolved at SSR)</h2>
											<div className="mt-3 overflow-x-auto rounded-xs border border-border">
												<table className="w-full text-left font-mono text-xs">
													<tbody>
														{Object.entries(
															demo?.facts ?? { brand_name: "Sektor", sektor_version: "0.4.0", license_spdx: "MIT OR Apache-2.0" },
														).map(([k, v]) => (
															<tr key={k} className="border-b border-border/70 last:border-b-0">
																<td className="px-3 py-2 text-muted">facts.{k}</td>
																<td className="break-all px-3 py-2 font-semibold text-fg">{String(v)}</td>
															</tr>
														))}
													</tbody>
												</table>
											</div>
										</div>
									</div>
								) : null}

								{tab === "routes" ? (
									<div className="overflow-x-auto">
										<table className="w-full text-left text-sm">
											<thead>
												<tr className="border-b border-border font-mono text-[11px] uppercase text-muted">
													<th className="py-2 pr-4">Route</th>
													<th className="py-2 pr-4">Title</th>
													<th className="py-2 pr-4">Status</th>
													<th className="py-2">Policy Gate</th>
												</tr>
											</thead>
											<tbody>
												{(demo?.routes ?? []).map((row) => (
													<tr key={row.slug} className="border-b border-border/70 last:border-b-0">
														<td className="py-2.5 pr-4 font-mono text-xs text-accent">
															<a href={row.path} className="hover:underline">
																{row.path}
															</a>
														</td>
														<td className="py-2.5 pr-4 text-fg">{row.title}</td>
														<td className="py-2.5 pr-4 font-mono text-xs text-muted">{row.status}</td>
														<td className="py-2.5 font-mono text-xs font-bold uppercase text-telemetry">{row.policyState}</td>
													</tr>
												))}
											</tbody>
										</table>
									</div>
								) : null}

								{tab === "queues" ? (
									<div className="grid gap-4 md:grid-cols-3">
										<div className="rounded-xs border border-border bg-bg p-4">
											<p className="font-mono text-xs font-bold text-fg">D1 BRANCHES ({demo?.branches.length ?? 0})</p>
											{demo && demo.branches.length > 0 ? (
												<ul className="mt-2 space-y-1.5 font-mono text-xs text-muted">
													{demo.branches.map((b) => (
														<li key={b.slug}>
															{b.slug} · {b.status}
														</li>
													))}
												</ul>
											) : (
												<p className="mt-2 text-xs text-muted">No open D1 copy-on-write branches on this production Worker.</p>
											)}
										</div>
										<div className="rounded-xs border border-border bg-bg p-4">
											<p className="font-mono text-xs font-bold text-fg">REPAIR PACKETS ({demo?.repairs.length ?? 0})</p>
											{demo && demo.repairs.length > 0 ? (
												<ul className="mt-2 space-y-1.5 font-mono text-xs text-muted">
													{demo.repairs.map((r) => (
														<li key={r.id}>
															[{r.severity}] {r.kind} {r.route} ({r.occurrences}×)
														</li>
													))}
												</ul>
											) : (
												<p className="mt-2 text-xs text-muted">Zero open Sentinel anomalies. Beacon is listening at /_sektor/telemetry.</p>
											)}
										</div>
										<div className="rounded-xs border border-border bg-bg p-4">
											<p className="font-mono text-xs font-bold text-fg">BANDIT EXPERIMENTS ({demo?.bandits.length ?? 0})</p>
											{demo && demo.bandits.length > 0 ? (
												<ul className="mt-2 space-y-1.5 font-mono text-xs text-muted">
													{demo.bandits.map((b) => (
														<li key={b.id}>
															/{b.pageSlug}#{b.sectionId} · {b.status}
														</li>
													))}
												</ul>
											) : (
												<p className="mt-2 text-xs text-muted">No running Thompson Sampling experiments right now.</p>
											)}
										</div>
									</div>
								) : null}

								{tab === "themes" ? (
									<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
										{(demo?.theme.presets ?? []).map((preset) => (
											<div key={preset.id} className="rounded-xs border border-border bg-bg p-4">
												<div className="flex items-center justify-between font-mono text-xs">
													<strong className="text-fg">{preset.name}</strong>
													<span className="text-muted">{preset.mode.toUpperCase()}</span>
												</div>
												<p className="mt-1 text-xs text-muted">{preset.tagline}</p>
												<div className="mt-3 flex gap-1.5">
													{(["--token-bg", "--token-surface", "--token-fg", "--token-muted", "--token-accent"] as const).map((k) => (
														<span
															key={k}
															className="h-5 w-5 rounded-xs border border-border"
															style={{ background: preset.tokens[k] }}
															title={`${k}: ${preset.tokens[k]}`}
														/>
													))}
												</div>
											</div>
										))}
									</div>
								) : null}
							</m.div>
						</div>
					</div>
				) : (
					/* BYO Worker Control Plane */
					<div className="space-y-6">
						<div className="draft-frame min-w-0 p-6">
							<div className="max-w-2xl space-y-2">
								<p className="font-mono text-xs font-bold text-accent">BYO WORKER // DIRECT BROWSER-TO-WORKER MCP</p>
								<h2 className="font-display text-xl font-bold text-fg">
									Connect any deployed Sektor Cloudflare Worker
								</h2>
								<p className="text-sm text-muted">
									Your Worker URL and EmDash Bearer token (<code className="font-mono text-fg">mcp:tools:sektor</code>) stay strictly inside your browser&apos;s{" "}
									<code className="font-mono text-fg">sessionStorage</code> and are never transmitted to or stored in this site&apos;s D1 database.
								</p>
							</div>

							<form onSubmit={connectByo} className="mt-5 grid max-w-2xl gap-4">
								<div>
									<label htmlFor="byo-url" className="block font-mono text-xs text-muted">
										SEKTOR WORKER ORIGIN
									</label>
									<input
										id="byo-url"
										type="url"
										required
										placeholder="https://my-site.workers.dev"
										value={workerUrl}
										onChange={(e) => setWorkerUrl(e.target.value)}
										className="mt-1 min-h-11 w-full rounded-xs border border-border bg-bg px-3 font-mono text-xs text-fg"
									/>
								</div>
								<div>
									<label htmlFor="byo-token" className="block font-mono text-xs text-muted">
										EMDASH BEARER TOKEN (SCOPE: mcp:tools:sektor)
									</label>
									<input
										id="byo-token"
										type="password"
										required
										placeholder="emd_live_..."
										value={bearerToken}
										onChange={(e) => setBearerToken(e.target.value)}
										className="mt-1 min-h-11 w-full rounded-xs border border-border bg-bg px-3 font-mono text-xs text-fg"
									/>
								</div>
								<div className="flex flex-wrap gap-3">
									<button type="submit" disabled={byoBusy} className="draft-btn-primary font-mono text-xs">
										{byoBusy ? "Querying Worker MCP…" : "Connect & Sync Control Plane →"}
									</button>
									<button type="button" onClick={disconnectByo} className="draft-btn-secondary font-mono text-xs">
										Clear sessionStorage
									</button>
								</div>
							</form>

							{byoStatus ? (
								<p role="status" className="mt-4 rounded-xs border border-border bg-bg px-3 py-2 font-mono text-xs text-fg">
									{byoStatus}
								</p>
							) : null}
						</div>

						{byoState ? (
							<div className="draft-frame min-w-0 space-y-5 p-6">
								<div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
									<div className="rounded-xs border border-border bg-bg p-3.5">
										<span className="font-mono text-[11px] text-muted">DISCOVERED ROUTES</span>
										<p className="mt-1 font-mono text-xl font-bold tabular-nums text-fg">{byoState.routes.length}</p>
									</div>
									<div className="rounded-xs border border-border bg-bg p-3.5">
										<span className="font-mono text-[11px] text-muted">D1 BRANCHES</span>
										<p className="mt-1 font-mono text-xl font-bold tabular-nums text-accent">{byoState.branches.length}</p>
									</div>
									<div className="rounded-xs border border-border bg-bg p-3.5">
										<span className="font-mono text-[11px] text-muted">REPAIR PACKETS</span>
										<p className="mt-1 font-mono text-xl font-bold tabular-nums text-fg">{byoState.repairs.length}</p>
									</div>
									<div className="rounded-xs border border-border bg-bg p-3.5">
										<span className="font-mono text-[11px] text-muted">REVIEW INBOX</span>
										<p className="mt-1 font-mono text-xl font-bold tabular-nums text-telemetry">{byoState.inbox.length}</p>
									</div>
								</div>

								<div className="flex flex-wrap gap-2.5 border-b border-border pb-3" role="tablist" aria-label="Connected Worker views">
									{(
										[
											["brief", `Routes & Audit (${byoState.routes.length})`],
											["branches", `Branches (${byoState.branches.length})`],
											["repairs", `Repairs (${byoState.repairs.length})`],
											["bandits", `Bandits (${byoState.bandits.length})`],
											["inbox", `Review Inbox (${byoState.inbox.length})`],
										] as const
									).map(([id, label]) => (
										<button
											key={id}
											type="button"
											role="tab"
											aria-selected={byoTab === id}
											onClick={() => setByoTab(id)}
											className={`inline-flex min-h-11 items-center rounded-xs border px-3 font-mono text-xs font-semibold ${
												byoTab === id ? "border-accent bg-[#EFF6FF] text-accent" : "border-border bg-bg text-fg hover:border-fg"
											}`}
										>
											{label}
										</button>
									))}
								</div>

								{byoTab === "brief" ? (
									<div className="space-y-3">
										{byoState.routes.length > 0 ? (
											<div className="overflow-x-auto">
												<table className="w-full text-left text-sm">
													<thead>
														<tr className="border-b border-border font-mono text-[11px] uppercase text-muted">
															<th className="py-2 pr-4">Route</th>
															<th className="py-2 pr-4">Status</th>
															<th className="py-2 pr-4">Last Audit</th>
															<th className="py-2">Action</th>
														</tr>
													</thead>
													<tbody>
														{byoState.routes.map((row) => {
															const audit = byoState.audits[row.slug];
															return (
																<tr key={row.slug} className="border-b border-border/70 last:border-b-0">
																	<td className="py-2.5 pr-4 font-mono text-xs text-accent">{row.path}</td>
																	<td className="py-2.5 pr-4 font-mono text-xs text-muted">{row.status ?? "published"}</td>
																	<td className="py-2.5 pr-4 font-mono text-xs text-fg">{audit ? audit.summary : "—"}</td>
																	<td className="py-2.5">
																		<button
																			type="button"
																			disabled={byoActionBusy === `audit:${row.slug}`}
																			onClick={() => void runByoAudit(row.slug)}
																			className="draft-btn-secondary font-mono text-xs"
																		>
																			{byoActionBusy === `audit:${row.slug}` ? "Auditing…" : "Audit Policy"}
																		</button>
																	</td>
																</tr>
															);
														})}
													</tbody>
												</table>
											</div>
										) : (
											<p className="font-mono text-xs text-muted">
												Connected to {byoState.origin}. Inspect the raw L0 brief below if this Worker returned a custom route schema.
											</p>
										)}
									</div>
								) : null}

								{byoTab === "branches" ? (
									byoState.branches.length > 0 ? (
										<ul className="space-y-2 font-mono text-xs">
											{byoState.branches.map((b, idx) => (
												<li key={String(b.branch ?? b.slug ?? idx)} className="rounded-xs border border-border bg-bg p-3 text-fg">
													<strong>{String(b.branch ?? b.slug ?? "branch")}</strong> · {String(b.status ?? "open")}
													{Array.isArray(b.pages) && b.pages.length > 0 ? (
														<p className="mt-1 text-muted">Pages: {b.pages.map(String).join(", ")}</p>
													) : typeof b.description === "string" ? (
														<p className="mt-1 text-muted">{b.description}</p>
													) : null}
												</li>
											))}
										</ul>
									) : (
										<p className="font-mono text-xs text-muted">No open D1 copy-on-write branches reported by {byoState.origin}.</p>
									)
								) : null}

								{byoTab === "repairs" ? (
									byoState.repairs.length > 0 ? (
										<ul className="space-y-2 font-mono text-xs">
											{byoState.repairs.map((p, idx) => (
												<li key={String(p.id ?? idx)} className="rounded-xs border border-border bg-bg p-3 text-fg">
													<strong>[{String(p.severity ?? "warn")}]</strong> {String(p.kind ?? "anomaly")} · {String(p.route ?? "/")} ({String(p.occurrences ?? 1)}×)
												</li>
											))}
										</ul>
									) : (
										<p className="font-mono text-xs text-muted">Zero open Edge Sentinel repair packets reported by {byoState.origin}.</p>
									)
								) : null}

								{byoTab === "bandits" ? (
									byoState.bandits.length > 0 ? (
										<ul className="space-y-2 font-mono text-xs">
											{byoState.bandits.map((e, idx) => (
												<li key={String(e.experimentId ?? e.id ?? idx)} className="rounded-xs border border-border bg-bg p-3 text-fg">
													<strong>{String(e.experimentId ?? e.id ?? "experiment")}</strong> · /{String(e.page ?? e.pageSlug ?? "home")} · {String(e.status ?? "running")}
												</li>
											))}
										</ul>
									) : (
										<p className="font-mono text-xs text-muted">No active Thompson Sampling bandit experiments reported by {byoState.origin}.</p>
									)
								) : null}

								{byoTab === "inbox" ? (
									<div className="space-y-3">
										{byoState.inboxNote ? (
											<p className="rounded-xs border border-border bg-bg p-3 font-mono text-xs text-muted">{byoState.inboxNote}</p>
										) : null}
										{byoState.inbox.length > 0 ? (
											<ul className="space-y-2.5">
												{byoState.inbox.map((item) => (
													<li key={item.id} className="rounded-xs border border-border bg-bg p-4">
														<div className="flex flex-wrap items-center justify-between gap-2">
															<div>
																<span className="font-mono text-[11px] font-semibold uppercase text-accent">{item.kind}</span>
																<p className="font-display text-sm font-bold text-fg">{item.title}</p>
																<p className="text-xs text-muted">{item.summary}</p>
															</div>
															<div className="flex flex-wrap gap-2">
																<button
																	type="button"
																	disabled={byoActionBusy === `inbox:${item.id}`}
																	onClick={() => void runByoInboxDecision(item, "approve")}
																	className="draft-btn-primary font-mono text-xs"
																>
																	Approve &amp; Ship
																</button>
																<button
																	type="button"
																	disabled={byoActionBusy === `inbox:${item.id}`}
																	onClick={() => void runByoInboxDecision(item, "reject")}
																	className="draft-btn-secondary font-mono text-xs"
																>
																	Reject
																</button>
															</div>
														</div>
													</li>
												))}
											</ul>
										) : !byoState.inboxNote ? (
											<p className="font-mono text-xs text-muted">Review Inbox is clear on {byoState.origin}.</p>
										) : null}
									</div>
								) : null}

								<details className="rounded-xs border border-border bg-bg p-3">
									<summary className="cursor-pointer font-mono text-xs font-semibold text-muted">
										Inspect Last Raw JSON-RPC Response
									</summary>
									<pre className="mt-3 max-h-72 overflow-auto rounded-xs border border-[#24324D] bg-[#0B1220] p-4 font-mono text-xs text-[#F8FAFC]">
										{JSON.stringify(byoState.lastRaw, null, 2)}
									</pre>
								</details>
							</div>
						) : null}
					</div>
				)}
			</div>
		</LazyMotion>
	);
}
