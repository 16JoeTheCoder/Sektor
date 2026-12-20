/**
 * `createSektorPlugin()` — builds the native EmDash plugin (`definePlugin`) from a
 * site config. `src/runtime.ts` wires it to `virtual:sektor/site` for production;
 * tests and custom hosts call it directly with explicit drivers.
 */
import { PageDocumentSchema, ReviewInboxActionInputSchema, errorMessage, type BlastRadiusLimits, type SektorAdapterRegistry } from "@sektor/core";
import { definePlugin, type PluginContext, type ResolvedPlugin, type RouteContext } from "emdash";
import { z } from "zod";

import { BriefCache, cloudflareKvStore, pluginKvStore, type DurableKv, type KvNamespaceLike } from "./cache/brief-cache.js";
import { BrainSnapshotSchema, exportBrain, importBrain } from "./brain/sync.js";
import { buildConnectAgentInfo } from "./connect/info.js";
import { contentHostFromContext } from "./content/pages.js";
import { createAdapterRegistry, type BrowserLauncher } from "./adapters/index.js";
import { BANDIT_SCHEDULE, BANDIT_TASK, MAINTENANCE_SCHEDULE, MAINTENANCE_TASK, runBanditTick, runMaintenance } from "./cron/maintenance.js";
import { missionControl } from "./admin/mission.js";
import { createKyselyDriver, type SqlDriver } from "./db/driver.js";
import { SektorRepository, type MigrationGate } from "./db/repository.js";
import { SektorService, type MediaHost, type Principal } from "./engine/service.js";
import { buildReviewInbox, executeReviewInboxAction } from "./inbox/service.js";
import { TOOL_DEFINITIONS, invokeTool, originOf } from "./mcp/tools.js";
import { listPresenceLeases } from "./presence/service.js";
import type { SektorSiteConfig } from "./site-config.js";
import {
	SyncApplyPayloadSchema,
	SyncMediaIndexPayloadSchema,
	applyRemoteSync,
	auditFrontendBackendDrift,
	collectDriftPages,
	exportRemoteSyncSnapshot,
	repairFrontendBackendDrift,
	upsertRemoteMediaIndex,
} from "./sync/index.js";
import { getActiveThemeState, ThemeUpdateInputSchema, updateActiveThemeState } from "./theme/service.js";

import { SEKTOR_PLUGIN_ID, SEKTOR_VERSION } from "./constants.js";

export { SEKTOR_PLUGIN_ID, SEKTOR_VERSION, type SektorDescriptorOptions } from "./constants.js";

type HostContext = Pick<PluginContext, "content" | "media" | "kv" | "log">;

export interface SektorPluginOptions {
	site: SektorSiteConfig;
	/** SQL driver factory. Default: EmDash's own database via `getDb()` (D1 on Workers, SQLite locally). */
	sql?: (ctx: HostContext) => SqlDriver | Promise<SqlDriver>;
	/** Durable store for the L0 brief cache. Default: Cloudflare KV binding if bound, else EmDash `ctx.kv`. */
	briefStore?: (ctx: HostContext) => DurableKv | undefined | Promise<DurableKv | undefined>;
	/** Cloudflare KV binding name probed by the default brief store. Default `SEKTOR_KV`. */
	kvBinding?: string;
	adapters?: Partial<SektorAdapterRegistry>;
	now?: () => Date;
	/** Worker env override (tests / custom hosts). Default: `cloudflare:workers` env when running in workerd. */
	env?: Record<string, unknown> | (() => Record<string, unknown> | Promise<Record<string, unknown>>);
	/** Puppeteer launcher for the Browser Rendering oracle (default: dynamic `@cloudflare/puppeteer`). */
	browserLauncher?: BrowserLauncher;
	blastRadius?: BlastRadiusLimits;
}

async function defaultSql(): Promise<SqlDriver> {
	const runtime = await import("emdash/runtime");
	return createKyselyDriver(await runtime.getDb());
}

async function cloudflareEnv(): Promise<Record<string, unknown> | undefined> {
	try {
		const module = await import("cloudflare:workers");
		return module.env;
	} catch (error) {
		// Expected outside workerd (Node dev, CLI, tests): there is no `cloudflare:workers` module.
		if (/cloudflare:|ERR_UNSUPPORTED_ESM_URL_SCHEME|Cannot find (module|package)|Failed to (load|resolve)/i.test(`${errorMessage(error)} ${String((error as { code?: unknown }).code ?? "")}`)) {
			return undefined;
		}
		throw error;
	}
}

function isKvNamespace(value: unknown): value is KvNamespaceLike {
	return value !== null && typeof value === "object" && typeof (value as KvNamespaceLike).get === "function" && typeof (value as KvNamespaceLike).put === "function";
}

const AdminScoreInput = z.object({ collection: z.string().default("pages"), document: PageDocumentSchema }).strict();

export function createSektorPlugin(options: SektorPluginOptions): ResolvedPlugin {
	const migrationGate: MigrationGate = {};
	const bootstrapState: { promise?: Promise<void> | undefined } = {};
	const now = options.now ?? (() => new Date());
	const kvBinding = options.kvBinding ?? "SEKTOR_KV";
	let briefCache: Promise<BriefCache> | undefined;

	const resolveBriefCache = (ctx: HostContext): Promise<BriefCache> => {
		if (!briefCache) {
			briefCache = (async () => {
				if (options.briefStore) return new BriefCache(await options.briefStore(ctx));
				const env = await cloudflareEnv();
				const binding = env?.[kvBinding];
				if (isKvNamespace(binding)) return new BriefCache(cloudflareKvStore(binding));
				ctx.log.debug(`[sektor] no Cloudflare KV binding "${kvBinding}"; brief cache uses EmDash plugin KV`);
				return new BriefCache(pluginKvStore(ctx.kv));
			})().catch((error: unknown) => {
				briefCache = undefined;
				throw error;
			});
		}
		return briefCache;
	};

	const resolveEnv = async (): Promise<Record<string, unknown>> => {
		if (typeof options.env === "function") return options.env();
		if (options.env) return options.env;
		return (await cloudflareEnv()) ?? {};
	};

	const serviceFor = async (ctx: HostContext): Promise<{ service: SektorService; repo: SektorRepository }> => {
		const driver = options.sql ? await options.sql(ctx) : await defaultSql();
		const repo = new SektorRepository(driver, now, ctx.log, migrationGate);
		const env = await resolveEnv();
		const resolved = createAdapterRegistry(env, { driver, repo, overrides: options.adapters, browserLauncher: options.browserLauncher, now: () => now().getTime() });
		const adapters = resolved.registry;
		const media = ctx.media;
		const mediaHost: MediaHost | undefined = media
			? {
					list: async (listOptions) => {
						const result = await media.list(listOptions);
						return { items: result.items, hasMore: result.hasMore, ...(result.cursor ? { cursor: result.cursor } : {}) };
					},
				}
			: undefined;
		const service = new SektorService({
			site: options.site,
			repo,
			content: contentHostFromContext(ctx),
			media: mediaHost,
			cache: await resolveBriefCache(ctx),
			log: ctx.log,
			adapters,
			now,
			bootstrapState,
			env,
			adapterStatus: resolved.status,
			blastRadius: options.blastRadius,
		});
		return { service, repo };
	};

	const routes: Record<string, Parameters<typeof definePlugin>[0]["routes"] extends infer R ? (R extends Record<string, infer V> ? V : never) : never> = {};
	const mcpTools: Record<string, { description: string; route: string; input: z.ZodType; destructive: boolean }> = {};

	for (const tool of TOOL_DEFINITIONS) {
		routes[tool.route] = {
			methods: ["POST"],
			request: { body: "json" },
			response: "json",
			permission: tool.permission,
			handler: async (routeCtx: RouteContext) => {
				const { service, repo } = await serviceFor(routeCtx);
				return invokeTool(tool, service, repo, {
					input: routeCtx.input,
					request: routeCtx.request,
					user: routeCtx.user ? { id: routeCtx.user.id, role: routeCtx.user.role } : undefined,
				});
			},
		};
		mcpTools[tool.name] = { description: tool.description, route: tool.route, input: tool.input, destructive: tool.destructive };
	}

	routes["admin_health"] = {
		methods: ["POST"],
		request: { body: "json" },
		response: "json",
		permission: "content:read_drafts",
		handler: async (routeCtx: RouteContext) => (await serviceFor(routeCtx)).service.health(),
	};
	routes["admin_mission"] = {
		methods: ["POST"],
		request: { body: "json" },
		response: "json",
		permission: "content:read_drafts",
		handler: async (routeCtx: RouteContext) => missionControl((await serviceFor(routeCtx)).service),
	};
	routes["admin_score"] = {
		methods: ["POST"],
		request: { body: "json" },
		response: "json",
		permission: "content:read_drafts",
		handler: async (routeCtx: RouteContext) => {
			const parsed = AdminScoreInput.safeParse(routeCtx.input);
			if (!parsed.success) return { ok: false, code: "BAD_REQUEST", message: parsed.error.issues.map((issue) => issue.message).join("; ") };
			const result = await (await serviceFor(routeCtx)).service.scoreDraft(parsed.data.collection, parsed.data.document);
			return { ok: true, pass: result.pass, score: result.score, errors: result.errors, warnings: result.warnings };
		},
	};
	routes["admin_sweep"] = {
		methods: ["POST"],
		request: { body: "json" },
		response: "json",
		permission: "plugins:manage",
		handler: async (routeCtx: RouteContext) => {
			const { service, repo } = await serviceFor(routeCtx);
			const result = await service.sweepLegacySections();
			await repo.logAudit({
				origin: originOf(routeCtx.request, "admin"),
				principalId: routeCtx.user?.id ?? "token",
				toolName: "admin_sweep",
				argKeys: [],
				targetRef: null,
				status: result.failures.length === 0 ? "ok" : "error",
				bytesIn: 0,
				bytesOut: JSON.stringify(result).length,
			});
			return { ok: true, ...result };
		},
	};
	routes["admin_maintenance"] = {
		methods: ["POST"],
		request: { body: "json" },
		response: "json",
		permission: "plugins:manage",
		handler: async (routeCtx: RouteContext) => ({ ok: true, report: await runMaintenance((await serviceFor(routeCtx)).service, routeCtx.log) }),
	};

	routes["brain_export"] = {
		methods: ["POST"],
		request: { body: "json" },
		response: "json",
		permission: "plugins:manage",
		handler: async (routeCtx: RouteContext) => {
			const { service, repo } = await serviceFor(routeCtx);
			await service.bootstrap();
			return { ok: true, snapshot: await exportBrain(repo) };
		},
	};
	routes["brain_import"] = {
		methods: ["POST"],
		request: { body: "json", maxBytes: 1_048_576 },
		response: "json",
		permission: "plugins:manage",
		handler: async (routeCtx: RouteContext) => {
			const parsed = z.object({ snapshot: BrainSnapshotSchema }).strict().safeParse(routeCtx.input);
			if (!parsed.success) return { ok: false, code: "BAD_REQUEST", message: parsed.error.issues.map((issue) => issue.message).join("; ") };
			const { service, repo } = await serviceFor(routeCtx);
			await service.bootstrap();
			await importBrain(repo, parsed.data.snapshot, routeCtx.user?.id ?? "brain-sync");
			await repo.logAudit({
				origin: originOf(routeCtx.request, "api"),
				principalId: routeCtx.user?.id ?? "token",
				toolName: "brain_import",
				argKeys: ["snapshot.blueprints", "snapshot.decisions", "snapshot.facts", "snapshot.playbooks"],
				targetRef: ".cms-brain",
				status: "ok",
				bytesIn: JSON.stringify(parsed.data.snapshot).length,
				bytesOut: 0,
			});
			return { ok: true };
		},
	};

	const adminPrincipal = (routeCtx: RouteContext): Principal => ({
		id: routeCtx.user?.id ?? "admin",
		role: routeCtx.user?.role ?? null,
		origin: originOf(routeCtx.request, "admin"),
	});

	// Pass 3 private admin editorial routes (zero new MCP tools — 5-tool ceiling preserved).
	routes["inbox"] = {
		methods: ["GET"],
		request: { body: "none" },
		response: "json",
		permission: "content:read_drafts",
		handler: async (routeCtx: RouteContext) => buildReviewInbox((await serviceFor(routeCtx)).service, now),
	};
	routes["inbox_action"] = {
		methods: ["POST"],
		request: { body: "json", maxBytes: 65_536 },
		response: "json",
		permission: "content:edit_any",
		handler: async (routeCtx: RouteContext) => {
			if (routeCtx.user && routeCtx.user.role < 40) {
				return { ok: false, code: "FORBIDDEN", message: "Editor or admin role required for Review Inbox actions." };
			}
			const parsed = ReviewInboxActionInputSchema.safeParse(routeCtx.input);
			if (!parsed.success) return { ok: false, code: "BAD_REQUEST", message: parsed.error.issues.map((issue) => issue.message).join("; ") };
			const { service } = await serviceFor(routeCtx);
			return executeReviewInboxAction(service, parsed.data, adminPrincipal(routeCtx));
		},
	};
	routes["theme"] = {
		methods: ["GET"],
		request: { body: "none" },
		response: "json",
		permission: "content:read_drafts",
		handler: async (routeCtx: RouteContext) => {
			const { repo } = await serviceFor(routeCtx);
			return { ok: true, state: await getActiveThemeState(repo, options.site) };
		},
	};
	routes["theme_update"] = {
		methods: ["POST"],
		request: { body: "json", maxBytes: 65_536 },
		response: "json",
		permission: "content:edit_any",
		handler: async (routeCtx: RouteContext) => {
			if (routeCtx.user && routeCtx.user.role < 40) {
				return { ok: false, code: "FORBIDDEN", message: "Editor or admin role (role >= 40) required to update theme tokens." };
			}
			const parsed = ThemeUpdateInputSchema.safeParse(routeCtx.input);
			if (!parsed.success) return { ok: false, code: "BAD_REQUEST", message: parsed.error.issues.map((issue) => issue.message).join("; ") };
			const { service } = await serviceFor(routeCtx);
			return updateActiveThemeState(service, parsed.data, adminPrincipal(routeCtx), now);
		},
	};
	routes["presence"] = {
		methods: ["GET"],
		request: { body: "none" },
		response: "json",
		permission: "content:read_drafts",
		handler: async (routeCtx: RouteContext) => {
			const { service, repo } = await serviceFor(routeCtx);
			return { ok: true, leases: await listPresenceLeases(repo, service.env, now) };
		},
	};
	routes["connect_info"] = {
		methods: ["GET"],
		request: { body: "none" },
		response: "json",
		permission: "content:read_drafts",
		handler: async (routeCtx: RouteContext) => {
			let origin = "https://your-site.workers.dev";
			try {
				origin = new URL(routeCtx.request.url).origin;
			} catch {
				// fallback origin
			}
			return buildConnectAgentInfo(options.site, origin);
		},
	};

	// Pass 4 private admin sync & drift repair routes (zero new MCP tools — 5-tool ceiling preserved).
	routes["sync-drift"] = {
		methods: ["GET"],
		request: { body: "none" },
		response: "json",
		permission: "content:read_drafts",
		handler: async (routeCtx: RouteContext) => {
			const { service, repo } = await serviceFor(routeCtx);
			const pages = await collectDriftPages(service);
			return auditFrontendBackendDrift(repo, pages);
		},
	};
	routes["sync-drift/repair"] = {
		methods: ["POST"],
		request: { body: "json", maxBytes: 16_384 },
		response: "json",
		permission: "content:edit_any",
		handler: async (routeCtx: RouteContext) => {
			if (!routeCtx.user || routeCtx.user.role < 40) {
				return { ok: false, code: "FORBIDDEN", message: "Editor or admin role (role >= 40) required to repair sync drift." };
			}
			const { service, repo } = await serviceFor(routeCtx);
			const pages = await collectDriftPages(service);
			const result = await repairFrontendBackendDrift(repo, pages, {
				invalidateBrief: () => service.briefCache.invalidate(),
				now,
			});
			await repo.logAudit({
				origin: originOf(routeCtx.request, "admin"),
				principalId: routeCtx.user.id,
				toolName: "sync_drift_repair",
				argKeys: [],
				targetRef: "sektor_indexes",
				status: "ok",
				bytesIn: 0,
				bytesOut: JSON.stringify(result).length,
			});
			return result;
		},
	};
	routes["sync_snapshot"] = {
		methods: ["POST"],
		request: { body: "json", maxBytes: 16_384 },
		response: "json",
		permission: "plugins:manage",
		handler: async (routeCtx: RouteContext) => {
			if (!routeCtx.user || routeCtx.user.role < 40) {
				return { ok: false, code: "FORBIDDEN", message: "Editor or admin role (role >= 40) required for sync snapshot." };
			}
			const { service } = await serviceFor(routeCtx);
			return { ok: true, snapshot: await exportRemoteSyncSnapshot(service) };
		},
	};
	routes["sync_apply"] = {
		methods: ["POST"],
		request: { body: "json", maxBytes: 2_097_152 },
		response: "json",
		permission: "plugins:manage",
		handler: async (routeCtx: RouteContext) => {
			if (!routeCtx.user || routeCtx.user.role < 40) {
				return { ok: false, code: "FORBIDDEN", message: "Editor or admin role (role >= 40) required for sync apply." };
			}
			const parsed = SyncApplyPayloadSchema.safeParse(routeCtx.input);
			if (!parsed.success) {
				return { ok: false, code: "BAD_REQUEST", message: parsed.error.issues.map((issue) => issue.message).join("; ") };
			}
			const { service, repo } = await serviceFor(routeCtx);
			const result = await applyRemoteSync(service, parsed.data, adminPrincipal(routeCtx), now);
			await repo.logAudit({
				origin: originOf(routeCtx.request, "api"),
				principalId: routeCtx.user.id,
				toolName: "sync_apply",
				argKeys: ["pages", "facts", "theme"],
				targetRef: "seed.json",
				status: result.ok ? "ok" : "error",
				bytesIn: JSON.stringify(parsed.data).length,
				bytesOut: JSON.stringify(result).length,
			});
			return result;
		},
	};
	routes["sync_media_index"] = {
		methods: ["POST"],
		request: { body: "json", maxBytes: 32_768 },
		response: "json",
		permission: "plugins:manage",
		handler: async (routeCtx: RouteContext) => {
			if (!routeCtx.user || routeCtx.user.role < 40) {
				return { ok: false, code: "FORBIDDEN", message: "Editor or admin role (role >= 40) required to update media index." };
			}
			const parsed = SyncMediaIndexPayloadSchema.safeParse(routeCtx.input);
			if (!parsed.success) {
				return { ok: false, code: "BAD_REQUEST", message: parsed.error.issues.map((issue) => issue.message).join("; ") };
			}
			const { service } = await serviceFor(routeCtx);
			return upsertRemoteMediaIndex(service, parsed.data, now);
		},
	};

	return definePlugin({
		id: SEKTOR_PLUGIN_ID,
		version: SEKTOR_VERSION,
		displayName: "Sektor",
		description: "Memory-first, agent-native section CMS: 5-tool MCP gateway, policy gate, facts and visual composer.",
		capabilities: ["content:read", "content:write", "content:publish", "content:revisions:read", "media:read", "hooks.content-policy:register"],
		routes,
		mcp: { tools: mcpTools },
		hooks: {
			"plugin:install": async (_event, ctx) => {
				await ctx.cron?.schedule(MAINTENANCE_TASK, { schedule: MAINTENANCE_SCHEDULE });
				await ctx.cron?.schedule(BANDIT_TASK, { schedule: BANDIT_SCHEDULE });
			},
			"plugin:activate": async (_event, ctx) => {
				await ctx.cron?.schedule(MAINTENANCE_TASK, { schedule: MAINTENANCE_SCHEDULE });
				await ctx.cron?.schedule(BANDIT_TASK, { schedule: BANDIT_SCHEDULE });
			},
			"content:beforePublish": {
				priority: 50,
				errorPolicy: "abort",
				handler: async (event, ctx) => (await serviceFor(ctx)).service.policyDecision(event.collection, event.content),
			},
			"content:beforeSchedule": {
				priority: 50,
				errorPolicy: "abort",
				handler: async (event, ctx) => (await serviceFor(ctx)).service.policyDecision(event.collection, event.content),
			},
			"content:afterSave": async (event, ctx) => {
				await (await serviceFor(ctx)).service.onContentSaved(event.collection, event.content);
			},
			// Publish-state changes made in the EmDash admin keep `sektor_slug_index` (and llms.txt) fresh.
			"content:afterPublish": async (event, ctx) => {
				await (await serviceFor(ctx)).service.onContentSaved(event.collection, event.content);
			},
			"content:afterUnpublish": async (event, ctx) => {
				await (await serviceFor(ctx)).service.onContentSaved(event.collection, event.content);
			},
			"content:afterDelete": async (event, ctx) => {
				await (await serviceFor(ctx)).service.onContentDeleted(event.collection, event.id);
			},
			"media:afterUpload": async (event, ctx) => {
				await (await serviceFor(ctx)).service.indexMedia(event.media);
			},
			cron: async (event, ctx) => {
				if (event.name === MAINTENANCE_TASK) await runMaintenance((await serviceFor(ctx)).service, ctx.log);
				else if (event.name === BANDIT_TASK) await runBanditTick((await serviceFor(ctx)).service, ctx.log);
			},
		},
		admin: {
			entry: "@sektor/plugin/admin",
			pages: [{ path: "/health", label: "Sektor Mission Control", icon: "heartbeat" }],
			fieldWidgets: [{ name: "section-composer", label: "Sektor Section Composer", fieldTypes: ["json"] }],
		},
	});
}
