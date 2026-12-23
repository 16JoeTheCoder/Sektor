/** v2.2 MCP extensions that keep the five-tool ceiling: repo and stock reads, repo/sector/section/stock writes. */
import type { z } from "zod";
import type { mcpInputs } from "@sektor/core";
import { ApiException, type Principal } from "./http";

export interface ExtendedReply { content: Record<string, unknown>; saved?: number; target?: string }
export const EXTENDED_PATCH_MODES: ReadonlySet<string> = new Set(["repo_commit", "create_sector", "add_section", "stock_adjust"]);

export async function extendedRead(_env: Env, args: z.output<typeof mcpInputs.cms_read>, _principal: Principal): Promise<ExtendedReply> {
  throw new ApiException("BAD_REQUEST", `cms_read target "${args.target}" is wired in Pass 2.`);
}

export async function extendedPatch(_env: Env, args: z.output<typeof mcpInputs.cms_patch>, _principal: Principal): Promise<ExtendedReply> {
  throw new ApiException("BAD_REQUEST", `cms_patch mode "${args.mode}" is wired in Pass 2.`);
}
