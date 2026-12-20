# AGENTS.md — working on a Sektor site

Sektor is a typed-section CMS on EmDash + Cloudflare Workers. Every page is a `Section[]`
JSON document validated by Zod, APCA contrast rules and a 7-check policy gate.

## 1. The Two-Lane Rule (pick one lane per task)

| Lane | When | How |
| --- | --- | --- |
| **Code lane** (this repo, Git) | New section types, schema changes, layout/CSS, theme tokens | Edit `src/sections/<type>/`, run `pnpm sektor validate`, commit, deploy with Wrangler |
| **Content/Design lane** (live MCP) | Copy, ordering, restyles, new pages, facts, publishing | Only the 5 `sektor__*` MCP tools on `/_emdash/api/mcp` — never raw SQL, never full-page rewrites |

Never edit live content by changing seed files, and never change schemas through MCP.

## 1b. Hard Anti-Drift Rules (Mandatory)

Coding agents MUST follow these zero-drift invariants so `/_emdash/admin` and Git never diverge:

1. **NEVER create hardcoded content pages under `src/pages/*.astro`.** Every marketing, landing, or editorial route MUST be a DB-backed `Section[]` document served through `src/pages/[slug].astro` (or a route explicitly loading via `loadPage`, `getEmDashEntry`, or `getEmDashCollection`). Creating a static `src/pages/<slug>.astro` hides the page from `/_emdash/admin` and fails `sektor doctor`.
2. **NEVER drop CMS images directly into `public/` without ingesting them.** Any raster/SVG asset placed in `public/` (outside `favicon.*` and `og-*.png`) is invisible to EmDash Media and fails `sektor doctor`. Always run:
   ```bash
   pnpm sektor media ingest ./public --rewrite-public
   ```
   to upload/register assets in EmDash Media + `sektor_media_index` and rewrite `/images/*` or `/assets/*` paths automatically.
3. **Sync explicitly instead of overwriting:** Pull live D1 edits with `pnpm sektor sync pull`, push reviewed local seed updates with `pnpm sektor sync push` (conflict-safe; exits `1` on two-way drift unless `--force`; remote `--url` sync/media calls require an EmDash API token with the `admin` scope), and check cutover readiness with `pnpm sektor deploy --preflight`.
4. **Rescuing legacy static pages:** Run `pnpm sektor adopt` to ingest `public/` images and generate non-destructive draft `Section[]` proposals in `.sektor-adopt/draft-pages.json` without mutating source `.astro` files.

## 2. The 5-tool token-saving loop (Content lane)

EmDash exposes plugin tools as `sektor__<name>` on `/_emdash/api/mcp`. One-time setup by an
admin: enable plugin MCP tools (`/_emdash/admin` → Plugins → Sektor, or
`PUT /_emdash/api/admin/plugins/sektor/mcp {"enabled":true}`), then issue an API token with the
`mcp:tools:sektor` scope (plus `content:read`/`content:write`). Without the scope calls return
`INSUFFICIENT_SCOPE`.

1. `sektor__site_brief {}` → <=420-token L0 capsule: routes, `--token-*` keys, section catalog, fact keys, alerts, blueprints. Read it once per session.
2. `sektor__cms_read { target:"page", slug, depth:"L1" }` → outline with `_rev` and a JSON Pointer (`ptr`) per section.
3. `sektor__cms_read { target:"section", slug, sectionId, depth:"L2" }` → that ONE section + its JSON Schema. Use `L3` to add scoped memory + resolved facts when intent matters.
4. `sektor__cms_patch { mode:"patch", slug, expectedRev, ops:[RFC 6902…], reason }` → saves a **draft** only. Other modes: `restyle` (whitelisted `--token-*` → `var(--color-*)` or palette key), `reorder`, `blueprint`, `batch`. Use `dryRun:true` to preview.
   - `CONFLICT` → re-read L1, rebase ops on the new `_rev`.
   - `VALIDATION_FAILED` → apply the returned `fix` ops / pointers; nothing was saved.
5. `sektor__cms_verify { slug, action:"audit" }` → score + violations. `preview_diff` before asking a human; `publish` only with explicit approval (needs editor rights; the gate runs again).

Rules: always pass `expectedRev`; one `batch` beats many single patches; never paste raw hex
colors (use `var(--color-…)` or palette keys like `"lime"`); keep `reason` short and specific —
it becomes episodic memory.

### Pass 2 actions (same 5 tools)

- Branches: `cms_memory { action:"branch_create", payload:{ branch, pages } }`, then `cms_read`/`cms_patch` with `branch` (production untouched), `branch_preview_url` (signed, noindex), `branch_diff` (3-way), `branch_merge`, `branch_discard`.
- Safety: `cms_patch { dryRun:true }` returns `scoreDelta` + `reverseOpsPreview`; every commit writes a flight-recorder snapshot; `flight_sessions` / `flight_rollback { snapshotId }`. Sessions are capped at 10 pages / 256 KB (`BLAST_RADIUS_EXCEEDED`).
- Sentinel: open repair packets show in `site_brief.repair`; `sentinel_list_packets`, `sentinel_resolve_packet`, `sentinel_open_pr`.
- Bandits: `bandit_create { slug, sectionId, variants:[{id,label,ops}] }`, `bandit_status`, `bandit_promote`.
- Operators (drafts only): `operator_run { operator:"onBlogPublishLinkDrafts"|"weekly404ToRedirectDrafts" }`.
- Visual checks: `cms_verify { action:"visual_audit" }`, or locally `pnpm verify` (Playwright) and `pnpm doctor`.

## 3. Canonical facts

Prices, emails, versions and SLAs live in `src/facts.schema.ts` (types) and D1 (values).
- Bind props: section `dataBindings` `{ "/plans/1/price": "facts.pro_price_monthly" }`, or inline `{{facts.brand_name}}` in strings.
- Change a value: `sektor__cms_memory { action:"update_fact", payload:{ key, value } }` → returns `affectedPages`, `cascadePatches` (each with `expectedRev`) and `staleReferences`. Apply bundles with `cms_patch`, or pass `applyCascade:true`.
- Then pull the snapshot into Git: `pnpm sektor brain sync --direction pull --url https://<site>` and commit `.cms-brain/`.

## 4. Authoring a new section (Code lane)

```bash
pnpm sektor init-section testimonial-wall
```

This creates `src/sections/testimonial-wall/` with all five required files:
`schema.ts` (Zod `schema` + `meta`), `defaults.ts`, `migrate.ts`, `Component.astro` (public SSR,
zero JS by default) and `Preview.tsx` (React 19 admin mirror). Rules:
- `Preview.tsx` props must be `z.infer<typeof schema>` — `sektor validate` type-checks this.
- Bumping `meta.version` requires a `migrations[newVersion]` upcaster plus a `fixtures[oldVersion]` sample.
- Only `--token-*` keys listed in `meta.allowedTokens` can be overridden by agents.
- Islands: `client:visible`/`client:idle` React 19 or a vanilla `<script>`; each ≤ 45 KB gzip (or `meta.islandBudgetKb`).

Before every commit/deploy:

```bash
pnpm sektor validate --json
```

Exit code `0` means: files complete, defaults valid, migration chains run, Preview prop parity,
theme APCA contrast, island budgets. Fix every reported item; do not bypass.

## 5. Memory (`.cms-brain/`)

`decisions.json` (rules), `playbooks.json` (procedures), `blueprints.json` (page templates),
`facts.snapshot.json`. Sync with `pnpm sektor brain sync [--direction push|pull|both] [--db <file> | --url <site>]`.
Sync never overwrites a newer conflicting entry unless you pass `--force`.

## 6. Commands

| Task | Command |
| --- | --- |
| Local dev (workerd + local D1/KV/R2) | `pnpm dev` |
| Local dev (plain Node + SQLite file) | `SEKTOR_LOCAL=1 pnpm dev` |
| Seed sample pages locally | `POST /_emdash/api/setup/dev-bypass` (dev only) or `npx emdash seed seed/seed.json -d <sqlite file>` |
| Validate | `pnpm sektor validate --json` |
| Doctor (anti-drift & cutover checks) | `pnpm sektor doctor --json` |
| Ingest `public/` images into EmDash Media | `pnpm sektor media ingest ./public --rewrite-public` |
| Two-way sync (D1 ⇄ `seed/seed.json` + `.cms-brain/`) | `pnpm sektor sync pull` / `pnpm sektor sync push` |
| Adopt legacy static `.astro` + `public/` assets | `pnpm sektor adopt` |
| Deploy preflight (offline CI-safe or `--remote` / `--execute`) | `pnpm sektor deploy --preflight --json` |
| Build | `pnpm build` |
| Deploy | `pnpm deploy` (`wrangler.jsonc` is the only Cloudflare config) |
