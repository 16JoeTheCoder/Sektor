# Sektor v2.2.0 — Architecture Plan & Frozen Contracts

Execution: solo, sequential passes. `corepack pnpm -r typecheck` after every coding pass; git checkpoints after Pass 0, 2, 4 and 6.

## 0. Pass tracker
- [x] Pass 0 — baseline audit, contract freeze (`packages/core/src/contracts.ts` §13 + §16–23), D1 DDL, 18-Sector registry, landing schema
- [x] Pass 1 — pure core packages (`blocks`, `operator`, `repo`, `i18n`, `templates`) + CLI `repo map`, `stock export`
- [ ] Pass 2 — backend: Operator SSE proxy, sessions, playbooks, checkpoints; stock/redirects/webhooks code Sectors; templates, custom Sectors, i18n, custom themes, sidebar, urgent alerts; repo API; MCP extensions
- [ ] Pass 3 — admin UX: SplitPane, full-fit ImageField + lightbox, 4 themes + custom builder, drag sidebar + urgent badges, locale pill, Zen blog studio, stock/redirects/webhooks panels, template drawer, 18-Sector store, settings tabs
- [ ] Pass 4 — Sektor Operator workspace + drawer with Live Follow-Along stage
- [ ] Pass 5 — landing page (3-mockup synthesis), Tier A/B zero-JS renderer, public i18n, preview bridge
- [ ] Pass 6 — 5 gates (build/purity, backend smoke, operator+repo smoke, MCP agent, Playwright visual)
- [ ] Pass 7 — critic loop, security audit, README, `V2_2_HANDOFF.md`

## 1. Non-negotiable invariants
- One Cloudflare Worker (`Hono 5` + `Astro 7` + `@astrojs/cloudflare@14.x` + `React 19` + D1/KV/R2), `wrangler.jsonc` only.
- Exactly 5 MCP tools (`site_brief`, `cms_read`, `cms_patch`, `cms_verify`, `cms_memory`); `L0 <= 380` tokens with 18 Sectors and stock installed.
- 0 KB React / admin / Recharts / Operator / GSAP JS in public Astro chunks; `src/components/props.ts` exports intact.
- `SEKTOR_PBKDF2_ITERS=25000`; `MIT OR Apache-2.0`; zero proprietary libraries; pnpm only via `corepack pnpm`; Playwright runs locally.
- `sektor.core-files.json` is the upgrade boundary (`corePaths` vs `siteOwnedPaths`); every listed path exists.

## 2. Frozen v2.2.0 contracts (summary)
- **Admin themes:** `obsidian-ember`, `nordic-vellum`, `forest-terminal`, `warm-sand` (+ radius/font personality). Legacy ids map through `LEGACY_ADMIN_THEME_ALIASES`. Custom themes (`custom:<id>`) pass `CUSTOM_THEME_CONTRAST_PAIRS` (APCA |Lc| ≥ 60 body, ≥ 45 accent) before save.
- **i18n:** `SiteI18nConfig`; localized strings are `{ "$i18n": { "<code>": "…" } }`, plain strings stay valid everywhere.
- **Templates:** `PRODUCT_TEMPLATE_IDS` (8) applied with `replace | merge`; custom field editor via `PUT /api/sectors/:slug/schema`; `POST /api/sectors/custom` creates Tier 1 Sectors on the fly.
- **Stock:** `StockItem`, `StockMovement`, `ExternalStockConnector` (6 providers, 3 sync modes, AES-GCM `apiKeyEnc` never echoed).
- **Alerts & sidebar:** `SidebarUrgentAlerts` (low/zero stock, broken Sector, HTTP 500, unaddressed lead only); `SidebarPrefs { order, hidden, collapsed }`.
- **Operator:** `LlmProviderKind` (6), `OperatorMode` (4), exactly 10 `OPERATOR_TOOLS`, `AgentFocusTarget` on every tool call, `OperatorLaunchContext`, sessions, compound turn checkpoints, slash playbooks, normalized SSE events.
- **Tiers:** 12 `TIER_A_PRIMITIVES` (schema-declared section types rendered by `src/components/sektor-blocks/**`), `block-tree` sections carrying a sanitized `BlockNode` tree, Tier C repo API (`repo:read`, `repo:write`, `allowDirectMainCommit`, `allowCorePathEdits`).
- **Preview bridge:** adds `SEKTOR_TARGET_MODE/PICKED`, `SEKTOR_INSPECT_REQUEST/RESULT`, `SEKTOR_SCROLL_TO_SECTION`.
- **D1:** 13 new tables + 3 guarded `ALTER`s on `sektor_updater_config`; bootstrap `SCHEMA_VERSION` 3 re-runs the idempotent DDL.
- **Registry:** 18 Sectors (4 Tier 2 code: `stock-manager`, `lead-forms`, `redirects-manager`, `webhooks-automation`; 14 Tier 1 runtime). Digests via `node scripts/hash-registry.mjs`.

## 3. RBAC (unchanged)
- `owner` = admin (users, tokens, backups, upgrade, revert, updater + repo config, LLM profiles, stock connectors, purge).
- `editor` = content, Sectors, stock quantities, Operator use. `viewer` = read only.

## 4. Design Craft & Production Audit Checklist (Distilled Rules)
1. **Surface-mode discipline:** Persuade mode on public landing (clear POV, crisp hierarchy, memorable interactive proof); Operate mode in admin (calm density, scannable telemetry, predictable affordances).
2. **Authentic domain truth:** Zero generic SaaS filler, zero unresolved `{{facts.*}}` tokens, zero ungrounded performance claims; every landing metric and section binds 1:1 to `sektor.schema.json` + `sektor_facts`.
3. **Typography & scale:** Expressive display face (`Space Grotesk`) paired with clean body (`Inter`) and tabular `JetBrains Mono` for metrics/IDs; clamp display sizes with viewport height safety so headings never clip on laptop viewports.
4. **APCA & 5-theme fidelity:** Every card, table, input, modal, badge, Store banner, and Recharts axis/tooltip reads theme CSS custom properties — zero white-box leaks in dark themes, zero pale unreadable ink in light themes (`|Lc| >= 60` body, `>= 45` UI/accent).
5. **Responsive & zoom safety:** Use `minmax(0, 1fr)` and `min-w-0` on grid cards; zero horizontal overflow at `1440x900` and `390x844`; mobile tap targets `>= 44x44px`.
6. **Accessible interaction:** Real semantic buttons/inputs, visible focus rings, `aria-live` on streaming/status logs, Escape closes modals/drawers, skip links, and non-color-only status indicators (icons/labels + color).
7. **LCP & motion hygiene:** Never animate H1 from `opacity: 0`; animate only `transform`/`opacity`; honor `prefers-reduced-motion`; keep public routes strictly 0 KB React/Admin/Recharts.
8. **Zero broken visual placeholders:** Render real interactive UI previews (4-tab Steam gallery: Admin Table, Record Form, Public Output, MCP JSON) and crisp inline SVG diagrams rather than broken or cropped image stubs.
9. **Empty, loading & error states:** Every dashboard widget, store rail, inbox, and backup list handles empty, loading, and API error states gracefully without crashing or showing raw IDs.
10. **Strict security boundaries:** Enforce Origin/CSRF on cookie mutations, RBAC on every route, HTTPS-only + SSRF private-IP blocklist on webhooks, strict regex ID validation on R2 backup downloads, parameterized D1 queries only, and zero plaintext secret leaks.
11. **Clean Core Web Vitals & semantics:** Explicit image dimensions to prevent CLS, `<meta charset="UTF-8">` + `<html lang="en">`, unique page titles/meta descriptions, valid HTML with explicit closing tags in Astro 7, and zero console or network errors.
12. **Evidence-based final audit:** Verify every critical user flow and all 5 themes in real local Playwright screenshots across desktop and mobile before signing off.
13. **Zero native scrollbars or scrollbar buttons (desktop & mobile):** Hide native scrollbars and scrollbar arrow buttons completely on `html`, `body`, and all overflow containers (`scrollbar-width: none; -ms-overflow-style: none;` + `::-webkit-scrollbar, ::-webkit-scrollbar-button { display: none; width: 0; height: 0; }`) while preserving smooth scrolling everywhere. Only use subtle theme-matched indicators if genuinely needed.
