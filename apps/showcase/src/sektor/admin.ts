/**
 * Admin-only Sektor config (`virtual:sektor/admin`) for `apps/showcase`.
 * Bundled ONLY into `/_emdash/admin` — never into public visitor chunks.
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
