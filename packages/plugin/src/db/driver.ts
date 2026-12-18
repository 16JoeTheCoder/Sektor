/**
 * Minimal SQL driver contract shared by Cloudflare D1, EmDash's own Kysely handle
 * (`getDb()` from `emdash/runtime`, which is D1 on Workers and SQLite in local dev)
 * and Node's built-in `node:sqlite` (CLI + tests). Only portable SQLite syntax is used.
 */
import { CompiledQuery, type Kysely } from "kysely";

export type SqlParam = string | number | null;

export interface SqlRunResult {
	changes: number;
}

export interface SqlDriver {
	readonly kind: "d1" | "kysely" | "node-sqlite";
	all<T extends Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): Promise<T[]>;
	run(sql: string, params?: readonly SqlParam[]): Promise<SqlRunResult>;
}

/** Structural subset of Cloudflare's `D1Database` (avoids global workers-types pollution). */
export interface D1DatabaseLike {
	prepare(query: string): {
		bind(...values: unknown[]): {
			all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
			run(): Promise<{ meta: { changes?: number } }>;
		};
	};
}

export function createD1Driver(database: D1DatabaseLike): SqlDriver {
	return {
		kind: "d1",
		async all<T extends Record<string, unknown>>(sql: string, params: readonly SqlParam[] = []) {
			const result = await database.prepare(sql).bind(...params).all<T>();
			return result.results;
		},
		async run(sql, params = []) {
			const result = await database.prepare(sql).bind(...params).run();
			return { changes: result.meta.changes ?? 0 };
		},
	};
}

/** Wrap any Kysely instance (EmDash's `getDb()`) without depending on its schema typing. */
export function createKyselyDriver<DB>(db: Kysely<DB>): SqlDriver {
	return {
		kind: "kysely",
		async all<T extends Record<string, unknown>>(sql: string, params: readonly SqlParam[] = []) {
			const result = await db.executeQuery<T>(CompiledQuery.raw(sql, [...params]));
			return [...result.rows];
		},
		async run(sql, params = []) {
			const result = await db.executeQuery(CompiledQuery.raw(sql, [...params]));
			return { changes: Number(result.numAffectedRows ?? 0n) };
		},
	};
}
