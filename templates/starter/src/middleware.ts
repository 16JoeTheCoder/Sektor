import { sektorEdgeMiddleware } from "@sektor/plugin/edge";

import site from "./sektor/site";

// Agents sending `Accept: text/markdown` / `application/json` get typed-section output;
// `/llms.txt` + `/llms-full.txt` are served here. Browsers fall through to Astro SSR.
export const onRequest = sektorEdgeMiddleware({ site });
