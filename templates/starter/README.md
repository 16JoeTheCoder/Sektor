# @sektor/starter

Cloneable Sektor reference site: Astro 7 + EmDash 1.8 + Tailwind CSS v4 + React 19 islands on
Cloudflare Workers Free (D1 + KV + R2 + Cron). See `AGENTS.md` for the agent workflow.

```bash
pnpm install
pnpm dev                         # workerd + local D1/KV/R2 (miniflare), no account needed
SEKTOR_LOCAL=1 pnpm dev          # alternative: plain Node.js + SQLite file in .data/
curl -X POST localhost:4321/_emdash/api/setup/dev-bypass   # dev-only: admin + sample pages
pnpm sektor validate --json      # Code-lane gate
pnpm build && pnpm deploy        # wrangler.jsonc is the single config
```

Before the first deploy, create the resources and paste their ids into `wrangler.jsonc`:

```bash
npx wrangler d1 create sektor-starter
npx wrangler kv namespace create SEKTOR_KV
npx wrangler r2 bucket create sektor-starter-media
```
