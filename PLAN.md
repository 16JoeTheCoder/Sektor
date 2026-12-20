# Sektor v0.4.0 (Pass 4) — Zero-Drift Sync, Media Ingest & Cutover Plan

Run with `corepack pnpm`. Stack pins: `emdash@1.8.0`, `@emdash-cms/cloudflare@1.8.0`, `astro@7.5.2`, `@astrojs/cloudflare@14.4.11` (strictly 14.x), `images: passthrough`, `react@19.3.1`, `tailwindcss@4.3.5`, `zod@4.6.7`, `wrangler@4.175`, `wrangler.jsonc` only, 5-tool MCP ceiling (`sektor__*`), `L0 <= 420` tokens, beacon `<= 1,024 B` gz, dual license `MIT OR Apache-2.0`, GSAP isolated to `apps/showcase`.

## Phase 0 — Cold-Boot Verification, EmDash Media API Audit & Pure Contracts (`packages/core/src/pass4/`)
- [x] Cold-boot baseline verified (55/55 tests green, 0 typecheck errors across 6 packages)
- [x] Verified EmDash 1.8.0 Media API contract (`POST /_emdash/api/media` multipart `FormData`, `sha1:<hex>` dedupe, `GLOBAL_UPLOAD_ALLOWLIST`, `pluginContentCreate` / `pluginContentUpdate` rules)
- [x] `packages/core/src/pass4/media-ingest.ts`: `computeAssetHash`, `parseImageDimensions` (PNG/JPEG/WebP/GIF/AVIF/SVG pure TS, zero native deps), `rewriteMediaPathsInSections`, `detectStaticPublicImageRefs`, `detectMediaIdRefs`
- [x] `packages/core/src/pass4/sync-reconcile.ts`: `computeSyncPlan` (3-way + 2-way conflict detection, never silently overwrites)
- [x] `packages/core/src/pass4/adopt-parser.ts`: `extractStaticAstroPage` (conservative non-destructive `.astro` -> draft `Section[]` extractor)
- [x] Unit tests in `packages/core/tests/pass4.test.ts` (`35/35` core tests green)

## Phase 1 — `@sektor/cli` Zero-Drift Commands (`packages/cli/src/commands/`)
- [x] `sektor media ingest <dir>` (remote EmDash Media API + local `.data/uploads` offline mode, SHA-256 + EmDash `sha1:` dedupe, pure-TS dimensions, symlink containment, `--rewrite-public`, `--max-mb`, `--dry-run`, `--json`)
- [x] `sektor sync <push|pull>` (pages + `sektor_theme_state` against `seed/seed.json`, single-owner `.cms-brain/` delegation via `runBrainSync` + `facts.schema.ts` pre-validation, schema-aware `ec_pages` + `revisions`, conflict exit 1 unless `--force`, index + KV L0 refresh)
- [x] `sektor doctor` Anti-Bypass & Cutover Guardrails (lexical frontmatter DB-loader check, unindexed `public/` media check, `EMDASH_ENCRYPTION_KEY` format check on `--prod`/`--remote`, wildcard-safe `EMDASH_SITE_URL` passkey guard)
- [x] `sektor deploy --preflight [--remote] [--execute] [--json]` (offline CI-safe checks + build-before-migrations + optional remote secret check + ordered cutover commands)
- [x] `sektor adopt [--dir <path>] [--images-only] [--db <sqlitePath>] [--dry-run] [--json]`
- [x] CLI test suite in `packages/cli/tests/v04-sync.test.ts` (`7/7` CLI tests green)

## Phase 2 — `@sektor/plugin` Admin "Sync & Drift Repair" Panel (`/_emdash/admin` ONLY)
- [x] Dedicated module `packages/plugin/src/sync/drift.ts` & `remote.ts` (`auditFrontendBackendDrift`, `repairFrontendBackendDrift`, bounded sample arrays `<= 50`, liveData `/llms.txt` isolation, theme-first atomic remote apply)
- [x] Private EmDash-authenticated routes (`GET sync-drift`, `POST sync-drift/repair` fail-closed `role >= 40`, plus private `sync_snapshot`/`sync_apply`/`sync_media_index`; strictly 5 MCP tools)
- [x] Admin-only `packages/plugin/src/admin/SyncDriftCard.tsx` mounted in `MissionControlPage.tsx` (lazy-fetched on tab activation, zero public bundle leaks)
- [x] Plugin stateful tests in `packages/plugin/tests/pass4-drift.test.ts` (`30/30` plugin tests green)

## Phase 3 — Hardened `AGENTS.md`, `wrangler.jsonc` Cutover Polish & `0.4.0` Bump
- [x] Hard Anti-Drift Rules in `templates/starter/AGENTS.md` and `apps/showcase/AGENTS.md`
- [x] `apps/showcase/wrangler.jsonc`: `vars.EMDASH_SITE_URL: "https://sektor.josefyang.com"` + `EMDASH_ENCRYPTION_KEY` docs
- [x] Bumped all 6 workspace `package.json` + root + `SEKTOR_VERSION` to `0.4.0`
- [x] Updated root `README.md` CLI table

## Verification Gates & Harsh Critique Debate
- [x] Gate 1: `corepack pnpm -r typecheck` (`0` errors across 6/6 packages)
- [x] Gate 2: `corepack pnpm -r build` + GSAP isolation + zero native image deps + beacon `984 B` gz + `0` admin leaks
- [x] Gate 3: Dual CLI `validate` + `doctor` + `deploy --preflight` on `starter` & `showcase`
- [x] Gate 4: Local Playwright `sektor verify` (`100/100` on all 5 `apps/showcase` routes)
- [x] Gate 5: Live Workers smoke (`starter` `18/18`, `showcase` `23/23`)
- [x] Gate 6: All `72/72` unit/E2E tests passing
- [x] Gate 7: Benchmark determinism re-check (`−62.3%` cold start, `−57.4%` session)
- [x] Harsh critique agent (`Gemini Neon High`) 3-round adversarial debate → `SIGN_OFF: READY (ZERO BUGS)`
- [x] `PASS4_RELEASE_REPORT.md` (< 2,048 bytes)
