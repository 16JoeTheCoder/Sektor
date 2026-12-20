# AGENTS.md — Sektor Showcase (`sektor.josefyang.com`)

`apps/showcase` dogfoods Sektor v0.4.0 on EmDash 1.8.0 + Astro 7.5 + Cloudflare Workers Free
(`D1 + KV + R2 + Cron Triggers`, `@astrojs/cloudflare@14.4.11`, `wrangler.jsonc` only).
All 5 public routes (`/`, `/dashboard`, `/about`, `/benchmarks`, `/docs`) are DB-backed `Section[]`
documents rendered through `src/pages/index.astro` and `src/pages/[slug].astro` via `loadPage()`.

## 1. Hard Anti-Drift Rules (Mandatory)

1. **NEVER create hardcoded content pages under `src/pages/*.astro`.** Every content route MUST live as a DB-backed `Section[]` page in D1 / `seed/seed.json` loaded through `loadPage`, `getEmDashEntry`, or `getEmDashCollection`. Hardcoded static `.astro` pages vanish from `/_emdash/admin` and fail `sektor doctor`.
2. **NEVER drop CMS images into `public/` without ingesting them.** Outside `favicon.*` and `og-*.png`, all media MUST be registered in EmDash Media + `sektor_media_index` via:
   ```bash
   corepack pnpm --filter @sektor/showcase exec sektor media ingest ./public --rewrite-public
   ```
3. **Never touch `wrangler.toml` or upgrade `@astrojs/cloudflare` to `15.x`.** `wrangler.jsonc` is the single Cloudflare config; `vars.EMDASH_SITE_URL` MUST match the custom domain (`https://sektor.josefyang.com`) to prevent EmDash passkey hostname-lockout.
4. **Keep GSAP strictly isolated to `apps/showcase`** and preserve the exact **5-tool MCP ceiling** (`sektor__*`) and `L0 <= 420` token budget.

## 2. Standard Agent Workflow

| Step | Command |
| --- | --- |
| Validate sections, APCA tokens, island budgets (`<= 45 KB gz`), admin isolation | `corepack pnpm --filter @sektor/showcase exec sektor validate --json` |
| Run anti-drift, bypass, and cutover checks | `corepack pnpm --filter @sektor/showcase exec sektor doctor --json` |
| Pull / push D1 ⇄ `seed/seed.json` + `.cms-brain/` (remote `--url` requires `admin` token scope) | `corepack pnpm --filter @sektor/showcase exec sektor sync pull` / `push` |
| Ingest `public/` images & rewrite references | `corepack pnpm --filter @sektor/showcase exec sektor media ingest ./public --rewrite-public` |
| Local Playwright visual oracle (all 5 routes, target `100/100`) | `corepack pnpm --filter @sektor/showcase run verify` |
| Cloudflare production cutover preflight | `corepack pnpm --filter @sektor/showcase exec sektor deploy --preflight --json` |
| Adopt legacy static `.astro` files safely | `corepack pnpm --filter @sektor/showcase exec sektor adopt` |

## 3. Production Cutover (`https://sektor.josefyang.com`)

```bash
cd apps/showcase
npx emdash secrets generate
npx wrangler secret put EMDASH_ENCRYPTION_KEY
corepack pnpm --filter @sektor/showcase exec sektor deploy --preflight --remote
corepack pnpm --filter @sektor/showcase exec sektor deploy --preflight --execute
```
