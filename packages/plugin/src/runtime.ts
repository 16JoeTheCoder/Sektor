/**
 * EmDash native-plugin entrypoint (`entrypoint: "@sektor/plugin/runtime"`).
 * EmDash calls `createPlugin(options)`; the site config arrives via the
 * `virtual:sektor/site` module provided by the `sektor()` Astro integration.
 */
import type { ResolvedPlugin } from "emdash";
import site from "virtual:sektor/site";

import type { SektorDescriptorOptions } from "./constants.js";
import { createSektorPlugin } from "./plugin.js";
import { assertSiteConfig } from "./site-config.js";

export function createPlugin(options: SektorDescriptorOptions = {}): ResolvedPlugin {
	return createSektorPlugin({
		site: assertSiteConfig(site),
		...(options.kvBinding ? { kvBinding: options.kvBinding } : {}),
	});
}

export default createPlugin;
