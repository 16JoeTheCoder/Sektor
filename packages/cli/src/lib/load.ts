/** Load a site's TypeScript modules (schema.ts, defaults.ts, …) from Node via tsx. */
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { tsImport } from "tsx/esm/api";

export async function importTs(absolutePath: string): Promise<Record<string, unknown>> {
	if (!existsSync(absolutePath)) throw new Error(`Module not found: ${absolutePath}`);
	const module: unknown = await tsImport(pathToFileURL(absolutePath).href, import.meta.url);
	if (module === null || typeof module !== "object") throw new Error(`Module ${absolutePath} did not evaluate to a namespace`);
	return module as Record<string, unknown>;
}
