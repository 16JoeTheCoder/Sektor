# Sektor v0.4.0 — Pass 4 Release Report

## 1. Zero-Drift Sync, Media Ingest & Cutover

- **`sektor media ingest <dir>`:** Pure-TS dimensions (`PNG/JPEG/WebP/GIF/AVIF/SVG`), SHA-256 + EmDash `sha1:` dedupe, symlink containment, remote `POST /_emdash/api/media` + `.data/uploads` local modes, `sektor_media_index` sync, `--rewrite-public` (`seed.json`, `ec_pages`, `revisions`).
- **`sektor sync <push|pull>`:** Conflict-safe `computeSyncPlan` (exit `1` without `--force`), schema-aware `ec_pages`/`revisions`, single-owner `.cms-brain/` delegation (tombstones + `facts.schema.ts`), `sektor_slug_index`/`sektor_facts_refs` + KV `L0` invalidation.
- **`sektor doctor`:** Frontmatter static-page bypass check, unindexed `public/` media check, `EMDASH_SITE_URL` passkey lock, `EMDASH_ENCRYPTION_KEY` format check (`--prod`/`--remote`).
- **`sektor deploy --preflight` & `sektor adopt`:** CI-safe offline preflight + `--remote`/`--execute`; non-destructive `adopt` drafting `.sektor-adopt/draft-pages.json`.
- **`SyncDriftCard` (`/_emdash/admin` ONLY):** Lazy audit (`<= 50` samples) + fail-closed RBAC (`role >= 40`) `sync-drift/repair`.

## 2. Gate & Critique Tally (7/7 Green)

- **Tests:** `72/72` unit/E2E (`core` `35`, `plugin` `30`, `cli` `7`); `41/41` live Workers smoke (`starter` `18`, `showcase` `23`); `5/5` Playwright `sektor verify` **`100/100`** (`68–70` tok/route).
- **Ceilings:** `0` typecheck errors (`6/6` pkgs), `5/5` MCP tools, `L0 <= 420` tok, beacon `984 B` gz, `0` admin leaks, `MIT OR Apache-2.0` (`gsap` isolated to `apps/showcase`), `o200k_base` bench byte-identical (`−62.3%` cold start, `−57.4%` session).
- **Critique (`Gemini Neon High`, 3 rounds, 31 fixes):** **`SIGN_OFF: READY (ZERO BUGS)`**.

## 3. Cutover (`https://sektor.josefyang.com`)

```bash
cd apps/showcase
# Bind D1 database_id + KV id in wrangler.jsonc
npx emdash secrets generate
npx wrangler secret put EMDASH_ENCRYPTION_KEY
corepack pnpm --filter @sektor/showcase exec sektor deploy --preflight --execute
```
