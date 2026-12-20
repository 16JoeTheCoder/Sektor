import type { z } from "zod";

import type { schema } from "./schema";

export const defaults: z.infer<typeof schema> = {
	kicker: "[00 / SEKTOR v0.4.0 · MIT OR APACHE-2.0]",
	headline: "The agent-native CMS engineered for Cloudflare Workers Free.",
	subheadline:
		"Give AI coding agents a 5-tool MCP gateway with 310-token L0 orientation, APCA contrast enforcement, D1 copy-on-write branching, and a 1-click editorial Review Inbox.",
	quickstartCmd: "git clone https://github.com/16JoeTheCoder/Sektor && cd Sektor && corepack pnpm install",
	primaryCta: { label: "Launch 5-Tool Simulator", href: "#simulator" },
	secondaryCta: { label: "Open Live Control Plane", href: "/dashboard" },
	kpis: [
		{ code: "MCP", label: "Exact Tool Ceiling", value: "5 Tools" },
		{ code: "COLD", label: "o200k_base Cold Start", value: "−62.3%" },
		{ code: "EDGE", label: "Sentinel Beacon", value: "984 B gz" },
		{ code: "COST", label: "Workers Free Core", value: "$0/mo" },
	],
};
