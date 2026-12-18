/**
 * `SektorSiteCoordinator` — the paid `lock` seam (bind as `SEKTOR_COORDINATOR`).
 * One Durable Object per site serialises every request (input gates), which makes TTL
 * section leases and session blast-radius budgets atomic, and hosts a WebSocket hub that
 * broadcasts live agent cursors (`{ principal, sectionId, op }`) to Mission Control.
 * Plain class (no `cloudflare:workers` import) so it also loads in Node for tests.
 */
import type { BlastRadiusDecision, BlastRadiusLimits, BlastRadiusReservation, LockAdapter, LockLease } from "@sektor/core";

export interface DurableStorageLike {
	get<T>(key: string): Promise<T | undefined>;
	put(key: string, value: unknown): Promise<void>;
	delete(key: string): Promise<boolean>;
}

export interface WebSocketLike {
	send(message: string): void;
	accept?(): void;
	addEventListener?(type: string, listener: (event: { data?: unknown }) => void): void;
}

export interface DurableStateLike {
	storage: DurableStorageLike;
	acceptWebSocket?(socket: WebSocketLike, tags?: string[]): void;
	getWebSockets?(tag?: string): WebSocketLike[];
}

interface LeaseRecord {
	token: string;
	expiresAt: number;
}

interface BudgetRecord {
	pages: string[];
	bytes: number;
}

export interface CursorEvent {
	principal: string;
	sectionId: string;
	op: string;
	at?: string;
}

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function randomToken(): string {
	const bytes = new Uint8Array(12);
	crypto.getRandomValues(bytes);
	return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export class SektorSiteCoordinator {
	private readonly sockets = new Set<WebSocketLike>();
	private readonly activeLeases = new Map<string, LeaseRecord>();

	constructor(
		private readonly state: DurableStateLike,
		_env?: unknown,
		private readonly now: () => number = Date.now,
	) {}

	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname === "/ws") return this.upgrade(request);
		if (url.pathname === "/leases" && request.method === "GET") return json({ ok: true, leases: await this.listLeases() });
		if (request.method !== "POST") return json({ ok: false, code: "METHOD_NOT_ALLOWED" }, 405);
		const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
		if (!body) return json({ ok: false, code: "BAD_REQUEST" }, 400);
		switch (url.pathname) {
			case "/lease/acquire":
				return json(await this.acquire(String(body.key ?? ""), Number(body.ttlMs ?? 0)));
			case "/lease/release":
				return json(await this.release(String(body.key ?? ""), String(body.token ?? "")));
			case "/budget/reserve":
				return json(await this.reserve(body.reservation as BlastRadiusReservation, body.limits as BlastRadiusLimits));
			case "/cursor":
				return json(this.broadcast({ principal: String(body.principal ?? "agent"), sectionId: String(body.sectionId ?? ""), op: String(body.op ?? "edit") }));
			default:
				return json({ ok: false, code: "NOT_FOUND" }, 404);
		}
	}

	async acquire(key: string, ttlMs: number): Promise<{ ok: true; token: string; expiresAt: number } | { ok: false }> {
		if (!key || !(ttlMs > 0)) return { ok: false };
		const at = this.now();
		const current = await this.state.storage.get<LeaseRecord>(`lease:${key}`);
		if (current && current.expiresAt > at) return { ok: false };
		const lease = { token: randomToken(), expiresAt: at + Math.min(ttlMs, 300_000) };
		await this.state.storage.put(`lease:${key}`, lease);
		this.activeLeases.set(key, lease);
		const index = (await this.state.storage.get<string[]>("lease_index")) ?? [];
		if (!index.includes(key)) await this.state.storage.put("lease_index", [...index, key]);
		return { ok: true, ...lease };
	}

	async release(key: string, token: string): Promise<{ ok: boolean }> {
		const current = await this.state.storage.get<LeaseRecord>(`lease:${key}`);
		if (!current || current.token !== token) return { ok: false };
		await this.state.storage.delete(`lease:${key}`);
		this.activeLeases.delete(key);
		const index = (await this.state.storage.get<string[]>("lease_index")) ?? [];
		if (index.includes(key)) await this.state.storage.put("lease_index", index.filter((k) => k !== key));
		return { ok: true };
	}

	async listLeases(): Promise<Array<{ key: string; token: string; expiresAt: number }>> {
		const at = this.now();
		const index = (await this.state.storage.get<string[]>("lease_index")) ?? [];
		const allKeys = new Set<string>([...index, ...this.activeLeases.keys()]);
		const liveKeys: string[] = [];
		const out: Array<{ key: string; token: string; expiresAt: number }> = [];
		for (const key of allKeys) {
			const lease = this.activeLeases.get(key) ?? (await this.state.storage.get<LeaseRecord>(`lease:${key}`));
			if (lease && lease.expiresAt > at) {
				this.activeLeases.set(key, lease);
				liveKeys.push(key);
				out.push({ key, token: lease.token, expiresAt: lease.expiresAt });
			} else {
				this.activeLeases.delete(key);
				await this.state.storage.delete(`lease:${key}`);
			}
		}
		if (liveKeys.length !== index.length) {
			await this.state.storage.put("lease_index", liveKeys);
		}
		return out;
	}

	async reserve(reservation: BlastRadiusReservation, limits: BlastRadiusLimits): Promise<BlastRadiusDecision> {
		const key = `budget:${reservation.sessionId}`;
		const budget = (await this.state.storage.get<BudgetRecord>(key)) ?? { pages: [], bytes: 0 };
		const pages = new Set(budget.pages);
		const nextPages = new Set(pages).add(reservation.targetRef);
		const nextBytes = budget.bytes + Math.max(0, Math.round(reservation.bytes));
		if (nextPages.size > limits.maxPagesPerSession) return { ok: false, reason: "pages", pagesUsed: pages.size, bytesUsed: budget.bytes, limits };
		if (nextBytes > limits.maxBytesPerSession) return { ok: false, reason: "bytes", pagesUsed: pages.size, bytesUsed: budget.bytes, limits };
		await this.state.storage.put(key, { pages: [...nextPages].sort(), bytes: nextBytes });
		return { ok: true, pagesUsed: nextPages.size, bytesUsed: nextBytes };
	}

	broadcast(cursor: CursorEvent): { ok: true; delivered: number } {
		const message = JSON.stringify({ type: "cursor", ...cursor, at: cursor.at ?? new Date(this.now()).toISOString() });
		const sockets = this.state.getWebSockets ? this.state.getWebSockets() : [...this.sockets];
		let delivered = 0;
		for (const socket of sockets) {
			try {
				socket.send(message);
				delivered++;
			} catch {
				this.sockets.delete(socket);
			}
		}
		return { ok: true, delivered };
	}

	private upgrade(request: Request): Response {
		const Pair = (globalThis as { WebSocketPair?: new () => Record<0 | 1, WebSocketLike> }).WebSocketPair;
		if (request.headers.get("upgrade") !== "websocket" || !Pair) return json({ ok: false, code: "UPGRADE_REQUIRED" }, 426);
		const pair = new Pair();
		const client = pair[0];
		const server = pair[1];
		if (this.state.acceptWebSocket) this.state.acceptWebSocket(server, ["cursors"]);
		else {
			server.accept?.();
			this.sockets.add(server);
		}
		return new Response(null, { status: 101, webSocket: client } as ResponseInit & { webSocket: unknown });
	}
}

export interface DurableObjectNamespaceLike {
	idFromName(name: string): unknown;
	get(id: unknown): { fetch(input: string, init?: { method?: string; body?: string; headers?: Record<string, string> }): Promise<Response> };
}

export function isDurableObjectNamespace(value: unknown): value is DurableObjectNamespaceLike {
	return value !== null && typeof value === "object" && typeof (value as DurableObjectNamespaceLike).idFromName === "function" && typeof (value as DurableObjectNamespaceLike).get === "function";
}

/** Client for the coordinator DO implementing the `lock` seam (+ cursor broadcast). */
export function createCoordinatorLockAdapter(namespace: DurableObjectNamespaceLike, siteKey = "site"): LockAdapter & { broadcastCursor(cursor: CursorEvent): Promise<number> } {
	const stub = () => namespace.get(namespace.idFromName(siteKey));
	const call = async <T>(path: string, body: unknown): Promise<T> => {
		const response = await stub().fetch(`https://sektor-coordinator${path}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
		if (!response.ok) throw new Error(`SektorSiteCoordinator ${path} failed: HTTP ${response.status}`);
		return (await response.json()) as T;
	};
	return {
		kind: "durable-object",
		async acquire(key: string, ttlMs: number): Promise<LockLease | null> {
			const result = await call<{ ok: boolean; token?: string; expiresAt?: number }>("/lease/acquire", { key, ttlMs });
			if (!result.ok || !result.token) return null;
			const token = result.token;
			return {
				key,
				token,
				expiresAt: result.expiresAt ?? Date.now() + ttlMs,
				release: async () => {
					await call("/lease/release", { key, token });
				},
			};
		},
		reserveBlastRadius: (reservation, limits) => call<BlastRadiusDecision>("/budget/reserve", { reservation, limits }),
		async broadcastCursor(cursor) {
			return (await call<{ delivered: number }>("/cursor", cursor)).delivered;
		},
	};
}
