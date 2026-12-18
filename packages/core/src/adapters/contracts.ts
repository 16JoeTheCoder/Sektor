/**
 * Pass 2 extension seams. Every adapter has a zero-cost free-tier default so Pass 1
 * boots on Workers Free + D1 + KV + R2 + Cron. Paid adapters (Durable Object locks,
 * Vectorize, Browser Rendering, Workflows, Analytics sinks) implement the same
 * interfaces and are swapped in via `SektorAdapterRegistry` without touching core.
 */
import type { BlastRadiusDecision, BlastRadiusLimits, BlastRadiusReservation, VisualOracleReport } from "../pass2/contracts.js";

export interface LockLease {
	readonly key: string;
	readonly token: string;
	readonly expiresAt: number;
	release(): Promise<void>;
}

export interface LockAdapter {
	readonly kind: string;
	/** Acquire an exclusive lease or return `null` when another holder owns it. */
	acquire(key: string, ttlMs: number): Promise<LockLease | null>;
	/**
	 * Pass 2: atomically reserve session blast radius (distinct pages + bytes) for one
	 * committed write. Free tier: D1 counter table; paid: Durable Object.
	 */
	reserveBlastRadius?(reservation: BlastRadiusReservation, limits: BlastRadiusLimits): Promise<BlastRadiusDecision>;
}

export interface VectorMatch {
	id: string;
	score: number;
	metadata: Readonly<Record<string, string | number | boolean>>;
}

export interface VectorMemoryAdapter {
	readonly kind: string;
	readonly enabled: boolean;
	upsert(items: ReadonlyArray<{ id: string; text: string; metadata: Record<string, string | number | boolean> }>): Promise<number>;
	query(text: string, options: { topK: number; filter?: Record<string, string> }): Promise<VectorMatch[]>;
}

export interface VisualDiffResult {
	supported: boolean;
	mismatchRatio: number | null;
	note: string;
}

export interface VisualOracleAdapter {
	readonly kind: string;
	readonly enabled: boolean;
	compare(input: { url: string; baselineRef: string; viewport: { width: number; height: number } }): Promise<VisualDiffResult>;
	/** Pass 2: render a route at desktop + mobile and return a <= 150-token report (paid adapters). */
	audit?(input: { url: string; route: string }): Promise<VisualOracleReport>;
}

export interface WorkflowRun {
	id: string;
	status: "completed" | "queued" | "failed";
	output?: unknown;
}

export interface WorkflowAdapter {
	readonly kind: string;
	/** Run a named step function. The free-tier adapter runs it inline. */
	run<T>(name: string, step: () => Promise<T>): Promise<WorkflowRun & { output?: T }>;
	/** Pass 2: start a durable workflow instance (Cloudflare Workflows). */
	trigger?(name: string, params: Record<string, string | number | boolean>): Promise<WorkflowRun>;
	/** Pass 2: look up a durable workflow instance. */
	status?(id: string): Promise<WorkflowRun>;
}

export interface TelemetryEvent {
	name: string;
	at: string;
	attributes: Readonly<Record<string, string | number | boolean>>;
}

export interface TelemetrySinkAdapter {
	readonly kind: string;
	emit(event: TelemetryEvent): Promise<void>;
	/** Drain buffered events (free-tier sink keeps a bounded ring buffer). */
	drain(): TelemetryEvent[];
}

/** Optional Cloudflare Images delivery helper (not a seam; never required). */
export interface MediaDeliveryHelper {
	readonly kind: string;
	url(src: string, options?: { width?: number; quality?: number; format?: "auto" | "webp" | "avif" }): string;
}

export interface SektorAdapterRegistry {
	lock: LockAdapter;
	vectorMemory: VectorMemoryAdapter;
	visualOracle: VisualOracleAdapter;
	workflow: WorkflowAdapter;
	telemetry: TelemetrySinkAdapter;
	mediaDelivery?: MediaDeliveryHelper | undefined;
}

/** In-isolate lock: correct for single-isolate dev; D1 lock lives in @sektor/plugin. */
export function createInMemoryLockAdapter(now: () => number = Date.now): LockAdapter {
	const leases = new Map<string, { token: string; expiresAt: number }>();
	return {
		kind: "memory",
		async acquire(key, ttlMs) {
			const current = leases.get(key);
			const at = now();
			if (current && current.expiresAt > at) return null;
			const token = `${at.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
			const expiresAt = at + ttlMs;
			leases.set(key, { token, expiresAt });
			return {
				key,
				token,
				expiresAt,
				async release() {
					if (leases.get(key)?.token === token) leases.delete(key);
				},
			};
		},
	};
}

export const noopVectorMemoryAdapter: VectorMemoryAdapter = {
	kind: "noop",
	enabled: false,
	async upsert() {
		return 0;
	},
	async query() {
		return [];
	},
};

export const noopVisualOracleAdapter: VisualOracleAdapter = {
	kind: "noop",
	enabled: false,
	async compare() {
		return { supported: false, mismatchRatio: null, note: "Visual oracle requires a Pass 2 adapter (Browser Rendering)." };
	},
};

export const inlineWorkflowAdapter: WorkflowAdapter = {
	kind: "inline",
	async run(name, step) {
		const output = await step();
		return { id: `inline:${name}`, status: "completed", output };
	},
};

export function createRingBufferTelemetrySink(capacity = 200): TelemetrySinkAdapter {
	const buffer: TelemetryEvent[] = [];
	return {
		kind: "ring-buffer",
		async emit(event) {
			buffer.push(event);
			if (buffer.length > capacity) buffer.splice(0, buffer.length - capacity);
		},
		drain() {
			return buffer.splice(0, buffer.length);
		},
	};
}

export function createDefaultAdapterRegistry(overrides: Partial<SektorAdapterRegistry> = {}): SektorAdapterRegistry {
	return {
		lock: overrides.lock ?? createInMemoryLockAdapter(),
		vectorMemory: overrides.vectorMemory ?? noopVectorMemoryAdapter,
		visualOracle: overrides.visualOracle ?? noopVisualOracleAdapter,
		workflow: overrides.workflow ?? inlineWorkflowAdapter,
		telemetry: overrides.telemetry ?? createRingBufferTelemetrySink(),
	};
}
