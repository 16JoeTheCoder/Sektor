import { defineFactsSchema } from "@sektor/core";
import { z } from "zod";

export const facts = defineFactsSchema({
	brand_name: z.string().min(2).max(60),
	sektor_version: z.string().regex(/^\d+\.\d+\.\d+$/),
	license_spdx: z.string().min(3).max(40),
	core_mcp_tools: z.number().int().positive(),
	beacon_bytes_gz: z.number().int().positive(),
	free_tier_price: z.string().min(2).max(32),
	scale_tier_price: z.string().min(2).max(32),
	github_repo_url: z.url(),
	live_domain: z.string().min(3).max(80),
});

export type FactKey = (typeof facts.keys)[number];
