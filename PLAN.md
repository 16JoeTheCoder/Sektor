# Sektor Pass 2 — Build Checklist

Run with `corepack pnpm` (pnpm 10.34.10). Stack pins live in `PASS1_HANDOFF.md`; `@astrojs/cloudflare` stays on 14.x.

## Phase 0: audit + Pass 1 edge cases
- [x] Pass 1 green at the start (typecheck, 12 core tests, 8/8 pass1-e2e)
- [x] Live path proven: seeded SQLite copied into miniflare D1, `wrangler dev` on the built Worker
- [x] Tool names fixed: `sektor_site_brief` → `site_brief` (EmDash adds the prefix, so clients see `sektor__site_brief`)
- [x] `sektor_slug_index` O(1) lookups (read/patch/verify/edge/llms.txt) with lazy self-heal
- [x] Starter seed SEO (`excerpt` + `og_image` fields; Launch Score ≥ 95)
- [x] Brain tombstones (`sektor_brain_tombstones`, `.cms-brain/tombstones.json`) and delete propagation
- [x] Pass 2 contracts frozen in `packages/core/src/pass2/`

## Phase 1: core engines
- [x] `branch/merge.ts`: section-aware 3-way merge, HMAC preview tokens
- [x] `telemetry/causal.ts`: shadow dry-run, causal rollback plan, token savings
- [x] `sentinel/cluster.ts`: signature hash, clustering, RepairPacket ≤ 250 tokens
- [x] `bandits/thompson.ts`: mulberry32, Marsaglia-Tsang, allocation, sticky assignment
- [x] `oracle/report.ts`: VisualOracleReport ≤ 150 tokens, launch score

## Phase 2: plugin runtime
- [x] Schema v2 tables
- [x] Branch service + edge preview routing (403, noindex, X-Sektor-Branch)
- [x] Sentinel beacon (≤ 1,024 B gz), `/_sektor/telemetry` ingest, 404/500 trap, GitHub draft PR
- [x] Shadow dry-run, flight recorder, blast radius, `flight_rollback`
- [x] Bandits (SSR bucketing, cron loop, promote), operators (link drafts, 404 → 301 drafts)
- [x] Still exactly 5 MCP tools, extended through `action` / `mode` / `branch`
- [x] Five auto-detected paid adapters, free fallbacks, Cloudflare Images helper
- [x] Mission Control (5 tabs)

## Phase 3: CLI
- [x] `sektor verify` (Playwright desktop + mobile, baselines, ≤ 150-token report)
- [x] `sektor doctor` (static + live checks)

## Phase 4: benchmark
- [x] `apps/benchmark`: o200k_base, 26-tool naive CRUD vs Sektor 5-tool, `results/latest.json` + `REPORT.md`

## Gates
- [x] 1 typecheck · [x] 2 build/beacon/purity · [x] 3 validate + doctor · [x] 4 live smoke · [x] 5 verify oracle · [x] 6 benchmark · [x] 7 suites
- [x] `PASS2_HANDOFF.md` < 2 KB
