/**
 * Pass 3 Live Agent Presence service.
 * Returns active section edit leases from `SektorSiteCoordinator` DO when bound,
 * or directly from `sektor_locks` in D1/SQLite on Cloudflare Workers Free.
 */
import type { PresenceLease } from "@sektor/core";

import type { SektorRepository } from "../db/repository.js";

interface LockRow extends Record<string, unknown> {
	key: string;
	token: string;
	expires_at: number;
}

interface CoordinatorBindingLike {
	idFromName(name: string): unknown;
	get(id: unknown): { fetch(request: Request): Promise<Response> };
}

function isCoordinatorBinding(value: unknown): value is CoordinatorBindingLike {
	return (
		value !== null &&
		typeof value === "object" &&
		typeof (value as CoordinatorBindingLike).idFromName === "function" &&
		typeof (value as CoordinatorBindingLike).get === "function"
	);
}

/**
 * Parse a Sektor lock key into `{ slug, sectionId, principal }`.
 * Recognizes:
 *  - `section:<slug>:<sectionId>` (with optional `|<principal>` embedded in token)
 *  - `page:<collection>/<slug>`
 *  - `<slug>#<sectionId>`
 */
export function parseLockToPresence(
	key: string,
	token: string,
	expiresAtMs: number,
	source: "do" | "d1",
): PresenceLease {
	let slug = "site";
	let sectionId = key;
	if (key.startsWith("section:")) {
		const parts = key.slice("section:".length).split(":");
		slug = parts[0] || "site";
		sectionId = parts.slice(1).join(":") || key;
	} else if (key.includes("#")) {
		const [left, right] = key.split("#");
		slug = left || "site";
		sectionId = right || key;
	} else if (key.startsWith("page:")) {
		const rest = key.slice("page:".length);
		// Handle both `page:<collection>:<slug>` (engine/service.ts) and `page:<collection>/<slug>`
		const parts = rest.includes(":") ? rest.split(":") : rest.split("/");
		slug = parts[parts.length - 1] || rest;
		sectionId = "*";
	}
	const principal = token.includes("|") ? (token.split("|")[0] || "agent") : `agent:${token.slice(0, 8)}`;
	return {
		sectionId,
		slug,
		principal,
		expiresAt: new Date(expiresAtMs).toISOString(),
		source,
	};
}

export async function listPresenceLeases(
	repo: SektorRepository,
	env: Readonly<Record<string, unknown>> = {},
	now: () => Date = () => new Date(),
): Promise<PresenceLease[]> {
	const at = now().getTime();
	const coordinator = env.SEKTOR_COORDINATOR;
	if (isCoordinatorBinding(coordinator)) {
		try {
			const stub = coordinator.get(coordinator.idFromName("site"));
			const res = await stub.fetch(new Request("https://coordinator.sektor/leases", { method: "GET" }));
			if (res.ok) {
				const body = (await res.json()) as { leases?: Array<{ key: string; token: string; expiresAt: number }> };
				if (Array.isArray(body.leases)) {
					return body.leases
						.filter((lease) => lease.expiresAt > at)
						.map((lease) => parseLockToPresence(lease.key, lease.token, lease.expiresAt, "do"));
				}
			}
		} catch {
			// Fall back to D1 sektor_locks if DO query fails
		}
	}

	await repo.init();
	const rows = await repo.driver.all<LockRow>(
		`SELECT key, token, expires_at FROM sektor_locks WHERE expires_at > ? ORDER BY expires_at DESC LIMIT 100`,
		[at],
	);
	return rows.map((row) => parseLockToPresence(row.key, row.token, Number(row.expires_at), "d1"));
}

/** Acquire a section presence lease directly in `sektor_locks` (Workers Free fallback & tests). */
export async function acquirePresenceLease(
	repo: SektorRepository,
	input: { slug: string; sectionId: string; principal: string; ttlMs?: number },
	now: () => Date = () => new Date(),
): Promise<{ key: string; token: string; expiresAt: number }> {
	await repo.init();
	const key = `section:${input.slug}:${input.sectionId}`;
	const token = `${input.principal}|${now().getTime().toString(36)}`;
	const expiresAt = now().getTime() + Math.min(Math.max(input.ttlMs ?? 30_000, 1_000), 300_000);
	await repo.driver.run(
		`INSERT INTO sektor_locks (key, token, expires_at) VALUES (?, ?, ?)
		 ON CONFLICT(key) DO UPDATE SET token = excluded.token, expires_at = excluded.expires_at`,
		[key, token, expiresAt],
	);
	return { key, token, expiresAt };
}

/** Release a section presence lease from `sektor_locks`. */
export async function releasePresenceLease(
	repo: SektorRepository,
	input: { slug: string; sectionId: string },
): Promise<void> {
	await repo.init();
	await repo.driver.run(`DELETE FROM sektor_locks WHERE key = ?`, [`section:${input.slug}:${input.sectionId}`]);
}
