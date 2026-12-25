# Build log (v2.2.0)

Working log that keeps the agent on track across passes.

## Pass 0 — 2026-12-23
- Baseline: `corepack pnpm -r typecheck` 0 errors (123 files). Playwright's browser download is blocked in the cloud box; tests accept `SEKTOR_CHROMIUM_PATH` (used `@sparticuz/chromium`).
- Versions 2.1.0 → 2.2.0 (workspace, `APP_VERSION`, release manifest, core-files).
- Contracts frozen: themes (4 + aliases + custom), i18n, templates, stock, connectors, alerts, sidebar, Operator, Tier A/B/C, repo API, preview messages, route map (interface merge).
- D1 DDL: 13 tables, 3 guarded ALTERs, bootstrap schema version 3.
- Registry expanded to 18 Sectors with verified canonical SHA-256.
- Landing schema: 12 new section types (10 Tier A primitives + `block-tree` + `sector-matrix`), new home page in 6 acts.

## Pass 1 — core packages
- `packages/core/src/blocks.ts`: `sanitizeBlockTree` (allowlist, depth 6, 80 nodes, plain text, safe href/src), Tier A prop validators, primitive contrast helper.
- `operator.ts`: 10 tool schemas (Anthropic/OpenAI/Gemini shapes), lean system prompt, risk classifier + 4-mode permission policy, `deriveAgentFocusTarget`, `parseTargetRef`.
- `repo.ts`: path guard, core/site/config classifier, compact repo map (255 tok for this repo), line slicing.
- `i18n.ts`: `$i18n` values, `resolveLocalizedProps`, editor read/write helpers, missing-translation finder, locale picker. `schema.ts` validates localized strings per locale and block-tree sections through the sanitizer.
- `templates.ts`: 8 Industry Templates + replace/merge helper.
- CLI: `sektor repo map` (local git or site API) and `sektor stock export`.

## Pass 2 — backend (done)
- Operator: BYOK profiles (AES-GCM keys), SSE proxy normalising Anthropic/OpenAI-wire/Gemini to thinking/text/tool_call/usage/done/error; OpenCode Go gets `x-opencode-session`; `SEKTOR_MOCK_LLM=1`. Sessions, 5 seeded playbooks, checkpoints begin/commit/rewind (atomic batch, users/sessions untouched, L0 invalidated).
- Code Sectors: stock-manager (items, bulk, movements, CSV import/export with formula guard, 6 connector adapters, SSRF-safe sync, `SEKTOR_MOCK_SYNC=1`), redirects-manager (KV-cached edge 301/302, hit counter), webhooks-automation (HMAC `X-Sektor-Signature`, deliveries, replay). Events fire on publish/record/lead/stock.
- Templates/apply-template/schema editor/custom Sectors; i18n config; custom themes (APCA gate); sidebar prefs; `/api/alerts/urgent` (real issues only); repo API (KV tree, secret 403, core-path + direct-main guards, `SEKTOR_MOCK_GITHUB=1`); MCP repo/stock/sector extensions.
- Registry: remote copy is merged with the bundled one (newer manifest wins per slug), so a lagging GitHub main can't hide new Sectors.
- Gates 1+2: 32/32 checks pass; L0 brief 377 tokens.
- Gate 3 (`tests/operator-and-repo.smoke.mjs`) written: 7/8 pass now; Tier A/B SSR waits on Pass 5 renderer. Custom Sector 79 ms in-Worker; repo map 131 tokens.
- Gate 4 (`tests/mcp-agent.smoke.mjs`) updated: 5/5 with all 18 Sectors + stock; L0 379/380. Brief now adds Stock/Locales before the Sector list, which trims itself.

## Pass 3 — admin UX (done)
- 4 built-in themes generated from core (radius + type per theme), legacy aliases, custom theme builder with live APCA meter and pre-paint cache.
- Sidebar: grey counts removed, red urgent badges from /api/alerts/urgent only, drag + Alt+arrow reorder persisted per user.
- Studio: SplitPane (pointer capture, keyboard, dblclick reset, collapse/maximise, remembered), locale pill with missing dots, localized text editing, full-fit image field + lightbox + drag-drop upload, Edit with Agent per section.
- Stock spreadsheet / movement log / External Sync Hub, redirects + webhooks panels, Template & Fields drawer, AI Providers, Languages, GitHub flags, blog SEO inspector + preview modal + Zen Mode.

## Pass 4 — Operator (done)
- Server tool runner `/api/operator/tool` (policy re-checked server-side, runs through normal REST routes).
- Browser loop (`admin/operator/engine.ts`): SSE stream, permission cards, 12-step pause, checkpoint per turn, rewind.
- 3-pane workspace + Cmd/Ctrl+J drawer; Live Follow stage (preview scroll + pulse, active tab row highlight, repo explorer line focus, Return to Agent).

## Pass 5 — landing (done)
- DESIGN.md, seeded SVG art pipeline (`scripts/gen-landing-assets.mjs`), 12 Tier A blocks in `components/sektor-blocks`, sanitized block-tree renderer (no set:html), CSS scroll timelines behind @supports + reduced motion.
- Locale: `?lang` / `sektor_lang` cookie / default, `Vary: Cookie`, header switcher, `<html lang>`.
- Default site theme moved to obsidian/ember (APCA: muted 64, accent 48). Stat copy corrected to "framework JS" because the existing 3.9 KB gz vanilla interactions script still ships.
- Fixed in browser: hero overflowed the viewport under the header (now calc(100svh - header)); beam crossed the subtitle; middle stat sat on the beam; SEKTOR wordmark clipped (now container units); brutal void cells looked like panels.

## Pass 6 — 5 gates (done)
- Gate 1+2 `tests/live-worker.smoke.mjs` 32/32 (L0 380/380), Gate 3 `tests/operator-and-repo.smoke.mjs` 8/8, Gate 4 `tests/mcp-agent.smoke.mjs` 5/5 (L0 379), Gate 5 `tests/visual-audit.mjs` 47 screenshots, 0 defects.
- Gate 5 honours `SEKTOR_CHROMIUM_PATH` (one browser per viewport; single-process Chromium cannot open a second page).
- Real bugs the gates caught and fixed: custom theme reverted right after "Save and apply" (stale preview cleanup); Operator sent an empty history on the first turn (state ref only synced on render); every Operator write failed CSRF (internal request used a relative URL so Origin never matched); Tier B trees rendered empty (hydration trimmed the free-form tree, and `Astro.self` recursion rendered nothing).

## Pass 7 — critic, security, docs (done)
- Critic fixes: landing JS removed, L0 stat corrected to the 380 ceiling, Indonesian hero copy (`?lang=id`), `$i18n` never leaks when i18n is off, code-Sector header no longer says "0 records".
- Security: redirect destinations and block links reject backslashes (`/\evil.com` open redirect); reviewed Operator tool route (viewer blocked, policy re-checked), BYOK base URL SSRF guard, webhook SSRF guard, preview postMessage origin check, lang cookie validation. Gate 3 now asserts the backslash case.
- README v2.2, SETUP.md (Cloudflare + Firebase agentic deploy), V2_2_HANDOFF.md (1.6 KB). Worker 514.9 KiB gzip.

## v2.2.1 round (done)
- Landing rebuilt in one theme with own IsoCore/PluginGlyph/DotGlobe art and 9 CSS scroll effects; new pages How it works, Plugins + 18 plugin pages, Docs, Pricing. Browser-audited at 1440x900 and 390x844; fixed rail heading off-screen, mobile hero taller than viewport, hero labels under cubes, mobile story text over the stage.
- Upgrade: GitHub preflight + walkthrough + manual CLI path; specific 401/403/404/422 messages.
- SEO area: config, audit with per-issue fixes, auto-configure, robots.txt, sitemap.xml, JSON-LD; `/api/seo` was missing from the API allow-list (404) until fixed.
- Agent page: Claude-style chat, Plan/Auto/Bypass, plan.propose with approval, visibility levels, live tool cards with timers and diffs, Markdown replies, export, 9 playbooks, seo tool. AGENT_CAPABILITIES.md at repo root.
- Gates: 1+2 32/32 (L0 376), 3 10/10 (new plan + SEO checks), 4 5/5, 5 74 screenshots 0 defects.

# Build log (v2.3.0)

## Pass 0 — 2026-12-24
- Baseline typecheck 0 errors. Versions 2.2.0 → 2.3.0 (workspace, APP_VERSION, release manifest, core-files, schema facts).
- `redirect: "error"` gate: 0 matches in apps/ and packages/.
- Upgrade dry run against Sektor-Core v2.1.0: 19/19 core paths pulled, site edit kept, upgraded copy typechecks (it failed with 8 errors before the core-path fix).
- Schema 5: `enabled_models_json`, `default_model`, 4 indexes. smoke.svg removed.

## Pass 1–2 — 2026-12-24
- Gate 1+2 32/32 (L0 376), Gate 3 12/12 (read turn snapshot 2 B; write turn 20.6 KB across 3 scopes vs whole-table dumps before), Gate 4 5/5, unit 2/2.
- Tests updated for 2.3.0 and the new OpenCode Go URL; the old rewind test wrote through REST and now goes through the tool runner, which is the only path that checkpoints.

## Pass 3 — 2026-12-24
- Agent hub + legacy redirects, AI Providers rewrite (fetch models, checkboxes, default radio, custom ids, edit in place, key guides), grouped model selector sending {profileId, model}, diagnostic card. Typecheck 0 errors.

## Pass 4 — 2026-12-24
- Five-page site from `sektor.schema.json`, `doc-hub` block, CSS tier filter, legacy 301s, blueprint animation without clipping. Typecheck 0 errors; Gate 1 adds a 5-route check (titles, descriptions, 27 internal links and anchors, 301s, edge cache HIT).

## Pass 5 — 2026-12-24
- Visual audit (Chromium from @sparticuz/chromium) at 1440x900 and 390x844: 92 screenshots, automated checks clean; reading the screenshots found 4 real defects (see decision.md), fixed and re-shot.
- Gates: 1+2 33/33 (L0 377), 3 12/12, 4 5/5 (L0 375), unit 2/2, upgrade dry run on Sektor-Core v2.1.0 PASS incl. frozen install + typecheck. `redirect: "error"` 0 matches, `smoke.svg` 0 refs. Worker 550.04 KiB gzip.

## v2.4.0 — 2026-12-25
- Plan: Claude Doc + `sektor-v24/master-prompt.md` (Pass 0–6), critic subagent findings folded in before build.
- Branch `claude/sektor-v2.4.0` from `claude/sektor-v2.3.0`. Baseline all gates green.
- Pass 0: `canDo` policy + capabilities, private Operator sessions, personal tokens, re-auth, delete cascades.
- Pass 3: memory (scopes, proposals, curators, secret filter, tombstones), memory index in the agent prompt.
- Pass 4: knowledge index (chunker, FTS5, optional Vectorize, RRF, source re-check, dirty-scan queue, cron + kick drains).
- Pass 2: Next Pass code Sector (service, routes, admin panel, brief builder, registry entry, core path).
- Operator: recall/memory/backlog tools as the agent actor, auto-context per turn, codeAccess gating of repo_code.
- Pass 1: connection modes, signed release verify, direct upgrade step machine with mocked Cloudflare.
- UI: Settings → Memory and Your AI, capability chips on Users, Connection panel, friction button, mobile bottom tabs, run_flow.
- Gates: 1+2 33/33 (L0 377), 3 12/12, 4 5/5 (L0 375), unit 2/2, Gate 6 14/14, Gate 7 mobile 6/6, Sektor-Core upgrade dry run PASS (20 core paths, frozen install, typecheck).
