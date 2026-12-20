# Sektor v2.1.0 (`v0.5`) Handoff

## 1. Metrics
- **Version:** `2.1.0` (`@astrojs/cloudflare@14.4.11`, `Astro 7`, `Hono 5`, `React 19`, `wrangler.jsonc` only)
- **Worker:** `463.7 KB` gzip; `0 KB` React/Recharts/Admin JS in public chunks
- **MCP `L0` brief:** `276 / 380` tok with `product-catalogue` + `lead-forms` installed (exact 5 tools)
- **PBKDF2:** `25,000` iters (`SEKTOR_PBKDF2_ITERS`), `32 ms` hash (`84 ms` login), transparent down-rehash

## 2. Boundaries, Sectors, Themes & Updater
- **Core vs. Site:** `sektor.core-files.json` + `.github/workflows/sektor-upgrade.yml` update `corePaths` only, preserving `siteOwnedPaths`.
- **Sectors (`registry/sectors.json`, 6 SHA-256 manifests):** Tier 1 Runtime (`/api/sectors/install/:slug`, `/api/public/sectors/:slug`, `loadPublicSector(env, slug)`) + Tier 2 Code (`lead-forms` submit with honeypot, rate limit, HTTPS/SSRF webhook guard, Inbox).
- **5 Admin Themes:** `slate-blue`, `obsidian-carbon`, `midnight-cobalt`, `architectural-vellum`, `crisp-paper` (`/api/settings/admin-theme`).
- **Settings -> Versions:** R2 backups + SHA-256 download, AES-GCM encrypted tokens (`SEKTOR_ENCRYPTION_KEY`), atomic D1 revert keeping active users/sessions.

## 3. Verification
- **Build:** `0` TS/Astro errors (124 files).
- **Gates 1–2 (`live-worker.smoke.mjs`):** `26/26` passed (RBAC, Sectors, SSRF, 5 themes, backup/upgrade/revert, CLI).
- **Gate 3 (`mcp-agent.smoke.mjs`):** `5/5` turns passed (`L0` 276 tok, guards, SKU, live SSR, `flight_rollback`).
- **Gates 4–5 (`visual-audit.mjs` + Critic):** 31 desktop/mobile/5-theme shots, `0` errors/overflow/scrollbars; 13 Critic fixes verified.

## 4. Deploy `sektor.josefyang.com`
```bash
corepack pnpm install
corepack pnpm -r build
corepack pnpm --filter @sektor/app exec wrangler login
corepack pnpm --filter @sektor/app exec wrangler deploy --domain sektor.josefyang.com
```
Claim owner at `/admin` right after deploy. For `kairosjakarta.com`, see `MERGE_GUIDE.md`.
