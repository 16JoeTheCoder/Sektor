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
- **Settings → AI Providers:** add a key (OpenCode Go is the default), press Fetch models, tick the models to enable and pick a default.
- **Settings → Versions & GitHub:** connect the repo for the repo API and core upgrades.
- **Agent → MCP & API Keys:** create an MCP token for external agents (`/mcp`).

### Agentic deploy (Cloudflare)

A deploy agent with a Cloudflare API token (Workers Scripts, D1, KV, R2, Workers Routes edit on the account and zone) runs:

1. `corepack pnpm install && corepack pnpm -r build` at the repo root.
2. In `apps/sektor`: `CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… corepack pnpm exec wrangler deploy --domain <domain>`.
3. Set `SEKTOR_ENCRYPTION_KEY` once with `wrangler secret put` (generate it, never print it, keep it in the agent's vault: changing it later makes stored keys unreadable).
4. Verify: `GET https://<domain>/api/auth/status` returns 200; `GET /`, `/operator`, `/sectors`, `/architecture` and `/docs` return 200; `GET /pricing` returns 301 to `/`; a second `GET /` shows `x-sektor-edge-cache: HIT`.

D1 migrations need no command: the Worker applies the schema on the first request after a deploy. `schema_version` 6 (v2.4.0) adds capabilities, memory, the knowledge index, Next Pass and connection modes, copies old decisions into org memory, and sets sites that already have a repo to GitHub mode. The schema only moves forward; an older build never downgrades it.
5. Report the URL and tell the owner to claim `/admin` now.

Do not commit generated ids into `wrangler.jsonc`, add a `wrangler.toml`, or change `SEKTOR_PBKDF2_ITERS` (25000).

## 3. Firebase

Sektor does not use Firebase: no Firebase account or project is assumed, and none is needed. Its runtime needs D1, KV and R2 bindings, which only Cloudflare Workers provide.

### Agentic deploy (Firebase)

A deploy agent holding Firebase credentials should do nothing for Sektor: do not create a Firebase project, Hosting site or Functions for it. If a Firebase Hosting site must serve the same domain, point DNS for that domain at Cloudflare instead; Firebase Hosting rewrites cannot reach a Worker.

## 4. Upgrading an existing site

See `MERGE_GUIDE.md`. Core upgrades touch `corePaths` in `sektor.core-files.json` only; `siteOwnedPaths` stay yours.

The upgrade workflow reads the target tag's own `sektor.core-files.json`, so new core paths arrive even when the site's copy is old, and it commits the upgrade back to the site's branch before deploying. It cannot update its own file (`.github/workflows/sektor-upgrade.yml`): GitHub's token may not push workflows. When the job prints a notice that the workflow differs from the tag, copy that file from the release tag by hand (or merge the PR the Sektor maintainers open) before the next upgrade. Sites on v2.2.x or older need that once before their first upgrade to v2.3.0.

## 5. v2.4.0 options

All optional; a plain deploy works without them.

### Connection modes

Settings → Versions & GitHub → Connection picks **Standalone** (no GitHub, the default for new sites), **CLI** or **GitHub**. Only GitHub mode offers the agent's code tools and the GitHub upgrade workflow. Without GitHub, code changes go to Next Pass for an outside coding agent.

The upgrade from 2.3.x to 2.4.0 itself still runs through GitHub or the CLI, because the direct path needs 2.4.0's own code.

### Knowledge index: meaning search (Workers AI + Vectorize)

Keyword search works out of the box. For meaning search, run once in a terminal at `apps/sektor`:

```bash
corepack pnpm exec wrangler vectorize create sektor-kb --dimensions=768 --metric=cosine
corepack pnpm exec wrangler vectorize create-metadata-index sektor-kb --property-name=scope_key --type=string
```

Add two bindings to `apps/sektor/wrangler.jsonc`, deploy, then turn on meaning search in Settings → Memory:

```jsonc
"ai": { "binding": "AI" },
"vectorize": [{ "binding": "VECTORS", "index_name": "sektor-kb" }],
```

Sektor caps itself at 8,000 Workers AI neurons a day and 5,000 vectors, inside the free tiers.

### Raw D1 exports

`wrangler d1 export` refuses databases with virtual tables, and the index uses one (`sektor_kb_fts`). Prefer Sektor's own backup (Settings → Versions, or `sektor backup --out file.json`), which leaves the rebuildable index out. For a raw export, drop the table first; the Worker recreates and refills it on its next run:

```bash
corepack pnpm exec wrangler d1 execute sektor-v2 --remote --command "DROP TABLE sektor_kb_fts"
corepack pnpm exec wrangler d1 export sektor-v2 --remote --output sektor.sql
```

### Direct upgrade through Cloudflare (experimental, off)

Turn it on in Settings → Versions & GitHub → Connection, and save a Cloudflare account id, Worker name and an API token with Workers Scripts edit there. Each later upgrade downloads the signed release, backs up D1, uploads a new Worker version without deploying it, tests it on its preview URL (turn on preview URLs for the Worker) and goes live only when you press Promote. It rolls back if the live site does not answer.

It trusts only releases signed by a key compiled into the running version. Maintainer, once: run `node scripts/make-release.mjs --keygen` in a terminal at the repo root, paste the printed public key into `RELEASE_PUBLIC_KEYS` in `packages/core/src/release.ts`, store the private key file as the `SEKTOR_RELEASE_KEY` secret of a protected GitHub environment named `release` (and its id as the `SEKTOR_RELEASE_KEY_ID` variable), then delete the file. Publishing a `v*` release runs `.github/workflows/sektor-release.yml`, which signs and uploads the files.

### Agentic deploy notes for v2.4.0

A deploy agent does nothing new for v2.4.0: deploy as above. Do not add the AI/Vectorize bindings unless the owner asks for meaning search, and never generate or handle the release signing key.
