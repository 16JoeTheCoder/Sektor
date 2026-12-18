import type { z } from "zod";

import type { schema } from "./schema";

export const defaults: z.infer<typeof schema> = {
	index: "02",
	kicker: "5-TOOL MCP FLIGHT SIMULATOR",
	heading: "Execute the real Sektor engine directly in your browser.",
	lead: "Step through all five sektor__* MCP calls backed by live @sektor/core RFC 6902 patching, APCA contrast rejection, optimistic concurrency checks, and causal rollback.",
};
