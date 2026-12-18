import type { z } from "zod";

import type { schema } from "./schema";

export const defaults: z.infer<typeof schema> = {
	index: "01",
	kicker: "LIVE CONTROL PLANE · WORKERS FREE",
	heading: "Inspect this showcase Worker live — or connect your own Sektor site.",
	lead: "Explore real L0 brief telemetry, APCA-verified theme presets, branches, and repair packets from this deployment, or connect any Sektor Worker using a browser-only sessionStorage token.",
};
