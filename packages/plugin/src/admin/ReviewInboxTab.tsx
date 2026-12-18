/**
 * Pass 3 Primary Tab 0 — Unified "Approve & Ship" Review Inbox (admin bundle only).
 */
import type { ReviewInboxResponse, ReviewItem, ReviewItemKind } from "@sektor/core";
import { useCallback, useEffect, useState, type ReactNode } from "react";

import type { SektorAdminSiteConfig } from "../site-config.js";
import { callSektor, getSektor } from "./api.js";
import { VisualDiffViewer } from "./VisualDiffViewer.js";

const FILTERS: ReadonlyArray<readonly [ReviewItemKind | "all", string]> = [
	["all", "All"],
	["draft", "Drafts"],
	["branch", "Branches"],
	["repair", "Repairs"],
	["bandit", "Bandits"],
	["proposal", "Proposals"],
];

export interface ReviewInboxTabProps {
	config?: SektorAdminSiteConfig | undefined;
	onMutated?: () => void;
}

export function ReviewInboxTab({ config, onMutated }: ReviewInboxTabProps): ReactNode {
	const [inbox, setInbox] = useState<ReviewInboxResponse | null>(null);
	const [filter, setFilter] = useState<ReviewItemKind | "all">("all");
	const [busyId, setBusyId] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [diffItem, setDiffItem] = useState<ReviewItem | null>(null);

	const load = useCallback(() => {
		setError(null);
		getSektor<ReviewInboxResponse>("inbox")
			.then(setInbox)
			.catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
	}, []);

	useEffect(load, [load]);

	const runAction = (item: ReviewItem, action: "approve" | "reject") => {
		setBusyId(`${item.id}:${action}`);
		setNotice(null);
		callSektor<Record<string, unknown>>("inbox_action", {
			kind: item.kind,
			id: item.id,
			action,
			...(item.collection ? { collection: item.collection } : {}),
			...(item.pageSlug ? { slug: item.pageSlug } : {}),
		})
			.then((result) => {
				if (result.ok === false) {
					setNotice(`✕ ${String(result.code ?? "FAILED")}: ${String(result.message ?? "Action rejected")}`);
				} else {
					setNotice(`✓ ${action === "approve" ? item.approveLabel : item.rejectLabel} completed for ${item.title}`);
					if (diffItem?.id === item.id) setDiffItem(null);
				}
				load();
				onMutated?.();
			})
			.catch((reason: unknown) => setNotice(`✕ ${reason instanceof Error ? reason.message : String(reason)}`))
			.finally(() => setBusyId(null));
	};

	if (error) return <p role="alert" className="sektor-error">ReviewInbox failed to load: {error}</p>;
	if (!inbox) return <p className="sektor-muted">Loading Review Inbox…</p>;

	const visible = filter === "all" ? inbox.items : inbox.items.filter((item) => item.kind === filter);

	return (
		<div className="sektor-inbox" data-sektor-view="ReviewInbox">
			{inbox.presence.length > 0 ? (
				<section style={{ marginBottom: 12 }}>
					<div className="sektor-head" style={{ marginBottom: 0 }}>
						<strong className="sektor-mono">Live Agent Presence ({inbox.presence.length})</strong>
						<div className="sektor-actions">
							{inbox.presence.map((lease) => (
								<span key={`${lease.slug}:${lease.sectionId}`} className="sektor-presence-pill">
									<span className="sektor-presence-dot" aria-hidden="true" />
									{lease.principal} · /{lease.slug}#{lease.sectionId} ({lease.source.toUpperCase()})
								</span>
							))}
						</div>
					</div>
				</section>
			) : null}

			{diffItem && diffItem.diff ? (
				<div style={{ marginBottom: 14 }}>
					<VisualDiffViewer
						title={diffItem.title}
						beforeSections={diffItem.diff.beforeSections}
						afterSections={diffItem.diff.afterSections}
						cards={diffItem.diff.cards}
						config={config}
						onClose={() => setDiffItem(null)}
					/>
				</div>
			) : null}

			<section>
				<div className="sektor-head">
					<h2>Unified Review Inbox ({inbox.counts.all})</h2>
					<button type="button" onClick={load}>Refresh ↻</button>
				</div>

				<div className="sektor-filter-bar" role="tablist" aria-label="Filter review queue">
					{FILTERS.map(([key, label]) => (
						<button
							key={key}
							type="button"
							role="tab"
							aria-selected={filter === key}
							onClick={() => setFilter(key)}
						>
							{label} ({inbox.counts[key]})
						</button>
					))}
				</div>

				{notice ? <p role="status" className="sektor-mono" style={{ marginBottom: 10 }}>{notice}</p> : null}

				{visible.length === 0 ? (
					<p className="sektor-muted">Queue clear. Pending agent drafts, branches, repair packets, bandits, and operator proposals appear here.</p>
				) : (
					<div style={{ display: "grid", gap: 12 }}>
						{visible.map((item) => (
							<article key={`${item.kind}:${item.id}`} className="sektor-inbox-card">
								<div className="sektor-inbox-head">
									<div>
										<div className="sektor-actions" style={{ marginBottom: 4 }}>
											<span className="sektor-badge">{item.kind.toUpperCase()}</span>
											<span className="sektor-mono sektor-muted">{item.targetRef}</span>
											{item.launchScore !== null ? (
												<span className={`sektor-badge ${item.launchScore >= 85 ? "ok" : "bad"}`}>
													Launch {item.launchScore}/100
												</span>
											) : null}
											{item.apcaPass !== null ? (
												<span className={`sektor-badge ${item.apcaPass ? "ok" : "bad"}`}>
													APCA {item.apcaPass ? "PASS" : "FAIL"}
												</span>
											) : null}
											{item.severity ? (
												<span className={`sektor-badge sev-${item.severity}`}>{item.severity.toUpperCase()}</span>
											) : null}
										</div>
										<strong>{item.title}</strong>
										<p style={{ margin: "4px 0 0" }}>{item.summary}</p>
									</div>

									<div className="sektor-actions">
										{item.diff ? (
											<button type="button" onClick={() => setDiffItem(item)}>Visual Diff</button>
										) : null}
										{item.canApprove ? (
											<button
												type="button"
												className="sektor-btn-primary"
												disabled={busyId !== null}
												onClick={() => runAction(item, "approve")}
											>
												{busyId === `${item.id}:approve` ? "Working…" : item.approveLabel}
											</button>
										) : null}
										{item.canReject ? (
											<button
												type="button"
												disabled={busyId !== null}
												onClick={() => runAction(item, "reject")}
											>
												{busyId === `${item.id}:reject` ? "Working…" : item.rejectLabel}
											</button>
										) : null}
									</div>
								</div>

								{item.diff && item.diff.cards.length > 0 ? (
									<div>
										<table>
											<thead>
												<tr>
													<th>Section</th>
													<th>Change</th>
													<th>Before</th>
													<th>After</th>
												</tr>
											</thead>
											<tbody>
												{item.diff.cards.flatMap((card) =>
													card.fieldChanges.length > 0
														? card.fieldChanges.map((change, idx) => (
																<tr key={`${card.sectionId}:${idx}`}>
																	<td><code>{card.sectionType}</code> <span className="sektor-muted">#{card.sectionId}</span></td>
																	<td>{change.fieldLabel}</td>
																	<td className="sektor-muted">{change.beforePreview}</td>
																	<td>{change.afterPreview}</td>
																</tr>
															))
														: [
																<tr key={`${card.sectionId}:summary`}>
																	<td><code>{card.sectionType}</code></td>
																	<td colSpan={3}>{card.label}</td>
																</tr>,
															],
												)}
											</tbody>
										</table>
										<details style={{ marginTop: 8 }}>
											<summary className="sektor-muted sektor-mono">Inspect RFC 6902 patch ops ({item.diff.cards.reduce((n, c) => n + c.rawOps.length, 0)})</summary>
											<pre className="sektor-pre">
												{JSON.stringify(item.diff.cards.flatMap((c) => c.rawOps), null, 2)}
											</pre>
										</details>
									</div>
								) : null}
							</article>
						))}
					</div>
				)}
			</section>
		</div>
	);
}
