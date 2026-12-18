/**
 * `createAdapterRegistry(env, deps)` — runtime binding detection onto Pass 1's exact five
 * `SektorAdapterRegistry` seams. Every seam has a free-tier default (Workers Free + D1 +
 * KV + R2 + Cron); a paid adapter activates only when its binding is present:
 *
 *   lock          SEKTOR_COORDINATOR (Durable Object)   | sektor_locks lease + D1 budget
 *   vectorMemory  SEKTOR_VECTORIZE + AI (Vectorize)     | D1 FTS5 (sektor_memory_fts)
 *   visualOracle  BROWSER (Browser Rendering)           | `sektor verify` CLI handoff
 *   workflow      SEKTOR_WORKFLOW (Workflows)           | inline / Cron runner
 *   telemetry     SEKTOR_ANALYTICS (Analytics Engine)   | D1 sentinel events + snapshots
 *   (helper)      CF_IMAGES_DELIVERY_URL                | none
 */
import {
	ADAPTER_SEAMS,
	ORACLE_PROBE_SCRIPT,
	ORACLE_VIEWPORTS,
	buildOracleReport,
	createRingBufferTelemetrySink,
	formatOracleTokenBudget,
	inlineWorkflowAdapter,
	type AdapterSeam,
	type AdapterStatus,
	type MediaDeliveryHelper,
	type ProbeResult,
	type SektorAdapterRegistry,
	type TelemetrySinkAdapter,
	type VectorMatch,
	type VectorMemoryAdapter,
	type VisualOracleAdapter,
	type VisualOracleReport,
	type WorkflowAdapter,
	type WorkflowRun,
} from "@sektor/core";

import type { SqlDriver } from "../db/driver.js";
import { createSqlLockAdapter, type SektorRepository } from "../db/repository.js";
import { createCoordinatorLockAdapter, isDurableObjectNamespace } from "./coordinator.js";

export { SektorSiteCoordinator, createCoordinatorLockAdapter, type CursorEvent, type DurableObjectNamespaceLike, type DurableStateLike } from "./coordinator.js";

// ------------------------------------------------------------- binding shapes --
export interface VectorizeLike {
	upsert(vectors: Array<{ id: string; values: number[]; metadata?: Record<string, string | number | boolean> }>): Promise<unknown>;
	query(vector: number[], options: { topK: number; returnMetadata?: "all" | "indexed" | "none"; filter?: Record<string, string> }): Promise<{ matches: Array<{ id: string; score: number; metadata?: Record<string, unknown> }> }>;
}
export interface AiLike {
	run(model: string, input: { text: string[] }): Promise<unknown>;
}
export interface WorkflowBindingLike {
	create(options: { id?: string; params: Record<string, unknown> }): Promise<{ id: string; status(): Promise<{ status: string; output?: unknown; error?: unknown }> }>;
	get(id: string): Promise<{ id: string; status(): Promise<{ status: string; output?: unknown; error?: unknown }> }>;
}
export interface AnalyticsEngineLike {
	writeDataPoint(point: { blobs?: string[]; doubles?: number[]; indexes?: string[] }): void;
}
export interface BrowserPageLike {
	setViewport(viewport: { width: number; height: number }): Promise<void>;
	goto(url: string, options?: { waitUntil?: string; timeout?: number }): Promise<unknown>;
	evaluate(expression: string): Promise<unknown>;
	on(event: "console" | "pageerror", handler: (payload: { type?: () => string }) => void): void;
	close(): Promise<void>;
}
export interface BrowserLike {
	newPage(): Promise<BrowserPageLike>;
	close(): Promise<void>;
}
export type BrowserLauncher = (binding: unknown) => Promise<BrowserLike>;

const hasMethods = (value: unknown, ...methods: string[]): boolean =>
	value !== null && typeof value === "object" && methods.every((method) => typeof (value as Record<string, unknown>)[method] === "function");

// ----------------------------------------------------------------- vector seam --
export function createFtsMemoryAdapter(repo: SektorRepository): VectorMemoryAdapter {
	return {
		kind: "fts5",
		enabled: true,
		// FTS5 triggers index decisions/episodes/playbooks on write: nothing to upsert.
		async upsert() {
			return 0;
		},
		async query(text, options) {
			const hits = await repo.searchMemory(text, { limit: options.topK, ...(options.filter?.scope ? { scopeSlug: options.filter.scope } : {}) });
			return hits.map((hit) => ({ id: hit.id, score: -hit.rank, metadata: { kind: hit.kind, scope: hit.scopeSlug, text: hit.text } }));
		},
	};
}

export const DEFAULT_EMBEDDING_MODEL = "@cf/baai/bge-small-en-v1.5";

function embeddingsOf(result: unknown): number[][] {
	const data = (result as { data?: unknown }).data;
	if (!Array.isArray(data) || !data.every((row) => Array.isArray(row))) throw new Error("Workers AI returned no embeddings");
	return data as number[][];
}

export function createVectorizeMemoryAdapter(vectorize: VectorizeLike, ai: AiLike, fallback: VectorMemoryAdapter, model = DEFAULT_EMBEDDING_MODEL): VectorMemoryAdapter {
	return {
		kind: "vectorize",
		enabled: true,
		async upsert(items) {
			if (items.length === 0) return 0;
			const vectors = embeddingsOf(await ai.run(model, { text: items.map((item) => item.text.slice(0, 2000)) }));
			await vectorize.upsert(items.map((item, index) => ({ id: item.id, values: vectors[index] ?? [], metadata: item.metadata })));
			return items.length;
		},
		async query(text, options): Promise<VectorMatch[]> {
			try {
				const [vector] = embeddingsOf(await ai.run(model, { text: [text.slice(0, 2000)] }));
				if (!vector) return fallback.query(text, options);
				const result = await vectorize.query(vector, { topK: options.topK, returnMetadata: "all", ...(options.filter ? { filter: options.filter } : {}) });
				return result.matches.map((match) => ({
					id: match.id,
					score: match.score,
					metadata: Object.fromEntries(Object.entries(match.metadata ?? {}).filter((entry): entry is [string, string | number | boolean] => ["string", "number", "boolean"].includes(typeof entry[1]))),
				}));
			} catch {
				return fallback.query(text, options);
			}
		},
	};
}

// ----------------------------------------------------------------- oracle seam --
export const cliOracleAdapter: VisualOracleAdapter = {
	kind: "cli",
	enabled: false,
	async compare(input) {
		return { supported: false, mismatchRatio: null, note: `Run locally: sektor verify --url ${input.url} --baseline .sektor-baselines --json` };
	},
};

async function defaultLauncher(binding: unknown): Promise<BrowserLike> {
	const specifier = "@cloudflare/puppeteer";
	const module = (await import(/* @vite-ignore */ specifier)) as { default?: { launch(binding: unknown): Promise<BrowserLike> }; launch?(binding: unknown): Promise<BrowserLike> };
	const launch = module.default?.launch ?? module.launch;
	if (!launch) throw new Error("@cloudflare/puppeteer is installed but exposes no launch()");
	return launch(binding);
}

/** Browser Rendering: same in-page probe as the CLI, <= 150-token report. */
export function createBrowserRenderingOracle(binding: unknown, launch: BrowserLauncher = defaultLauncher): VisualOracleAdapter {
	return {
		kind: "browser-rendering",
		enabled: true,
		async compare() {
			return { supported: false, mismatchRatio: null, note: "Pixel baselines live in the repo; use `sektor verify --baseline`. Edge audits use audit()." };
		},
		async audit(input): Promise<VisualOracleReport> {
			const browser = await launch(binding);
			try {
				const probe = async (viewport: { width: number; height: number }) => {
					const page = await browser.newPage();
					let consoleErrors = 0;
					page.on("console", (message) => {
						if (message.type?.() === "error") consoleErrors++;
					});
					page.on("pageerror", () => {
						consoleErrors++;
					});
					await page.setViewport(viewport);
					await page.goto(input.url, { waitUntil: "networkidle0", timeout: 20_000 });
					const result = (await page.evaluate(ORACLE_PROBE_SCRIPT)) as ProbeResult;
					await page.close();
					return { ...result, consoleErrors };
				};
				const desktop = await probe(ORACLE_VIEWPORTS.desktop);
				const mobile = await probe(ORACLE_VIEWPORTS.mobile);
				return formatOracleTokenBudget(buildOracleReport({ route: input.route, desktop, mobile })).report;
			} finally {
				await browser.close();
			}
		},
	};
}

// --------------------------------------------------------------- workflow seam --
function mapWorkflowStatus(status: string): WorkflowRun["status"] {
	if (status === "complete" || status === "completed") return "completed";
	if (status === "errored" || status === "terminated" || status === "failed") return "failed";
	return "queued";
}

export function createCloudflareWorkflowAdapter(binding: WorkflowBindingLike): WorkflowAdapter {
	return {
		kind: "workflows",
		// Closures cannot cross into a durable instance: inline steps still run here.
		run: inlineWorkflowAdapter.run,
		async trigger(name, params) {
			const instance = await binding.create({ params: { operator: name, ...params } });
			const status = await instance.status().catch(() => ({ status: "queued" }));
			return { id: instance.id, status: mapWorkflowStatus(status.status) };
		},
		async status(id) {
			const instance = await binding.get(id);
			const status = await instance.status();
			return { id: instance.id, status: mapWorkflowStatus(status.status), ...(status.output !== undefined ? { output: status.output } : {}) };
		},
	};
}

// -------------------------------------------------------------- telemetry seam --
export function createD1TelemetrySink(): TelemetrySinkAdapter {
	const ring = createRingBufferTelemetrySink(200);
	// Durable rows are written by the ingest path (sektor_sentinel_events) and the flight recorder (sektor_snapshots).
	return { kind: "d1", emit: ring.emit, drain: ring.drain };
}

export function createAnalyticsEngineSink(dataset: AnalyticsEngineLike): TelemetrySinkAdapter {
	const ring = createRingBufferTelemetrySink(200);
	return {
		kind: "analytics-engine",
		async emit(event) {
			const blobs: string[] = [];
			const doubles: number[] = [];
			for (const [key, value] of Object.entries(event.attributes).sort(([a], [b]) => a.localeCompare(b))) {
				if (typeof value === "number") doubles.push(value);
				else blobs.push(`${key}=${String(value)}`.slice(0, 256));
			}
			dataset.writeDataPoint({ indexes: [event.name.slice(0, 96)], blobs: blobs.slice(0, 20), doubles: doubles.slice(0, 20) });
			await ring.emit(event);
		},
		drain: ring.drain,
	};
}

// --------------------------------------------------------------- media helper --
export function createImagesDeliveryHelper(baseUrl: string): MediaDeliveryHelper {
	const base = baseUrl.replace(/\/+$/, "");
	return {
		kind: "cloudflare-images",
		url(src, options = {}) {
			const parts = [`format=${options.format ?? "auto"}`, ...(options.width ? [`width=${Math.round(options.width)}`] : []), ...(options.quality ? [`quality=${Math.round(options.quality)}`] : [])];
			const source = src.startsWith("http") ? src : src.replace(/^\/+/, "");
			return `${base}/cdn-cgi/image/${parts.join(",")}/${source}`;
		},
	};
}

// -------------------------------------------------------------------- registry --
export interface AdapterRegistryDeps {
	driver: SqlDriver;
	repo: SektorRepository;
	overrides?: Partial<SektorAdapterRegistry> | undefined;
	browserLauncher?: BrowserLauncher | undefined;
	now?: () => number;
}

export interface ResolvedAdapters {
	registry: SektorAdapterRegistry;
	status: AdapterStatus[];
}

export function createAdapterRegistry(env: Readonly<Record<string, unknown>>, deps: AdapterRegistryDeps): ResolvedAdapters {
	const status = new Map<AdapterSeam, AdapterStatus>();
	const mark = (seam: AdapterSeam, mode: "free" | "paid", kind: string, binding: string | null) => status.set(seam, { seam, mode, kind, binding });

	const coordinator = env.SEKTOR_COORDINATOR;
	const lock = isDurableObjectNamespace(coordinator) ? createCoordinatorLockAdapter(coordinator) : createSqlLockAdapter(deps.driver, deps.now);
	mark("lock", isDurableObjectNamespace(coordinator) ? "paid" : "free", lock.kind, isDurableObjectNamespace(coordinator) ? "SEKTOR_COORDINATOR" : null);

	const fts = createFtsMemoryAdapter(deps.repo);
	const vectorPaid = hasMethods(env.SEKTOR_VECTORIZE, "upsert", "query") && hasMethods(env.AI, "run");
	const vectorMemory = vectorPaid ? createVectorizeMemoryAdapter(env.SEKTOR_VECTORIZE as VectorizeLike, env.AI as AiLike, fts) : fts;
	mark("vectorMemory", vectorPaid ? "paid" : "free", vectorMemory.kind, vectorPaid ? "SEKTOR_VECTORIZE+AI" : null);

	const browserPaid = env.BROWSER !== undefined && env.BROWSER !== null && typeof env.BROWSER === "object";
	const visualOracle = browserPaid ? createBrowserRenderingOracle(env.BROWSER, deps.browserLauncher) : cliOracleAdapter;
	mark("visualOracle", browserPaid ? "paid" : "free", visualOracle.kind, browserPaid ? "BROWSER" : null);

	const workflowPaid = hasMethods(env.SEKTOR_WORKFLOW, "create", "get");
	const workflow = workflowPaid ? createCloudflareWorkflowAdapter(env.SEKTOR_WORKFLOW as WorkflowBindingLike) : inlineWorkflowAdapter;
	mark("workflow", workflowPaid ? "paid" : "free", workflow.kind, workflowPaid ? "SEKTOR_WORKFLOW" : null);

	const analyticsPaid = hasMethods(env.SEKTOR_ANALYTICS, "writeDataPoint");
	const telemetry = analyticsPaid ? createAnalyticsEngineSink(env.SEKTOR_ANALYTICS as AnalyticsEngineLike) : createD1TelemetrySink();
	mark("telemetry", analyticsPaid ? "paid" : "free", telemetry.kind, analyticsPaid ? "SEKTOR_ANALYTICS" : null);

	const images = typeof env.CF_IMAGES_DELIVERY_URL === "string" && /^https:\/\//.test(env.CF_IMAGES_DELIVERY_URL) ? createImagesDeliveryHelper(env.CF_IMAGES_DELIVERY_URL) : undefined;

	const registry: SektorAdapterRegistry = { lock, vectorMemory, visualOracle, workflow, telemetry, ...(images ? { mediaDelivery: images } : {}), ...deps.overrides };
	// Explicit overrides (Pass 1 `adapters` option) win; report what is actually wired.
	for (const seam of ADAPTER_SEAMS) {
		const override = deps.overrides?.[seam];
		if (override) mark(seam, status.get(seam)?.mode ?? "free", override.kind, "override");
	}
	return { registry, status: ADAPTER_SEAMS.map((seam) => status.get(seam) as AdapterStatus) };
}
