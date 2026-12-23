# Sektor setup and deploy

Sektor is one Cloudflare Worker (API, MCP, admin, media, Astro SSR) backed by D1, KV and R2. It fits Workers Free.

## 1. Local

Run in a terminal at the repo root (Ubuntu/WSL, macOS or PowerShell), Node 22.23+:

```bash
corepack enable
corepack pnpm install
corepack pnpm -r build
corepack pnpm --filter @sektor/app run preview   # http://localhost:8787/admin
```

## 2. Cloudflare (production)

`apps/sektor/wrangler.jsonc` is the only Wrangler config. D1, KV and R2 have no ids on purpose: the first `wrangler deploy` provisions them.

```bash
corepack pnpm install
corepack pnpm -r build
cd apps/sektor
corepack pnpm exec wrangler deploy --domain sektor.example.com
corepack pnpm exec wrangler secret put SEKTOR_ENCRYPTION_KEY   # 32+ random chars; encrypts BYOK keys, webhook secrets, GitHub token
```

Then open `https://<domain>/admin` straight away and create the owner account (the first visitor claims it).

Optional, all inside the admin after login:
- **Settings → AI Providers:** add a key (OpenCode Go is the default) to use the Operator.
- **Settings → Versions & GitHub:** connect the repo for the repo API and core upgrades.
- **Agents → Connect:** create an MCP token for external agents (`/mcp`).

### Agentic deploy (Cloudflare)

A deploy agent with a Cloudflare API token (Workers Scripts, D1, KV, R2, Workers Routes edit on the account and zone) runs:

1. `corepack pnpm install && corepack pnpm -r build` at the repo root.
2. In `apps/sektor`: `CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… corepack pnpm exec wrangler deploy --domain <domain>`.
3. Set `SEKTOR_ENCRYPTION_KEY` once with `wrangler secret put` (generate it, never print it, keep it in the agent's vault: changing it later makes stored keys unreadable).
4. Verify: `GET https://<domain>/api/auth/status` returns 200 and `GET https://<domain>/` contains "One Worker CMS".
5. Report the URL and tell the owner to claim `/admin` now.

Do not commit generated ids into `wrangler.jsonc`, add a `wrangler.toml`, or change `SEKTOR_PBKDF2_ITERS` (25000).

## 3. Firebase

Sektor does not use Firebase: no Firebase account or project is assumed, and none is needed. Its runtime needs D1, KV and R2 bindings, which only Cloudflare Workers provide.

### Agentic deploy (Firebase)

A deploy agent holding Firebase credentials should do nothing for Sektor: do not create a Firebase project, Hosting site or Functions for it. If a Firebase Hosting site must serve the same domain, point DNS for that domain at Cloudflare instead; Firebase Hosting rewrites cannot reach a Worker.

## 4. Upgrading an existing site

See `MERGE_GUIDE.md`. Core upgrades touch `corePaths` in `sektor.core-files.json` only; `siteOwnedPaths` stay yours.
