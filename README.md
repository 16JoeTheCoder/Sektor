# Sektor v2.2.0

One Cloudflare Worker CMS built for agents: pages, 18 stackable Sectors, stock, media and a live Operator, with an MCP server that exposes exactly five tools.

## What is new in v2.2.0

- **Agent:** a chat page in the admin with BYOK model profiles (OpenCode Go default, Anthropic, OpenAI, Gemini, OpenRouter, custom), many models per key (fetched from the provider) with a grouped model menu, Plan / Auto / Bypass modes on Shift+Tab, a structured plan you approve before anything runs, low/medium/high thinking and streaming detail, live tool cards with diffs, a checkpoint per turn with one-click rewind, and a live stage that follows the agent. 12 tools cover pages, sections, plugins, stock, media, blog, SEO, redirects, webhooks, languages, theme and repo code (including search). It lives at `/admin/agent` with MCP & API Keys and the Flight Recorder in the same hub. Cmd/Ctrl+J opens it anywhere. Full list: [`AGENT_CAPABILITIES.md`](AGENT_CAPABILITIES.md).
- **SEO:** audit with one-click fixes, auto-configure, title template, share defaults, schema.org JSON-LD, `/robots.txt` (AI crawler switch) and `/sitemap.xml`.
- **18 Sectors** including code Sectors for stock (spreadsheet, movement log, low-stock alerts), redirects and signed webhooks.
- **Admin:** 4 themes plus a custom theme builder with a live APCA meter, red urgent badges only, drag-to-reorder sidebar, split-pane studio, localized editing with a locale pill, blog Zen Mode.
- **Public site:** zero-JS landing blocks (Tier A), sanitized agent block trees (Tier B), CSS scroll-driven motion with reduced-motion fallbacks, `?lang` / cookie locale resolution.
- **Repo API (Tier C):** scoped `repo:read` / `repo:write` tokens; secrets, core paths and direct main commits stay locked until you open them.

## Architecture

| Path | Responsibility |
|---|---|
| `packages/core` | Pure TypeScript contracts, field validation, JSON Patch, APCA contrast, launch policy, Sector manifest & SHA-256 verification, semver/backup validation. |
| `packages/cli` | `sektor` CLI (`validate`, `doctor`, `sync`, `media ingest`, `sector`, `backup`, `upgrade`). |
| `apps/sektor` | Single Cloudflare Worker: Hono 5 API/MCP/media, Astro 7 SSR public site (0 KB React/Admin JS), React 19 admin (`/admin`), D1/KV/R2 via `wrangler.jsonc`. |
| `registry/sectors.json` | Bundled Stackable Sectors catalog (Tier 1 Runtime & Tier 2 Code Sectors) with canonical SHA-256 digests. |
| `sektor.core-files.json` | Core-vs-site upgrade boundary protecting site-owned pages, schema, styles, and custom Sectors during `.github/workflows/sektor-upgrade.yml`. |

## Stackable Sectors (Tier 1 Runtime + Tier 2 Code)

Install Sectors from `/admin/store` (with Steam-style detail pages and live 4-tab previews) or via CLI:

- **Tier 1 Runtime Sectors (instant D1 activation, 0 ms redeploy):** `product-catalogue`, `dealer-locator`, `testimonials`, `faq-builder`, `seo-pack` — with public read-only JSON feeds at `/api/public/sectors/:slug` and direct Astro SSR access via `loadPublicSector(env, slug)`.
- **Tier 2 Code Sectors:** `lead-forms` — activates `POST /api/sectors/lead-forms/submit` (honeypot guard, sliding-window rate limit, HTTPS-only SSRF-protected webhooks) plus a dedicated Submission Inbox in `/admin/sector/lead-forms`.

## Admin Themes

Switch live from the top bar or **Settings → Appearance**: `obsidian-ember` (default), `nordic-vellum`, `forest-terminal` and `warm-sand`, or build your own palette. Every pair is APCA-checked in the browser and again on the server. Older theme names map to the new ones.

## Auto-Updater, R2 Backups & Atomic Revert

Open **Settings → Versions** to snapshot D1 content/sector tables to R2 (with SHA-256 verification, never touching `sektor_users` or `sektor_sessions`), trigger path-scoped core upgrades via GitHub Actions, or revert atomically in one click while staying signed in.

## Run Locally

Requires Node.js 22.23+ and Corepack (`pnpm`).

```bash
corepack pnpm install
corepack pnpm -r build
corepack pnpm --filter @sektor/app run preview
```

Open `http://localhost:8787/admin` to create the owner account. Default PBKDF2 is `25000` iterations (`SEKTOR_PBKDF2_ITERS` in `apps/sektor/wrangler.jsonc`) with transparent down-rehash on login.

## Deploy

```bash
corepack pnpm install
corepack pnpm -r build
corepack pnpm --filter @sektor/app exec wrangler login
corepack pnpm --filter @sektor/app exec wrangler deploy --domain your-site.example
```

Step-by-step and agent-driven deploys (Cloudflare and Firebase notes) are in [`SETUP.md`](SETUP.md).

For merging Sektor into an existing production site (such as `kairosjakarta.com`), see [`MERGE_GUIDE.md`](MERGE_GUIDE.md).

## 5-Tool MCP Server (`/mcp`)

Create a `mcp:tools:sektor` Bearer token under **Agents → Connect**. Exactly 5 tools are exposed within a `<= 380` token `site_brief` budget:

- `site_brief` — site map, facts, and installed Sectors summary
- `cms_read` — read a page, section schema, theme, facts, blog post, or Sector records
- `cms_patch` — RFC 6902 JSON Patch with `_rev` lock, `dryRun`, APCA gate, and `mode: "record"`
- `cms_verify` — launch readiness & contrast audit
- `cms_memory` — decisions, canonical fact cascade, branches, and `flight_rollback`

## Verification Suite

Run from the repo root (any terminal: Ubuntu/WSL, macOS or PowerShell):

```bash
corepack pnpm -r typecheck
corepack pnpm -r build
corepack pnpm run test:live        # Gates 1+2: build, purity, core boundary, backend smoke
corepack pnpm run test:operator    # Gate 3: Operator, permissions, rewind, repo API
corepack pnpm run test:mcp         # Gate 4: five-tool MCP agent run
corepack pnpm run test:visual      # Gate 5: Playwright at 1440x900 and 390x844
```

Gate 5 writes screenshots to `.tmp-v22-audit/` (git-ignored). Set `SEKTOR_CHROMIUM_PATH` to use a system Chromium.

## License

Dual-licensed under `MIT OR Apache-2.0`.
