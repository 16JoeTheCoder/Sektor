/**
 * Pass 3 Theme Studio backend service.
 * Persists APCA-validated @theme overrides in `sektor_theme_state`, records chained
 * causal snapshots (rollbackable via Flight Recorder), invalidates KV cache (without
 * bloating L0 `site_brief`), and provides safe `:root` SSR CSS injection.
 */
import {
	createId,
	diffDocuments,
	getThemePreset,
	hashJson,
	serializeThemeCssOverrides,
	THEME_PRESETS,
	validateThemePreset,
	type ThemePreset,
	type ThemeValidationResult,
	type TokenMap,
} from "@sektor/core";
import { z } from "zod";

import type { SektorRepository } from "../db/repository.js";
import { sessionIdFor, type Principal, type SektorService } from "../engine/service.js";
import type { SektorSiteConfig } from "../site-config.js";

export interface ThemeSnapshotState {
	presetId: string;
	tokens: TokenMap;
}

export interface ActiveThemeState {
	id: string;
	presetId: string;
	tokens: TokenMap;
	updatedBy: string | null;
	updatedAt: string | null;
	validation: ThemeValidationResult;
	presets: readonly ThemePreset[];
}

export const ThemeUpdateInputSchema = z
	.object({
		presetId: z.string().min(1).max(64).optional(),
		tokens: z.record(z.string(), z.string()).optional(),
	})
	.strict();

export type ThemeUpdateInput = z.infer<typeof ThemeUpdateInputSchema>;

interface ThemeRow extends Record<string, unknown> {
	id: string;
	preset_id: string;
	tokens_json: string;
	updated_by: string | null;
	updated_at: string;
}

function parseTokensJson(raw: string): TokenMap {
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			const out: TokenMap = {};
			for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
				if (typeof v === "string") out[k] = v;
			}
			return out;
		}
	} catch {
		// Fall through to empty map on malformed JSON
	}
	return {};
}

const VALID_THEME_TOKEN_KEY = /^--(?:token|color|font|radius|space)-[a-z0-9-]+$/;

function filterThemeTokens(tokens: TokenMap): TokenMap {
	const out: TokenMap = {};
	for (const [k, v] of Object.entries(tokens)) {
		if (VALID_THEME_TOKEN_KEY.test(k) && typeof v === "string") out[k] = v;
	}
	return out;
}

export async function getActiveThemeState(
	repo: SektorRepository,
	site: SektorSiteConfig,
): Promise<ActiveThemeState> {
	await repo.init();
	const rows = await repo.driver.all<ThemeRow>(
		`SELECT id, preset_id, tokens_json, updated_by, updated_at FROM sektor_theme_state WHERE id = 'active'`,
	);
	const row = rows[0];
	if (!row) {
		const fallbackPreset = THEME_PRESETS[0]!;
		const tokens: TokenMap = filterThemeTokens({ ...fallbackPreset.tokens, ...site.themeTokens });
		return {
			id: "active",
			presetId: fallbackPreset.id,
			tokens,
			updatedBy: null,
			updatedAt: null,
			validation: validateThemePreset(tokens),
			presets: THEME_PRESETS,
		};
	}
	const stored = parseTokensJson(row.tokens_json);
	const merged: TokenMap = { ...site.themeTokens, ...stored };
	return {
		id: row.id,
		presetId: row.preset_id,
		tokens: stored,
		updatedBy: row.updated_by,
		updatedAt: row.updated_at,
		validation: validateThemePreset(merged),
		presets: THEME_PRESETS,
	};
}

/** Canonical state stored in `sektor_snapshots` for `target_ref = 'theme/active'`. */
export async function readThemeSnapshotState(
	repo: SektorRepository,
	site: SektorSiteConfig,
): Promise<ThemeSnapshotState> {
	const current = await getActiveThemeState(repo, site);
	return { presetId: current.presetId, tokens: current.tokens };
}

/** Persist a validated theme snapshot state directly into `sektor_theme_state`. */
export async function persistThemeSnapshotState(
	repo: SektorRepository,
	state: ThemeSnapshotState,
	updatedBy: string,
	at: string,
): Promise<void> {
	await repo.init();
	await repo.driver.run(
		`INSERT INTO sektor_theme_state (id, preset_id, tokens_json, updated_by, updated_at)
		 VALUES ('active', ?, ?, ?, ?)
		 ON CONFLICT(id) DO UPDATE SET
		   preset_id = excluded.preset_id,
		   tokens_json = excluded.tokens_json,
		   updated_by = excluded.updated_by,
		   updated_at = excluded.updated_at`,
		[state.presetId, JSON.stringify(state.tokens), updatedBy, at],
	);
}

export async function updateActiveThemeState(
	service: SektorService,
	input: ThemeUpdateInput,
	principal: Principal,
	now: () => Date = () => new Date(),
): Promise<
	| { ok: true; state: ActiveThemeState; snapshotId: string }
	| { ok: false; code: "APCA_CONTRAST_REJECTED" | "UNKNOWN_PRESET" | "LOCKED"; message: string; validation?: ThemeValidationResult }
> {
	const repo = service.repository;
	await repo.init();
	const lease = await service.adapterRegistry.lock.acquire("theme:active", 15_000);
	if (!lease) {
		return { ok: false, code: "LOCKED", message: "Another theme update is in progress; retry shortly." };
	}
	try {
		const current = await getActiveThemeState(repo, service.siteConfig);

		let presetId = input.presetId ?? current.presetId ?? "architectural-vellum";
		let nextTokens: TokenMap;

		if (input.presetId && input.presetId !== "custom") {
			const preset = getThemePreset(input.presetId);
			if (!preset) {
				return { ok: false, code: "UNKNOWN_PRESET", message: `Unknown theme preset "${input.presetId}".` };
			}
			nextTokens = { ...preset.tokens, ...(input.tokens ?? {}) };
		} else if (input.tokens) {
			nextTokens = { ...filterThemeTokens(current.tokens), ...input.tokens };
			if (!input.presetId) presetId = "custom";
		} else {
			nextTokens = { ...filterThemeTokens(current.tokens) };
		}

		const validation = validateThemePreset(nextTokens, service.siteConfig.themeTokens);
		if (!validation.ok) {
			await repo.logAudit({
				origin: principal.origin,
				principalId: principal.id,
				toolName: "theme_update",
				argKeys: Object.keys(input).sort(),
				targetRef: "theme/active",
				status: "rejected",
				bytesIn: JSON.stringify(input).length,
				bytesOut: JSON.stringify(validation.issues).length,
			});
			return {
				ok: false,
				code: "APCA_CONTRAST_REJECTED",
				message: validation.issues.map((issue) => issue.message).join("; "),
				validation,
			};
		}

		const beforeState: ThemeSnapshotState = { presetId: current.presetId, tokens: current.tokens };
		const afterState: ThemeSnapshotState = { presetId, tokens: nextTokens };
		const at = now().toISOString();

		await persistThemeSnapshotState(repo, afterState, principal.id, at);

		const parent = await repo.headSnapshot("theme/active");
		const forwardOps = diffDocuments(beforeState, afterState);
		const reverseOps = diffDocuments(afterState, beforeState);
		const commitId = createId("thm");
		const sessionId = sessionIdFor(principal, now());
		const snapshot = await repo.insertSnapshot({
			id: createId("snp"),
			commitId,
			sessionId,
			parentSnapshotId: parent?.id ?? null,
			branchSlug: null,
			origin: principal.origin,
			principalId: principal.id,
			toolName: "theme_update",
			targetRef: "theme/active",
			forwardOps,
			reverseOps,
			afterHash: hashJson(afterState),
			bytesIn: JSON.stringify(afterState).length,
			bytesOut: 0,
			estTokensSaved: 0,
			latencyMs: 0,
			policyScore: 100,
		});

		await service.briefCache.invalidate();
		await repo.logAudit({
			origin: principal.origin,
			principalId: principal.id,
			toolName: "theme_update",
			argKeys: Object.keys(input).sort(),
			targetRef: "theme/active",
			status: "ok",
			bytesIn: JSON.stringify(input).length,
			bytesOut: JSON.stringify(nextTokens).length,
		});

		return {
			ok: true,
			snapshotId: snapshot.id,
			state: {
				id: "active",
				presetId,
				tokens: nextTokens,
				updatedBy: principal.id,
				updatedAt: at,
				validation,
				presets: THEME_PRESETS,
			},
		};
	} finally {
		await lease.release();
	}
}

/** Lightweight SSR lookup: returns `:root{--token-...}` string or empty string when no overrides exist. */
export async function loadActiveThemeCss(repo: SektorRepository): Promise<string> {
	await repo.init();
	const rows = await repo.driver.all<{ tokens_json: string } & Record<string, unknown>>(
		`SELECT tokens_json FROM sektor_theme_state WHERE id = 'active'`,
	);
	const row = rows[0];
	if (!row) return "";
	return serializeThemeCssOverrides(parseTokensJson(row.tokens_json));
}

/** Inject validated `:root` CSS variable overrides into an SSR HTML response cleanly. */
export async function injectThemeOverrides(response: Response, css: string): Promise<Response> {
	if (!css || response.status >= 300 || response.status < 200) return response;
	const contentType = response.headers.get("content-type") ?? "";
	if (!contentType.toLowerCase().includes("text/html")) return response;
	const html = await response.text();
	const tag = `<style id="sektor-theme-overrides">${css}</style>`;
	const updated = html.includes("</head>") ? html.replace("</head>", `${tag}</head>`) : `${tag}${html}`;
	const headers = new Headers(response.headers);
	headers.delete("content-length");
	headers.delete("etag");
	headers.set("cache-control", "private, no-cache");
	return new Response(updated, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}
