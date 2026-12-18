import { z } from "zod";

export const schema = z
	.object({
		index: z.string().min(2).max(8),
		kicker: z.string().min(2).max(60),
		heading: z.string().min(6).max(120),
		lead: z.string().min(10).max(260),
	})
	.strict();

export const meta = {
	type: "mcp-sandbox",
	version: 1,
	summary: "Interactive 5-Tool MCP Flight Simulator running real @sektor/core policy, APCA, patch, and diff in-browser.",
	allowedTokens: ["--token-bg", "--token-surface", "--token-fg", "--token-muted", "--token-accent"],
};
