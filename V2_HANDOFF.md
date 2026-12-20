# Sektor v2.0 handoff

**Architecture.** One TypeScript Worker (421 KB gzip): Hono for API, MCP and media; Astro 7 SSR; React 19 admin. `@astrojs/cloudflare` 14.4.11, `wrangler.jsonc` only. Site brief: 200 of 380 tokens. Public pages load no admin, React or Recharts code (tested).

**Modules.** `dashboard`, `pages`, `media`, `blog`, `settings`, `agents`. Custom: `POST /api/modules {slug,label,icon,fields[]}` (`sektor_modules`), then CRUD at `/api/modules/:slug/records` (`sektor_module_records`), validated by `fields`.

**MCP** (`POST /mcp`). `site_brief`, `cms_read`, `cms_patch`, `cms_verify`, `cms_memory`. Token scopes: `mcp:tools:sektor` for MCP, `admin:write` for REST.

**Verified locally, not deployed.** Typecheck 0 errors, build clean, 23/23 live checks, Playwright on all 6 modules plus a custom one at desktop and mobile: 0 console errors, 0 overflow. Critic fixes: mobile overflow, contrast matrix, chart colors, raw ids, clipped JSON and text.

**Deploy `sektor.josefyang.com`**
```bash
corepack pnpm install
corepack pnpm -r build
corepack pnpm --filter @sektor/app exec wrangler login
corepack pnpm --filter @sektor/app exec wrangler deploy --domain sektor.josefyang.com
```
The old `sektor-showcase` Worker holds that domain; accept the takeover prompt. Create the owner at `/admin` at once: the first visitor can claim it. Sign-in hashing may pass the Free 10 ms CPU limit; if it fails, lower `SEKTOR_PBKDF2_ITERS` (minimum 10000) before creating the owner.

**PT Kairos**
1. Copy the repo; set Worker, D1 and R2 names in `wrangler.jsonc`.
2. Edit site, facts, sections and pages in `sektor.schema.json`; run `sektor validate`.
3. Deploy, set the theme, register `catalogue` (sku, name, price, image, inStock), then `sektor media ingest`.
