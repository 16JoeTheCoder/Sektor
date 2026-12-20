/**
 * Pass 4 Admin-Only Sync & Drift Repair Card (`/_emdash/admin` ONLY).
 * Lazy-fetched on tab activation so it never blocks initial Mission Control paint.
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";

import type { DriftAuditReport, DriftRepairReport } from "../sync/drift.js";
import { callSektor, getSektor } from "./api.js";

const INGEST_CMD = "sektor media ingest ./public --rewrite-public";

export interface SyncDriftCardProps {
	onRepaired?: () => void;
}

export function SyncDriftCard({ onRepaired }: SyncDriftCardProps): ReactNode {
	const [audit, setAudit] = useState<DriftAuditReport | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");

	const load = useCallback(() => {
		setError(null);
		getSektor<DriftAuditReport>("sync-drift")
			.then(setAudit)
			.catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
	}, []);

	useEffect(load, [load]);

	const handleRepair = () => {
		setBusy(true);
		setNotice(null);
		setError(null);
		callSektor<DriftRepairReport | { ok: false; code?: string; message?: string }>("sync-drift/repair", {})
			.then((res) => {
				if (res.ok === false) {
					setNotice(`✕ ${String(res.code ?? "FORBIDDEN")}: ${String(res.message ?? "Repair rejected")}`);
					return;
				}
				setAudit(res.audit);
				setNotice(
					`✓ Re-indexed ${res.repairedSlugs} slug(s) and ${res.repairedFactRefs} fact ref(s); pruned ${res.prunedOrphanSlugs} orphan slug(s). KV L0 brief invalidated.`,
				);
				onRepaired?.();
			})
			.catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)))
			.finally(() => setBusy(false));
	};

	const copyCommand = () => {
		if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
			setCopied("failed");
			return;
		}
		navigator.clipboard
			.writeText(INGEST_CMD)
			.then(() => setCopied("copied"))
			.catch(() => setCopied("failed"));
	};

	if (error) return <p role="alert" className="sektor-error">Sync &amp; Drift audit failed: {error}</p>;
	if (!audit) return <p className="sektor-muted">Auditing frontend–backend sync drift…</p>;

	const hasRepairable = audit.counts.unindexedSlugs > 0 || audit.counts.staleFactRefs > 0;
	const hasStaticImages = audit.counts.staticPublicImageRefs > 0;

	return (
		<div className="sektor-sync-drift" data-sektor-view="SyncDriftCard">
			<section>
				<div className="sektor-head">
					<div>
						<h2 style={{ marginBottom: 4 }}>Sync &amp; Drift Repair</h2>
						<p className="sektor-muted" style={{ margin: 0 }}>
							Scanned {audit.scannedPages} page(s) · sample cap {audit.sampleLimit} ·{" "}
							<span className={`sektor-badge ${audit.healthy ? "ok" : "bad"}`}>
								{audit.healthy ? "Zero Drift" : "Drift Detected"}
							</span>
						</p>
					</div>
					<div className="sektor-actions">
						<button type="button" onClick={load} disabled={busy}>
							Refresh Audit
						</button>
						<button
							type="button"
							className="sektor-btn-primary"
							disabled={busy}
							onClick={handleRepair}
						>
							{busy ? "Repairing…" : hasRepairable ? "Re-Index & Repair" : "Force Re-Index"}
						</button>
					</div>
				</div>

				{notice ? <p role="status">{notice}</p> : null}

				<div className="sektor-preset-grid">
					<div className="sektor-card" style={{ marginTop: 0 }}>
						<div className="sektor-muted">Unindexed Slugs</div>
						<div className="sektor-mono" style={{ fontSize: 22, fontWeight: 700 }}>
							{audit.counts.unindexedSlugs}
						</div>
					</div>
					<div className="sektor-card" style={{ marginTop: 0 }}>
						<div className="sektor-muted">Static Public Images</div>
						<div className="sektor-mono" style={{ fontSize: 22, fontWeight: 700 }}>
							{audit.counts.staticPublicImageRefs}
						</div>
					</div>
					<div className="sektor-card" style={{ marginTop: 0 }}>
						<div className="sektor-muted">Broken Media IDs</div>
						<div className="sektor-mono" style={{ fontSize: 22, fontWeight: 700 }}>
							{audit.counts.brokenMediaIds}
						</div>
					</div>
					<div className="sektor-card" style={{ marginTop: 0 }}>
						<div className="sektor-muted">Stale Fact Bindings</div>
						<div className="sektor-mono" style={{ fontSize: 22, fontWeight: 700 }}>
							{audit.counts.staleFactRefs}
						</div>
					</div>
				</div>

				{hasStaticImages ? (
					<div className="sektor-card" style={{ borderColor: "#93C5FD", background: "#EFF6FF" }}>
						<div className="sektor-head" style={{ marginBottom: 6 }}>
							<strong>Unregistered public/ images detected ({audit.counts.staticPublicImageRefs})</strong>
							<button type="button" onClick={copyCommand}>
								{copied === "copied" ? "Copied ✓" : copied === "failed" ? "Clipboard blocked" : "Copy CLI Command"}
							</button>
						</div>
						<pre className="sektor-pre" style={{ margin: 0 }}>{INGEST_CMD}</pre>
					</div>
				) : null}
			</section>

			{audit.samples.unindexedSlugs.length > 0 ? (
				<section>
					<h2>Unindexed Slugs ({audit.counts.unindexedSlugs}{audit.truncated.unindexedSlugs ? `, showing ${audit.samples.unindexedSlugs.length}` : ""})</h2>
					<table>
						<thead>
							<tr><th>Collection</th><th>Slug</th><th>Expected</th><th>Indexed</th><th>Reason</th></tr>
						</thead>
						<tbody>
							{audit.samples.unindexedSlugs.map((item, idx) => (
								<tr key={`${item.collection}:${item.slug}:${idx}`}>
									<td><code>{item.collection}</code></td>
									<td><code>/{item.slug}</code></td>
									<td>{item.expectedStatus ?? "—"}</td>
									<td>{item.indexedStatus ?? "—"}</td>
									<td><span className="sektor-badge bad">{item.reason}</span></td>
								</tr>
							))}
						</tbody>
					</table>
				</section>
			) : null}

			{audit.samples.staticPublicImageRefs.length > 0 ? (
				<section>
					<h2>Static Public Images ({audit.counts.staticPublicImageRefs}{audit.truncated.staticPublicImageRefs ? `, showing ${audit.samples.staticPublicImageRefs.length}` : ""})</h2>
					<table>
						<thead>
							<tr><th>Page</th><th>Section</th><th>Prop</th><th>Path</th></tr>
						</thead>
						<tbody>
							{audit.samples.staticPublicImageRefs.map((item, idx) => (
								<tr key={`${item.entryId}:${item.sectionId}:${item.propPath}:${idx}`}>
									<td><code>/{item.slug}</code></td>
									<td><code>{item.sectionId}</code></td>
									<td><code>{item.propPath}</code></td>
									<td><code>{item.path}</code></td>
								</tr>
							))}
						</tbody>
					</table>
				</section>
			) : null}

			{audit.samples.brokenMediaIds.length > 0 ? (
				<section>
					<h2>Broken Media IDs ({audit.counts.brokenMediaIds}{audit.truncated.brokenMediaIds ? `, showing ${audit.samples.brokenMediaIds.length}` : ""})</h2>
					<table>
						<thead>
							<tr><th>Page</th><th>Section</th><th>Prop</th><th>Missing Ref</th></tr>
						</thead>
						<tbody>
							{audit.samples.brokenMediaIds.map((item, idx) => (
								<tr key={`${item.entryId}:${item.sectionId}:${item.propPath}:${idx}`}>
									<td><code>/{item.slug}</code></td>
									<td><code>{item.sectionId}</code></td>
									<td><code>{item.propPath}</code></td>
									<td><code>{item.mediaId ?? item.url ?? "—"}</code></td>
								</tr>
							))}
						</tbody>
					</table>
				</section>
			) : null}

			{audit.samples.staleFactRefs.length > 0 ? (
				<section>
					<h2>Stale Fact Bindings ({audit.counts.staleFactRefs}{audit.truncated.staleFactRefs ? `, showing ${audit.samples.staleFactRefs.length}` : ""})</h2>
					<table>
						<thead>
							<tr><th>Fact</th><th>Page</th><th>Section</th><th>Prop</th><th>Reason</th></tr>
						</thead>
						<tbody>
							{audit.samples.staleFactRefs.map((item, idx) => (
								<tr key={`${item.factKey}:${item.entryId}:${item.sectionId}:${item.propPath}:${idx}`}>
									<td><code>facts.{item.factKey}</code></td>
									<td><code>/{item.slug}</code></td>
									<td><code>{item.sectionId}</code></td>
									<td><code>{item.propPath}</code></td>
									<td><span className="sektor-badge bad">{item.reason}</span></td>
								</tr>
							))}
						</tbody>
					</table>
				</section>
			) : null}
		</div>
	);
}
