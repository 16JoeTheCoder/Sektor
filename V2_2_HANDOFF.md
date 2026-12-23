# Sektor v2.2.0 Handoff

## Metrics
- Version `2.2.0`; Astro 7, `@astrojs/cloudflare@14.4.11`, Hono 5, React 19 (admin only), `wrangler.jsonc` only.
- Worker upload 537.0 KiB gzip (Workers Free fits).
- Public JS: 0 KB on the landing and any blocks-only page; 0 KB React/Admin/Recharts/Operator/GSAP on every public page.
- MCP: exactly 5 tools; L0 brief 376 / 380 tok with 18 Sectors and stock; repo map 131 tok.
- PBKDF2 25,000; license `MIT OR Apache-2.0`.

## Shipped
Operator (BYOK, OpenCode Go default, 4 modes on Shift+Tab, permission cards, 12-step guard, per-turn checkpoints with rewind, live follow into preview, active tab or repo); 18 Sectors with stock, redirects, signed webhooks; 4 themes plus APCA custom builder; urgent-only sidebar with reorder; split-pane studio, locales, blog Zen Mode; zero-JS landing (12 Tier A blocks, Tier B trees, CSS scroll motion, `?lang`); guarded repo API.

## v2.2.1 round
Own-identity landing + How it works, Plugins (18 detail pages), Docs, Pricing; GitHub upgrade preflight and walkthrough; SEO area (audit, auto-configure, robots, sitemap, JSON-LD); Agent chat page with Plan/Auto/Bypass, approved plans, visibility levels, 12 tools. See AGENT_CAPABILITIES.md.

## Verification
- Gate 1+2 32/32, Gate 3 10/10, Gate 4 5/5, Gate 5 74 screenshots at 1440x900 and 390x844 with 0 console errors, overflow, broken images or stuck opacity.
- Critic and security: 13 fixed (5 found by gates: custom theme revert, Operator empty first turn, Operator writes blocked by origin, Tier B trees empty, BlockNode recursion; plus landing JS, wrong L0 stat, i18n leak, stock count, hero fit, wordmark clip, beam overlap, backslash open redirect).

## GitHub Release v2.2.0 cutover
1. Merge the PR into `main` (this publishes `release-manifest.json` with `latest: 2.2.0`).
2. Right away, create GitHub Release `v2.2.0` on that merge commit, so the upgrade workflow can find the tag sites will ask for.
