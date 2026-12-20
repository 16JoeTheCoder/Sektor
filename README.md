# Sektor v2.1.0

A complete, production-hardened CMS in **one Cloudflare Worker**. The public Astro 7 site, React 19 admin, Stackable Sectors Store, R2 backups, path-scoped auto-updater, media library, REST API, and a fixed five-tool MCP server ship as a single deploy that fits the Cloudflare Workers Free plan.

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

## 5 Fixed APCA-Verified Admin Themes

Switch live from the top bar or **Settings → Appearance** across three dark rooms and two daylight surfaces: `slate-blue`, `obsidian-carbon`, `midnight-cobalt`, `architectural-vellum`, and `crisp-paper`.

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

For merging Sektor v2.1.0 into an existing production site (such as `kairosjakarta.com`), see [`MERGE_GUIDE.md`](MERGE_GUIDE.md).

## 5-Tool MCP Server (`/mcp`)

Create a `mcp:tools:sektor` Bearer token under **Agents → Connect**. Exactly 5 tools are exposed within a `<= 380` token `site_brief` budget:

- `site_brief` — site map, facts, and installed Sectors summary
- `cms_read` — read a page, section schema, theme, facts, blog post, or Sector records
- `cms_patch` — RFC 6902 JSON Patch with `_rev` lock, `dryRun`, APCA gate, and `mode: "record"`
- `cms_verify` — launch readiness & contrast audit
- `cms_memory` — decisions, canonical fact cascade, branches, and `flight_rollback`

## Verification Suite

```bash
corepack pnpm -r typecheck
corepack pnpm run test:live
corepack pnpm run test:mcp
corepack pnpm run test:visual
```

## License

Dual-licensed under `MIT OR Apache-2.0`.
