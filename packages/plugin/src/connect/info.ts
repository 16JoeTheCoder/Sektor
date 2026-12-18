/**
 * Pass 3 Connect Agent info generator (`/_emdash/api/plugins/sektor/connect_info`).
 * Returns the exact 5 `sektor__*` MCP tools, `mcp:tools:sektor` scope guidance,
 * and copy-paste snippets for Claude Code, Antigravity, Codex, and OpenCode.
 */
import type { ConnectAgentInfo } from "@sektor/core";

import { SEKTOR_MCP_SCOPE, TOOL_DEFINITIONS } from "../mcp/tools.js";
import type { SektorSiteConfig } from "../site-config.js";

export function buildConnectAgentInfo(site: SektorSiteConfig, origin = "https://your-site.workers.dev"): ConnectAgentInfo {
	const cleanOrigin = origin.replace(/\/$/, "");
	const mcpEndpoint = `${cleanOrigin}/_emdash/api/mcp`;

	const mcpConfigJson = JSON.stringify(
		{
			mcpServers: {
				sektor: {
					type: "http",
					url: mcpEndpoint,
					headers: {
						Authorization: "Bearer ${SEKTOR_MCP_TOKEN}",
					},
				},
			},
		},
		null,
		2,
	);

	const codexToml = [
		`[mcp_servers.sektor]`,
		`url = "${mcpEndpoint}"`,
		`bearer_token_env_var = "SEKTOR_MCP_TOKEN"`,
		`# Required EmDash token scope: ${SEKTOR_MCP_SCOPE}`,
	].join("\n");

	const opencodeJson = JSON.stringify(
		{
			$schema: "https://opencode.ai/config.json",
			mcp: {
				sektor: {
					type: "remote",
					url: mcpEndpoint,
					headers: {
						Authorization: "Bearer {env:SEKTOR_MCP_TOKEN}",
					},
				},
			},
		},
		null,
		2,
	);

	return {
		ok: true,
		siteName: site.site.name,
		mcpEndpoint,
		requiredScope: SEKTOR_MCP_SCOPE,
		toolCount: TOOL_DEFINITIONS.length,
		tools: TOOL_DEFINITIONS.map((tool) => ({
			name: tool.name,
			exposedName: `sektor__${tool.name}`,
			destructive: tool.destructive,
			summary: tool.description,
		})),
		snippets: [
			{
				client: "claude-code",
				label: "Claude Code",
				filename: ".mcp.json",
				snippet: mcpConfigJson,
			},
			{
				client: "antigravity",
				label: "Antigravity",
				filename: "mcp_config.json",
				snippet: mcpConfigJson,
			},
			{
				client: "codex",
				label: "Codex",
				filename: "~/.codex/config.toml",
				snippet: codexToml,
			},
			{
				client: "opencode",
				label: "OpenCode",
				filename: "opencode.json",
				snippet: opencodeJson,
			},
		],
	};
}
