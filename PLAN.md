# Sektor v0.5 (`v2.1.0`) — Architecture Plan & Frozen Contracts

## 1. Mission & Non-Negotiable Constraints
- Single Cloudflare Worker (`Hono 5` + `Astro 7` + `@astrojs/cloudflare@14.4.11` + `React 19` + `D1/KV/R2` + `wrangler.jsonc` ONLY).
- Exact **5 MCP tools** (`site_brief`, `cms_read`, `cms_patch`, `cms_verify`, `cms_memory`), `L0 <= 380` tokens (including installed Sectors summary).
- **0 KB** Admin/React/Recharts/`AdminPanel` in public Astro chunks.
- PBKDF2 default **`25000`** iterations (`SEKTOR_PBKDF2_ITERS`, clamped `10000..100000`) with transparent down-rehash on successful login when stored iterations exceed configured value.
- `MIT OR Apache-2.0` license; zero paid Cloudflare add-ons; `kairosjakarta.com` merge-ready.
- Reference directories `sektor-landing-design/` and `sektor-v05-admin-handoff/` are read-only inspiration and gitignored.

## 2. Frozen Ownership Boundaries
- **Core vs Site Upgrade Boundary (`sektor.core-files.json`)**:
  - `corePaths`: `packages/core/**`, `packages/cli/**`, `apps/sektor/src/server/**`, `apps/sektor/src/admin/**`, `apps/sektor/src/styles/admin.css`, `apps/sektor/src/db/schema.sql`, `registry/sectors.json`.
  - `siteOwnedPaths` (never touched by `.github/workflows/sektor-upgrade.yml`): `apps/sektor/sektor.schema.json`, `apps/sektor/wrangler.jsonc`, `apps/sektor/src/pages/**`, `apps/sektor/src/components/**`, `apps/sektor/src/layouts/**`, `apps/sektor/src/styles/site.css`, `apps/sektor/src/sectors/**`.
- **RBAC Role Mapping**:
  - Existing D1 `sektor_users.role` is `'owner' | 'editor' | 'viewer'`.
  - **`owner`** = Admin role (full access: users, API tokens, backups, upgrade, revert, updater config, uninstall `--purge`).
  - **`editor`** = Content & Sectors role (pages, media, blog, runtime/code sector install/toggle/CRUD, MCP). Returns `403 FORBIDDEN` on owner-only endpoints.
  - **`viewer`** = Read-only across all admin views and endpoints. Returns `403 FORBIDDEN` on any mutation.

## 3. Frozen Technical Specifications
- **Canonical Sector Manifest SHA-256**:
  - Deeply sort all object keys alphabetically while omitting the top-level `sha256` property, serialize via `JSON.stringify`, and compute lowercase hex SHA-256 via Web Crypto (`crypto.subtle.digest("SHA-256", ...)`).
  - All 6 manifests in `registry/sectors.json` carry verified canonical SHA-256 digests.
- **Tier 1 (Runtime) & Tier 2 (Code) Sectors**:
  - Registry loaded from `SEKTOR_REGISTRY_URL` (KV-cached 15 min) with instant bundled `registry/sectors.json` fallback.
  - Installing a Sector upserts into `sektor_modules` AND `sektor_sector_installs` atomically, restores archived records on reinstall, and invalidates KV `L0` brief cache.
  - `DELETE /api/sectors/install/:slug` soft-archives by default (`archived = 1`, `enabled = 0`); `?purge=1` requires `owner` role and deletes module + records.
  - `lead-forms` Tier 2 Code Sector registers via `createSektorApp({ codeSectors })` with zero circular imports; `POST /api/sectors/lead-forms/submit` returns `404` when uninstalled/disabled, `400` on filled `website` honeypot, `429` on sliding-window rate limit, and blocks non-HTTPS or private/loopback/link-local/internal webhook URLs (`400`).
- **Auto-Updater, R2 Backups & Atomic Revert**:
  - `sektor_updater_config` stores AES-GCM encrypted tokens (`github_token_enc`, `cf_token_enc`). Key derived from `env.SEKTOR_ENCRYPTION_KEY` when configured (`encryptionKeyHardened: true`), else auto-generated random key persisted in `sektor_meta` (`encryptionKeyHardened: false`). Secrets are NEVER echoed back.
  - `BackupBundle` (`schemaVersion: 1`) snapshots content, schemas, facts, theme, modules, records, sector installs, blog, media metadata, admin prefs — NEVER `sektor_users`, `sektor_sessions`, or `sektor_api_tokens`.
  - `POST /api/versions/revert` validates `backupId` & `schemaVersion`, creates a `pre-revert` safety backup first, restores content tables atomically via ordered `env.DB.batch([...])` (preserving active users/sessions), and invalidates KV `L0`.
- **5 Fixed Admin Themes (`ADMIN_THEMES` in `@sektor/core`)**:
  - `slate-blue`, `obsidian-carbon`, `midnight-cobalt` (Dark) and `architectural-vellum`, `crisp-paper` (Light).
  - Applied via `data-admin-theme` CSS custom properties, persisted to `localStorage` + `PUT /api/settings/admin-theme`.
- **Public Loader**:
  - Export `loadPublicSector(env: Env, slug: string): Promise<PublicSectorData>` from `apps/sektor/src/server/public.ts` (and expose `loader.sector(slug)` on `PublicLoader`).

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
