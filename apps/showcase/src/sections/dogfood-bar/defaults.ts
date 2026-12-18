import type { z } from "zod";

import type { schema } from "./schema";

export const defaults: z.infer<typeof schema> = {
	label: "LIVE DOGFOOD PROOF // THIS SITE RUNS ON SEKTOR",
	description: "Inspect the zero-HTML Markdown response negotiated live from this Worker using Accept: text/markdown, or read the generated /llms.txt index.",
	buttonLabel: "Inspect Live Accept: text/markdown",
};
