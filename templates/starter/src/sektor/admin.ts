/**
 * Admin-only Sektor config (exposed as `virtual:sektor/admin`). Eagerly loads the
 * React 19 Preview.tsx mirrors — this module is bundled ONLY into /_emdash/admin.
 */
import { parseThemeCss } from "@sektor/core";
import { createSectionRegistry, defineSektorAdmin } from "@sektor/plugin";

import { facts } from "../facts.schema";
import themeCss from "../styles/theme.css?raw";
import previewCss from "../styles/theme.css?inline";

export default defineSektorAdmin({
	registry: createSectionRegistry({
		schemas: import.meta.glob("../sections/*/schema.ts", { eager: true }),
		defaults: import.meta.glob("../sections/*/defaults.ts", { eager: true }),
		migrations: import.meta.glob("../sections/*/migrate.ts", { eager: true }),
		previews: import.meta.glob("../sections/*/Preview.tsx", { eager: true }),
	}),
	themeTokens: parseThemeCss(themeCss),
	factKeys: facts.keys,
	previewCss,
});
