# Sektor Pass 3 — Build Checklist

Run with `corepack pnpm`. Stack pins: `emdash@1.8.0`, `astro@7.5.2`, `@astrojs/cloudflare@14.4.11` (strictly 14.x), `react@19.3.1`, `tailwindcss@4.3.5`, `zod@4.6.7`, `wrangler@4.175`, `wrangler.jsonc` only.

## Phase 0: Baseline & Core Contracts (`packages/core/src/pass3/`)
- [x] Cold-boot baseline green (43/43 tests, 0 typecheck errors)
- [x] `human-diff.ts`: `formatHumanDiff()` RFC 6902 -> plain-English editorial cards (prototype-key stripped)
- [x] `theme-presets.ts`: 4 APCA-verified presets (`architectural-vellum`, `drafting-mono`, `cobalt-blueprint`, `slate-console`) + `validateThemePreset()`
- [x] `review-inbox.ts`: unified `ReviewItem` schema (drafts, branches, repairs, bandits, proposals)
- [x] Unit tests in `packages/core/tests/pass3.test.ts`

## Phase 1: `@sektor/plugin` End-User Editorial UX (`/_emdash/admin` ONLY)
- [x] `sektor_theme_state` D1 table + `src/theme/service.ts` + SSR `:root` override injection in `edge/index.ts` (L0 brief <= 420 tokens)
- [x] Modular backend services: `src/inbox/service.ts`, `src/presence/service.ts`, connect-info route (zero new MCP tools; exact 5-tool ceiling)
- [x] Admin UI in crisp light-mode Architectural Vellum: `ReviewInboxTab.tsx` (Tab 0), `VisualDiffViewer.tsx` (side-by-side + split slider), live presence badges in `SectionComposer.tsx`, `ThemeStudioTab.tsx`, `ConnectAgentTab.tsx`
- [x] CLI polish: `islands.ts` Pass 3 admin markers + budget check, `verify.ts` reduced-motion audit
- [x] Stateful tests in `packages/plugin/tests/pass3-e2e.test.ts` (P3-T1..P3-T6)

## Phase 2: `apps/showcase` (`sektor.josefyang.com`)
- [x] Architectural Vellum & Blueprint Ink light-mode design system + APCA token verification
- [x] Single-clock motion (`lenis` + `gsap@3.15` ScrollTrigger, lazy procedural `three` blueprint wireframe canvas with SVG fallback, `motion/react` scoped to islands, `@view-transition` + CSS scroll-driven ruler)
- [x] 5 routes dogfooding Sektor `Section[]` + `facts.schema.ts` + `apps/benchmark/results/latest.json`: `/`, `/dashboard`, `/about`, `/benchmarks`, `/docs`
- [x] D1 waitlist (`POST /api/waitlist`) + interactive 5-Tool MCP Flight Simulator + live `Accept: text/markdown` inspector
- [x] `apps/showcase/tests/live-showcase.smoke.ts`

## Phase 3: Dual Licensing, Docs & `0.3.0` Release
- [x] `LICENSE-MIT`, `LICENSE-APACHE`, `THIRD_PARTY_NOTICES.md` (GSAP isolated to `apps/showcase`), `SECURITY.md`, `CONTRIBUTING.md`
- [x] `"license": "MIT OR Apache-2.0"` + `"version": "0.3.0"` across all 6 workspace `package.json` files
- [x] Flagship root `README.md`

## Verification Gates & Review
- [x] Gate 1: `corepack pnpm -r typecheck`
- [x] Gate 2: `corepack pnpm -r build` + dual-license/GSAP isolation + beacon <= 1024 B + zero admin leaks + island budgets <= 45 KB gz
- [x] Gate 3: `sektor validate` + `sektor doctor` on both `templates/starter` & `apps/showcase`
- [x] Gate 4: Local Playwright `sektor verify` on all 5 `apps/showcase` routes (launchScore >= 95, <= 150 tokens/route) + visual screenshot audit
- [x] Gate 5: Live-runtime HTTP smoke on `templates/starter` & `apps/showcase`
- [x] Gate 6: All stateful test suites green (core, pass1-e2e, pass2-e2e, pass3-e2e, beacon, cli)
- [x] Gate 7: Benchmark determinism re-check after `0.3.0` bump
- [x] Separate high-effort reviewer agent critique + debate + polish
- [x] `PASS3_RELEASE_REPORT.md` (< 2 KB)
