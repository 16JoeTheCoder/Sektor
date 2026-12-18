/**
 * `sektor()` Astro integration: exposes the host site's config modules to the
 * plugin runtime (`virtual:sektor/site`) and the isolated admin bundle
 * (`virtual:sektor/admin`). Public visitor bundles never import either module.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

import type { AstroIntegration } from "astro";

export interface SektorIntegrationOptions {
	/** Server config module, relative to the project root. Default `src/sektor/site.ts`. */
	siteModule?: string;
	/** Admin config module, relative to the project root. Default `src/sektor/admin.ts`. */
	adminModule?: string;
}

const VIRTUAL_SITE = "virtual:sektor/site";
const VIRTUAL_ADMIN = "virtual:sektor/admin";

interface VitePluginLike {
	name: string;
	enforce?: "pre" | "post";
	resolveId(id: string): string | undefined;
	load(id: string): string | undefined;
}

export function sektorVitePlugin(root: string, options: SektorIntegrationOptions = {}): VitePluginLike {
	const sitePath = resolve(root, options.siteModule ?? "src/sektor/site.ts");
	const adminPath = resolve(root, options.adminModule ?? "src/sektor/admin.ts");
	for (const path of [sitePath, adminPath]) {
		if (!existsSync(path)) throw new Error(`[sektor] expected config module at ${path} (see @sektor/starter)`);
	}
	return {
		name: "sektor:virtual-modules",
		enforce: "pre",
		resolveId(id) {
			if (id === VIRTUAL_SITE) return `\0${VIRTUAL_SITE}`;
			if (id === VIRTUAL_ADMIN) return `\0${VIRTUAL_ADMIN}`;
			return undefined;
		},
		load(id) {
			if (id === `\0${VIRTUAL_SITE}`) return `export { default } from ${JSON.stringify(sitePath)};`;
			if (id === `\0${VIRTUAL_ADMIN}`) return `export { default } from ${JSON.stringify(adminPath)};`;
			return undefined;
		},
	};
}

export function sektor(options: SektorIntegrationOptions = {}): AstroIntegration {
	return {
		name: "@sektor/plugin",
		hooks: {
			"astro:config:setup": ({ config, updateConfig }) => {
				const root = fileURLToPath(config.root);
				updateConfig({
					vite: {
						plugins: [sektorVitePlugin(root, options)],
						ssr: { noExternal: ["@sektor/plugin", "@sektor/core"] },
						optimizeDeps: { exclude: ["@sektor/plugin"] },
					},
				});
			},
		},
	};
}
