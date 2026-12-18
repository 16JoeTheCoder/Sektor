/**
 * `node:sqlite` driver for the CLI and the integration suite. Never imported by the
 * Worker bundle (exposed only as the `@sektor/plugin/sql/node` subpath).
 */
import { DatabaseSync } from "node:sqlite";

import type { SqlDriver, SqlParam } from "./driver.js";

export interface NodeSqliteHandle {
	driver: SqlDriver;
	database: DatabaseSync;
	close(): void;
}

export function openNodeSqlite(path = ":memory:"): NodeSqliteHandle {
	const database = new DatabaseSync(path);
	database.exec("PRAGMA foreign_keys = ON;");
	const driver: SqlDriver = {
		kind: "node-sqlite",
		async all<T extends Record<string, unknown>>(sql: string, params: readonly SqlParam[] = []) {
			return database.prepare(sql).all(...params) as T[];
		},
		async run(sql, params = []) {
			const result = database.prepare(sql).run(...params);
			return { changes: Number(result.changes) };
		},
	};
	return {
		driver,
		database,
		close: () => database.close(),
	};
}
