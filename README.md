# Sektor

[![License: MIT OR Apache-2.0](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-0B43C6.svg)](./LICENSE-MIT)
[![Version](https://img.shields.io/badge/version-0.4.0-0B1220.svg)](./PASS4_RELEASE_REPORT.md)
[![Cloudflare Workers Free](https://img.shields.io/badge/cloudflare-Workers%20Free%20%240%2Fmo-0369A1.svg)](#cloudflare-free-vs-paid-adapters)

**Sektor** is a memory-first, agent-native CMS built as a native [EmDash](https://emdashcms.com) plugin for **Cloudflare Workers Free** (Astro 7.5 + D1 + KV + R2 + Cron Triggers).

It replaces verbose CRUD tool dumps with a **5-tool MCP gateway**, **310-token L0 orientation**, **APCA-W3 contrast enforcement**, **D1 copy-on-write branching**, a **984 B gzipped Edge Sentinel beacon**, and an **editorial Review Inbox with a Visual Before/After Diff Slider**.

Live showcase & BYO control plane: **[sektor.josefyang.com](https://sektor.josefyang.com)**

---

## Verified `o200k_base` Benchmark (`apps/benchmark/results/latest.json`)

Deterministic 5-step editorial session against a real SQLite EmDash host comparing a terse 26-tool CRUD baseline against Sektor's 5-tool MCP gateway:

| Metric | Naive 26-Tool CRUD | Sektor 5-Tool MCP | Delta |
|---|---:|---:|---:|
| Registered MCP tools | 26 | **5** | −80.8% |
| `tools/list` schema overhead / turn | 1,255 tok | **952 tok** | −24.1% |
| Cold-start orient + first edit | 10,373 tok | **3,913 tok** | **−62.3%** |
| Full 5-step session total | 33,177 tok | **14,120 tok** | **−57.4%** |
| Total MCP round trips | 18 | **11** | −38.9% |
| Injected pre-publish defects caught | 0 / 2 | **2 / 2** | 0 shipped |

Reproduce locally:
```bash
corepack pnpm --filter @sektor/benchmark run bench
```

---

## Exact 5-Tool MCP Gateway (`mcp:tools:sektor`)

| Exposed Tool | Purpose |
|---|---|
| `sektor__site_brief` | Call first. `<= 420`-token L0 capsule (310 base / 359 with repair alerts): routes, token keys, section catalog, facts, branches, and repair packets. |
| `sektor__cms_read` | Progressive L1 outline + `_rev` (with on-demand `schemas[]`), L2 single section, L3 with memory + facts, media, or branch overlays. |
| `sektor__cms_patch` | Atomic validated draft write (`patch` RFC 6902, `restyle` APCA-guarded tokens, `reorder`, `blueprint`, `batch`, shadow `dryRun`, D1 `branch`). |
| `sektor__cms_verify` | Deterministic 7-check Policy Gate (`audit`, `preview_diff`, gated `publish`, `visual_audit`) with `0..100` Launch Score. |
| `sektor__cms_memory` | Persistent decisions/playbooks/facts cascade, D1 branches, Sentinel repair packets, Thompson Sampling bandits, causal `flight_rollback`, and operators. |

---

## Editorial UX (`/_emdash/admin` ONLY)

- **Unified Review Inbox:** Aggregates pending agent drafts, D1 branches, Sentinel repair packets, bandit promotions, and operator proposals with plain-English `formatHumanDiff()` summaries and 1-click **Approve & Ship** or **Reject & Causal Rollback**.
- **Visual Before / After Diff Viewer:** Side-by-side and interactive Split Slider at Desktop (`1280px`) and Mobile (`375px`) using isolated `Preview.tsx` mirrors.
- **APCA-Enforced Theme Studio:** 4 curated presets (`architectural-vellum`, `drafting-mono`, `cobalt-blueprint`, `slate-console`), live APCA `Lc` gauge blocking low-contrast saves, and automatic SSR `:root` CSS override injection.
- **Live Agent Presence Badges:** Real-time section leases surfaced in `SectionComposer` from `SektorSiteCoordinator` Durable Object atomic leases (with `/ws` cursor hub) or 5s D1 `sektor_locks` polling on Workers Free.
- **Sync & Drift Repair (`SyncDriftCard`):** Lazy-loaded admin audit for unindexed slugs, unregistered `public/` images, broken media IDs, and stale fact bindings with 1-click index repair and KV `L0` invalidation.
- **1-Click Connect Agent Wizard:** Ready-to-paste MCP configs for Claude Code, Antigravity, Codex, and OpenCode.

---

## Quickstart (`corepack pnpm`)

```bash
git clone https://github.com/16JoeTheCoder/Sektor
cd Sektor
corepack pnpm install

# Run full workspace typecheck, build, and tests
corepack pnpm -r typecheck
corepack pnpm -r build
corepack pnpm -r test

# Validate section contracts, APCA tokens, island budgets & Playwright visual oracle
corepack pnpm --filter @sektor/starter exec sektor validate --json
corepack pnpm --filter @sektor/starter exec sektor doctor --json
corepack pnpm --filter @sektor/starter exec sektor verify --routes /,/pricing --json

# Run the flagship showcase locally
corepack pnpm --filter @sektor/showcase run dev
```

### Zero-Drift CLI Commands (`@sektor/cli`)

| Command | Purpose |
|---|---|
| `sektor media ingest <dir> [--rewrite-public] [--db \| --url]` | Pure-TS image dimension extraction, SHA-256 deduplication, EmDash Media + `sektor_media_index` registration, and safe `/images/*` & `/assets/*` path rewriting. |
| `sektor sync <push\|pull> [--db \| --url] [--dry-run] [--force]` | Conflict-safe reconciliation of pages, `sektor_facts`, and `sektor_theme_state` against `seed/seed.json` (+ `.cms-brain/` tombstones via `brain sync`). |
| `sektor doctor [--prod] [--remote] [--url]` | Verifies `@astrojs/cloudflare@14.x`, `wrangler.jsonc`, section parity, smart static-page bypass checks, unindexed `public/` media, `EMDASH_SITE_URL` passkey lock, and `EMDASH_ENCRYPTION_KEY`. |
| `sektor deploy --preflight [--remote] [--execute]` | CI-safe offline preflight (doctor, migrations, validate, build, binding placeholders) plus optional remote secret check and ordered cutover commands. |
| `sektor adopt [--dir <path>] [--images-only] [--dry-run]` | Rescues legacy `public/` images and extracts static `.astro` pages into non-destructive draft `Section[]` proposals under `.sektor-adopt/draft-pages.json`. |
| `sektor validate [--skip-build]` | Code-lane gate: 5-file section check, Zod defaults, migration chains, `Preview.tsx` parity, APCA theme audit, `<= 45 KB gz` island budgets, and zero admin leaks. |
| `sektor verify [--routes /,...]` | Local Playwright visual oracle (`<= 150` tokens/route, desktop + mobile + ARIA + reduced-motion). |

---

## Cloudflare Free vs. Paid Adapters

Sektor runs 100% on **Cloudflare Workers Free (`$0/mo`)** using D1 + KV + R2 + Cron Triggers. Uncommenting optional bindings in `wrangler.jsonc` automatically upgrades each seam with zero code changes:

| Seam | Workers Free Core (`$0/mo`) | Optional Auto-Detected Paid Binding (`wrangler.jsonc`) |
|---|---|---|
| Lock & Presence | D1 `sektor_locks` TTL leases + 5s poll | `SEKTOR_COORDINATOR` Durable Object atomic leases + `/ws` cursor hub |
| Memory Search | D1 FTS5 Porter full-text search | `SEKTOR_VECTORIZE` + `AI` (Workers AI embeddings) |
| Visual Oracle | Local Playwright (`sektor verify` CLI) | `BROWSER` (Cloudflare Browser Rendering) |
| Operators | Cloudflare Cron Triggers | `SEKTOR_WORKFLOW` (Cloudflare Workflows) |
| Edge Telemetry | D1 Repair Packets + 984 B gz beacon | `SEKTOR_ANALYTICS` (Workers Analytics Engine dual-write) |

---

## License

Dual-licensed under **[MIT](./LICENSE-MIT) OR [Apache-2.0](./LICENSE-APACHE)** (`Copyright (c) 2026 Josef Daniel Yang`).
Core packages (`@sektor/core`, `@sektor/plugin`, `@sektor/cli`, `@sektor/starter`) contain zero proprietary dependencies. See [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md) for `apps/showcase`-isolated animation licensing.
