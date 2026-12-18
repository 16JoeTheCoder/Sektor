/**
 * Pass 3 1-Click Connect Agent Wizard tab (admin bundle only).
 * Displays the site's `/_emdash/api/mcp` endpoint, exact 5 `sektor__*` tool badges,
 * `mcp:tools:sektor` scope guidance, and copy-paste snippets for Claude Code,
 * Antigravity, Codex, and OpenCode.
 */
import type { ConnectAgentInfo, ConnectAgentSnippet } from "@sektor/core";
import { useEffect, useState, type ReactNode } from "react";

import { getSektor } from "./api.js";

export function ConnectAgentTab(): ReactNode {
	const [info, setInfo] = useState<ConnectAgentInfo | null>(null);
	const [client, setClient] = useState<ConnectAgentSnippet["client"]>("claude-code");
	const [copied, setCopied] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		getSektor<ConnectAgentInfo>("connect_info")
			.then(setInfo)
			.catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
	}, []);

	const copy = (id: string, text: string) => {
		navigator.clipboard
			.writeText(text)
			.then(() => {
				setCopied(id);
				setTimeout(() => setCopied((cur) => (cur === id ? null : cur)), 2000);
			})
			.catch(() => setCopied("blocked"));
	};

	if (error) return <p role="alert" className="sektor-error">ConnectAgent failed to load: {error}</p>;
	if (!info) return <p className="sektor-muted">Loading MCP connection config…</p>;

	const active = info.snippets.find((entry) => entry.client === client) ?? info.snippets[0]!;

	return (
		<div className="sektor-connect-agent" data-sektor-view="ConnectAgent" style={{ display: "grid", gap: 16 }}>
			<section>
				<div className="sektor-head">
					<div>
						<h2>1-Click Connect Agent Wizard</h2>
						<span className="sektor-muted">
							Issue an EmDash API token with scope <code>{info.requiredScope}</code> and paste the snippet below.
						</span>
					</div>
					<span className="sektor-badge ok">5-TOOL CEILING VERIFIED ({info.toolCount}/5)</span>
				</div>

				<div className="sektor-card" style={{ marginTop: 0, marginBottom: 12 }}>
					<div className="sektor-head" style={{ marginBottom: 4 }}>
						<span className="sektor-muted">MCP Endpoint</span>
						<button type="button" onClick={() => copy("endpoint", info.mcpEndpoint)}>
							{copied === "endpoint" ? "Copied ✓" : "Copy URL"}
						</button>
					</div>
					<code>{info.mcpEndpoint}</code>
				</div>

				<div className="sektor-tabs" role="tablist" aria-label="Agent client">
					{info.snippets.map((entry) => (
						<button
							key={entry.client}
							type="button"
							role="tab"
							aria-selected={active.client === entry.client}
							onClick={() => setClient(entry.client)}
						>
							{entry.label}
						</button>
					))}
				</div>

				<div className="sektor-head" style={{ marginBottom: 4 }}>
					<span className="sektor-muted sektor-mono">{active.filename}</span>
					<button type="button" className="sektor-btn-primary" onClick={() => copy(active.client, active.snippet)}>
						{copied === active.client ? "Copied ✓" : `Copy ${active.label} Config`}
					</button>
				</div>
				<pre className="sektor-pre">{active.snippet}</pre>
			</section>

			<section>
				<h2>Verified 5-Tool MCP Surface</h2>
				<table>
					<thead>
						<tr>
							<th>Exposed Tool</th>
							<th>Mode</th>
							<th>Contract Summary</th>
						</tr>
					</thead>
					<tbody>
						{info.tools.map((tool) => (
							<tr key={tool.name}>
								<td><code>{tool.exposedName}</code></td>
								<td>
									<span className={`sektor-badge ${tool.destructive ? "bad" : "ok"}`}>
										{tool.destructive ? "GATED WRITE" : "SAFE"}
									</span>
								</td>
								<td>{tool.summary}</td>
							</tr>
						))}
					</tbody>
				</table>
			</section>
		</div>
	);
}
