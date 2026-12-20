# Merging Sektor v2.1.0 into an Existing Site (`kairosjakarta.com` Playbook)

This guide walks through adopting **Sektor v2.1.0** inside a production business site (such as `kairosjakarta.com`) while keeping future Sektor core upgrades safe and repeatable.

---

## 1. Respect the Core-vs-Site File Boundary (`sektor.core-files.json`)

Sektor separates engine code from your site's brand, templates, and custom code:

- **Core-owned (`corePaths`)** — updated automatically by `.github/workflows/sektor-upgrade.yml`:
  - `packages/core/**`, `packages/cli/**`
  - `apps/sektor/src/server/**`, `apps/sektor/src/admin/**`, `apps/sektor/src/styles/admin.css`
  - `apps/sektor/src/db/schema.sql`, `registry/sectors.json`
- **Site-owned (`siteOwnedPaths`)** — **NEVER touched by upgrades**:
  - `apps/sektor/sektor.schema.json`
  - `apps/sektor/wrangler.jsonc`
  - `apps/sektor/src/pages/**`, `apps/sektor/src/components/**`, `apps/sektor/src/layouts/**`, `apps/sektor/src/styles/site.css`
  - `apps/sektor/src/sectors/**`

Do not place site-specific styles or custom routes inside `corePaths`; place them under `siteOwnedPaths`.

---

## 2. Configure `apps/sektor/wrangler.jsonc`

Update names and production environment settings (keep `wrangler.jsonc` only — never add `wrangler.toml`):

```jsonc
{
  "name": "kairosjakarta",
  "vars": {
    "SEKTOR_PBKDF2_ITERS": "25000"
  },
  "d1_databases": [{ "binding": "DB", "database_name": "kairos-cms" }],
  "kv_namespaces": [{ "binding": "KV" }],
  "r2_buckets": [{ "binding": "MEDIA", "bucket_name": "kairos-media" }]
}
```

Set a dedicated 32-byte encryption secret so `Settings -> Versions` runs in hardened mode (`encryptionKeyHardened: true`):

```bash
corepack pnpm --filter @sektor/app exec wrangler secret put SEKTOR_ENCRYPTION_KEY
```

---

## 3. Author Kairos's `apps/sektor/sektor.schema.json`

1. Set white-label brand facts (`site_name`, `site_tagline`, `logo_media_id`) so both `SiteLayout.astro` and `/admin` brand automatically.
2. Define your site's `sections` and `pages` (`home`, `products`, `branches`, `contact`, etc.).
3. Validate locally before deploying:
   ```bash
   corepack pnpm --filter @sektor/cli exec sektor validate
   ```

Cold-start bootstrap is strictly idempotent: once rows exist in D1, Sektor never overwrites edited pages, facts, or Sector records.

---

## 4. Install Stackable Sectors (`product-catalogue` + `lead-forms`)

From `/admin/store` (or via CLI with an `admin:write` Bearer token):

```bash
corepack pnpm --filter @sektor/cli exec sektor sector install product-catalogue --url https://kairosjakarta.com --token <TOKEN>
corepack pnpm --filter @sektor/cli exec sektor sector install lead-forms --url https://kairosjakarta.com --token <TOKEN>
```

- `product-catalogue` (Tier 1 Runtime): activates in D1 in `< 100 ms`, exposing `/api/public/sectors/product-catalogue`.
- `lead-forms` (Tier 2 Code Sector): activates `POST /api/sectors/lead-forms/submit` (honeypot + rate limit + HTTPS-only SSRF-guarded webhook) and its Submission Inbox in `/admin/sector/lead-forms`.

---

## 5. Ingest Local Product & Brand Media into R2

Upload an entire local asset directory with SHA-256 deduplication and emit a mapping manifest:

```bash
corepack pnpm --filter @sektor/cli exec sektor media ingest ./assets/products \
  --url https://kairosjakarta.com \
  --token <TOKEN> \
  --manifest-out ./kairos-media-manifest.json
```

---

## 6. Wire `loadPublicSector` in Astro SSR Pages

Inside any site-owned Astro route (e.g., `apps/sektor/src/pages/products.astro`):

```ts
import { env } from "cloudflare:workers";
import { loadPublicSector } from "../server/public";

const catalogue = await loadPublicSector(env, "product-catalogue");
// catalogue.records -> typed published SKU records directly from D1 (same Worker, 0 HTTP hop)
```

---

## 7. Configure Path-Scoped GitHub Actions Auto-Updates

1. Ensure `.github/workflows/sektor-upgrade.yml` is committed to your site repository.
2. Add repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, plus optional variable `SEKTOR_SITE_URL=https://kairosjakarta.com`.
3. In `/admin` -> **Settings -> Versions**, enter your GitHub repository (`owner/repo`) and a fine-grained PAT with `Actions: Read and write` permission.
4. Future upgrades snapshot D1 to R2 automatically, update **only** `corePaths` from `sektor.core-files.json`, build, deploy, and verify `GET /api/health` — with one-click atomic D1 revert if anything ever looks wrong.
