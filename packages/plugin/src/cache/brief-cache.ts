/**
 * L0 brief cache. Layered: in-isolate LRU (always) -> durable store (Cloudflare KV
 * namespace when bound, otherwise EmDash's plugin-scoped `ctx.kv`, which is D1-backed).
 * Invalidation bumps a generation counter so every isolate drops stale capsules.
 */
import type { SiteBriefL0 } from "@sektor/core";

export interface CachedBrief {
	brief: SiteBriefL0;
	tokens: number;
	generation: number;
	compiledAt: string;
}

export interface DurableKv {
	readonly kind: string;
	get(key: string): Promise<string | null>;
	put(key: string, value: string): Promise<void>;
}

/** Structural subset of Cloudflare's `KVNamespace`. */
export interface KvNamespaceLike {
	get(key: string, type: "text"): Promise<string | null>;
	put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export function cloudflareKvStore(namespace: KvNamespaceLike, ttlSeconds = 86_400): DurableKv {
	return {
		kind: "cloudflare-kv",
		get: (key) => namespace.get(key, "text"),
		put: (key, value) => namespace.put(key, value, { expirationTtl: ttlSeconds }),
	};
}

/** Adapter over EmDash `ctx.kv` (KVAccess). */
export function pluginKvStore(kv: { get<T>(key: string): Promise<T | null>; set(key: string, value: unknown): Promise<void> }): DurableKv {
	return {
		kind: "emdash-kv",
		async get(key) {
			const value = await kv.get<string>(`cache:${key}`);
			return typeof value === "string" ? value : null;
		},
		put: (key, value) => kv.set(`cache:${key}`, value),
	};
}

export class MemoryLru<V> {
	private readonly map = new Map<string, V>();
	constructor(private readonly capacity = 32) {}
	get(key: string): V | undefined {
		const value = this.map.get(key);
		if (value !== undefined) {
			this.map.delete(key);
			this.map.set(key, value);
		}
		return value;
	}
	set(key: string, value: V): void {
		this.map.delete(key);
		this.map.set(key, value);
		while (this.map.size > this.capacity) {
			const oldest = this.map.keys().next().value;
			if (oldest === undefined) break;
			this.map.delete(oldest);
		}
	}
	clear(): void {
		this.map.clear();
	}
}

const GENERATION_KEY = "sektor:brief:generation";
const BRIEF_KEY = (generation: number) => `sektor:brief:l0:${generation}`;

export class BriefCache {
	private readonly memory = new MemoryLru<CachedBrief>(8);

	constructor(private readonly store: DurableKv | undefined) {}

	get storeKind(): string {
		return this.store?.kind ?? "memory";
	}

	private async generation(): Promise<number> {
		if (!this.store) return 0;
		const raw = await this.store.get(GENERATION_KEY);
		const parsed = raw === null ? 0 : Number(raw);
		return Number.isFinite(parsed) ? parsed : 0;
	}

	async get(): Promise<CachedBrief | undefined> {
		const generation = await this.generation();
		const local = this.memory.get(BRIEF_KEY(generation));
		if (local) return local;
		if (!this.store) return undefined;
		const raw = await this.store.get(BRIEF_KEY(generation));
		if (raw === null) return undefined;
		const cached = JSON.parse(raw) as CachedBrief;
		if (cached.generation !== generation) return undefined;
		this.memory.set(BRIEF_KEY(generation), cached);
		return cached;
	}

	async set(entry: Omit<CachedBrief, "generation">): Promise<CachedBrief> {
		const generation = await this.generation();
		const cached: CachedBrief = { ...entry, generation };
		this.memory.set(BRIEF_KEY(generation), cached);
		if (this.store) await this.store.put(BRIEF_KEY(generation), JSON.stringify(cached));
		return cached;
	}

	/** Invalidate on content, fact, media or blueprint mutations. */
	async invalidate(): Promise<void> {
		this.memory.clear();
		if (!this.store) return;
		const next = (await this.generation()) + 1;
		await this.store.put(GENERATION_KEY, String(next));
	}
}
