# Sektor

A complete CMS in one Cloudflare Worker. The public site, admin, media library, REST API and a five-tool MCP server ship as a single deploy that fits the Workers Free plan.

![The Sektor page studio: variable controls beside a live page preview](apps/sektor/public/images/studio.png)

## How it fits together

| Path | What it holds |
|---|---|
| `packages/core` | Contracts, field validation, JSON Patch, APCA contrast, launch score, image parsing, noise filter, branch merge. Pure TypeScript. |
| `packages/cli` | The `sektor` command |
| `apps/sektor` | The Worker: Hono for the API, MCP and media, Astro 7 for public pages, React 19 for the admin |

Every section on a page declares its fields in `apps/sektor/sektor.schema.json`. The public page reads those fields and the admin builds its form from the same list, so the two stay in step.

## Run it locally

You need Node.js 22.23 or newer. Nothing is sent to Cloudflare.

```bash
corepack pnpm install
corepack pnpm -r build
corepack pnpm --filter @sektor/app run preview
```

Open `http://localhost:8787/admin` and create the owner account. The first start fills the database with a sample site and 14 days of sample telemetry, which the dashboard labels as such.

## Deploy it

```bash
corepack pnpm install
corepack pnpm -r build
cd apps/sektor && npx wrangler login
npx wrangler deploy --domain your-site.example
```

Wrangler creates the D1 database, KV namespace and R2 bucket on the first deploy. R2 must be enabled once in the Cloudflare dashboard.

Open `/admin` **as soon as the deploy finishes**: the first person to reach it creates the owner account.

## Modules

Dashboard, Pages, Media, Blog, Settings and Agents are built in. To add your own, use Settings, then Register custom module, or call the API:

```bash
curl -X POST https://your-site.example/api/modules \
  -H "Authorization: Bearer $SEKTOR_TOKEN" -H "Content-Type: application/json" \
  -d '{"slug":"catalogue","label":"Catalogue","icon":"Package","fields":[{"key":"sku","label":"SKU","type":"text","required":true}]}'
```

It appears in the sidebar at once, with search, table and card views, and validated entries at `/api/modules/catalogue/records`.

## Connect an agent

Create a token with the `mcp:tools:sektor` scope in Agents, then Connect. The server is at `/mcp`.

| Tool | Use |
|---|---|
| `site_brief` | The whole site in at most 380 tokens |
| `cms_read` | Read one page, post, record or setting |
| `cms_patch` | Change content with JSON Patch. Supports dry runs and branches. |
| `cms_verify` | Score the site, a page or the theme |
| `cms_memory` | Decisions, facts, branches, history and rollback |

Each committed edit is recorded with the steps to reverse it.

## Command line

```bash
node packages/cli/dist/sektor.mjs validate
node packages/cli/dist/sektor.mjs doctor --url https://your-site.example
```

`sync`, `media ingest` and `init-module` are also there. Run the command with no arguments for help.

## Checks

```bash
corepack pnpm -r typecheck
corepack pnpm run test:live
corepack pnpm run test:visual
```

`test:live` boots the built Worker and exercises auth, publishing, media, modules, MCP and the noise filter. `test:visual` walks the admin and the public site in a local Chromium at desktop and mobile sizes.

## License

MIT or Apache 2.0, whichever you prefer. The EmDash-based version is preserved at the `v0.4.0-archive` tag.
