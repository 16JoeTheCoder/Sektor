import { sektorEdgeMiddleware } from "@sektor/plugin/edge";

import site from "./sektor/site";

// Agents sending `Accept: text/markdown` / `application/json` receive clean typed-section
// output; `/llms.txt` and `/llms-full.txt` are served from D1; browsers get Astro SSR +
// APCA-validated `:root` theme overrides.
export const onRequest = sektorEdgeMiddleware({ site });
