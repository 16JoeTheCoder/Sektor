# v0.4.0 canary handoff (2026-12-20)
## Live https://sektor.josefyang.com
doctor --prod exit 0; verify 100/100 on / /dashboard /about /benchmarks /docs (68-70 tok); llms, markdown OK; telemetry 202/400; waitlist 400/400/201 (test row deleted); bad branch 403; admin 302.
TODO: open /_emdash/admin/setup, create passkey (skip sample content), Settings > API Tokens: mint `mcp:tools:sektor`. Save apps/showcase/.dev.vars.production in a password manager.

## Install
U=https://github.com/16JoeTheCoder/Sektor/releases/download/v0.4.0
```json
"dependencies":{"@sektor/core":"U/sektor-core-0.4.0.tgz","@sektor/plugin":"U/sektor-plugin-0.4.0.tgz"},
"devDependencies":{"@sektor/cli":"U/sektor-cli-0.4.0.tgz"},
"pnpm":{"overrides":{"@sektor/core":"U/sektor-core-0.4.0.tgz","@sektor/plugin":"U/sektor-plugin-0.4.0.tgz"}}
```
(expand U). pnpm>=11 ignores `pnpm.overrides`: put `overrides:` in pnpm-workspace.yaml, then `pnpm approve-builds`.
SHA-256:
cli a0ae6b4c1196e762fc57264c54054cd58938c2e5494d1cfb9ba07b514905eaef
core 91b93855a813f07c4d0021cf49a36682d9262679239e3f91b7452ed893b03c67
plugin 7877b7308afed421b261ff8f45532bc0c79670bb0d3e89a013ec1cca85472ac4

## D1 (`sektor-showcase`)
Already migrated+seeded before this run; not reseeded. EmDash auto-migrates on first request and applies seed schema until setup completes. Content edits: `npx wrangler d1 execute sektor-showcase --remote --command "..."` (bookmark first: `d1 time-travel info`).

## Quirks
- Redeploy never updates existing D1 content; version strings needed manual SQL.
- Windows: CLI couldn't spawn wrangler (.bin shim); fixed. File symlinks EPERM; test guarded.
- `doctor --prod` wants EMDASH_ENCRYPTION_KEY in env/.dev.vars even when the Worker secret exists.
- Git Bash mangles `--routes /,...`; use PowerShell.
- KV/D1 names differ from prompt: existing `sektor-showcase` reused.
