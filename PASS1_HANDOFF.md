# Sektor Pass 1 Handoff

**Versions:** emdash+@emdash-cms/cloudflare 1.8.0, astro 7.5.2, @astrojs/cloudflare 14.4.11, react 19.3.1, tailwind 4.3.5, zod 4.6.7, wrangler 4.175, TS 6.0.3, Node 22.24.

**EmDash quirks:**
- Adapter pinned to 14.x because v15 rejects wrangler.jsonc. Images: passthrough.
- Tools need a private POST route + permission; exposed as `sektor__<tool>` after admin enables them; tokens need `mcp:tools:sektor`.
- Plugin writes skip save hooks, so Sektor indexes facts itself. SQL via `getDb()`.

**APIs:**
- core: `defineSection`, `upcastSection`, `applyPatch`, `diffDocuments`, `apcaContrast`, `validateTokenOverrides`, `defineFactsSchema`, `computeFactCascadePatches`, `evaluatePolicy`, `compileSiteBriefL0`, `serializePageToMarkdown`, `generateLlmsTxt`.
- plugin: `sektorDescriptor`, `sektor()`, `createSektorPlugin`, `createSectionRegistry`, `sektorEdgeMiddleware`.

**MCP tools:**
- `site_brief{forceRefresh?}`
- `cms_read{target,slug,sectionId,depth,intent,mediaFilter}`
- `cms_patch{mode:patch|restyle|reorder|blueprint|batch,expectedRev,reason,dryRun}`
- `cms_verify{slug,action,expectedRev}`
- `cms_memory{action,query,scopeSlug,payload}`

**D1 tables:** sektor_meta, sektor_memory_{decisions,episodes,playbooks,fts}, sektor_facts, sektor_facts_refs, sektor_media_index, sektor_blueprints, sektor_audit_log, sektor_locks.

**`SektorAdapterRegistry` seams:** lock (SQL lease now, Durable Objects later), vectorMemory, visualOracle, workflow, telemetry.

**Gates:**
- Typecheck 0 errors. Build clean.
- `sektor validate`: exit 0. Lowest APCA pair Lc 79.9.
- Islands: React 1.22 KB gz, script 0.31 KB, shared runtime 68.16 KB. No admin code in public chunks.
- L0 brief: 296 tokens.
- Tests: 12 core, 8/8 e2e.

**Edge cases:**
- e2e runs on an EmDash contract host. The real-runtime check was a manual smoke test.
- Seed pages have no SEO.
- Brain sync does not propagate deletes.
- Slug lookup scans the whole collection.

**Pass 2:** showcase, benchmark, D1 branching, Edge Sentinel, Bandits.
