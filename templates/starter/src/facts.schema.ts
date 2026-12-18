import { defineFactsSchema } from "@sektor/core";
import { z } from "zod";

/**
 * Canonical facts: the single source of truth for values repeated across pages.
 * Bind them in sections via `dataBindings` ("/plans/1/price" -> "facts.pro_price_monthly")
 * or inline `{{facts.brand_name}}` tokens. Update with `sektor__cms_memory { action: "update_fact" }`.
 */
export const facts = defineFactsSchema({
	brand_name: z.string().min(2).max(60),
	support_email: z.email(),
	starter_price_monthly: z.number().int().min(0).max(10_000),
	pro_price_monthly: z.number().int().min(0).max(10_000),
	current_release_version: z.string().regex(/^\d+\.\d+\.\d+$/),
	uptime_sla: z.string().regex(/^\d{2}(\.\d{1,3})?%$/),
});

export type FactKey = (typeof facts.keys)[number];
