import type { z } from "zod";

import type { schema } from "./schema";

export const defaults: z.infer<typeof schema> = {
	index: "04",
	kicker: "TRANSPARENT OPEN-SOURCE ECONOMICS",
	heading: "Zero-paid-add-on core forever. Scale only when Cloudflare needs it.",
	lead: "Run the entire Sektor engine on Cloudflare Workers Free under MIT OR Apache-2.0, add optional Cloudflare paid bindings directly in wrangler.jsonc, or join the Sektor Cloud agency fleet waitlist.",
	freePrice: "$0/mo",
	scalePrice: "$5/mo",
	cloudHeading: "Sektor Cloud · Managed Agency Fleet",
};
