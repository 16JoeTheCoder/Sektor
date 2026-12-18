import type { z } from "zod";

import type { schema } from "./schema";

export const defaults: z.infer<typeof schema> = {
	index: "01",
	kicker: "VERIFIED O200K_BASE TELEMETRY",
	heading: "Measured token compression, not marketing estimates.",
	lead: "Every figure below hydrates verbatim from apps/benchmark/results/latest.json comparing a terse 26-tool CRUD baseline against Sektor's 5-tool MCP gateway.",
};
