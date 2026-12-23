# Build log (v2.2.0)

Working log that keeps the agent on track across passes.

## Pass 0 — 2026-12-23
- Baseline: `corepack pnpm -r typecheck` 0 errors (123 files). Playwright's browser download is blocked in the cloud box; tests accept `SEKTOR_CHROMIUM_PATH` (used `@sparticuz/chromium`).
- Versions 2.1.0 → 2.2.0 (workspace, `APP_VERSION`, release manifest, core-files).
- Contracts frozen: themes (4 + aliases + custom), i18n, templates, stock, connectors, alerts, sidebar, Operator, Tier A/B/C, repo API, preview messages, route map (interface merge).
- D1 DDL: 13 tables, 3 guarded ALTERs, bootstrap schema version 3.
- Registry expanded to 18 Sectors with verified canonical SHA-256.
- Landing schema: 12 new section types (10 Tier A primitives + `block-tree` + `sector-matrix`), new home page in 6 acts.
