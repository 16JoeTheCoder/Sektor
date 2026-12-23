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
