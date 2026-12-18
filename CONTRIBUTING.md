# Contributing to Sektor

Thank you for contributing to Sektor (`https://github.com/16JoeTheCoder/Sektor`).

## Dual License for Contributions

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in Sektor is dual-licensed under **MIT OR Apache-2.0** (matching `LICENSE-MIT` and `LICENSE-APACHE`), without any additional terms or conditions.

## Workspace Setup

Sektor uses `pnpm` via Corepack and requires Node.js `>= 22.23`:

```bash
corepack pnpm install
corepack pnpm -r typecheck
corepack pnpm -r test
corepack pnpm -r build
```

## Architectural Rules

1. **Exact 5-Tool MCP Ceiling:** Never add a 6th MCP tool. Extend capabilities through existing `action` / `mode` parameters or private `/_emdash/admin` routes.
2. **Keep Core Engine Pure `MIT OR Apache-2.0`:** Never add `gsap` or any non-OSI-licensed package to `@sektor/core`, `@sektor/plugin`, `@sektor/cli`, or `@sektor/starter`.
3. **Pinned Cloudflare Adapter:** Keep `@astrojs/cloudflare` pinned to `14.x` (`14.4.11`) and use `wrangler.jsonc` exclusively (no `wrangler.toml`).
4. **5-File Section Convention:** Every section under `src/sections/<type>/` must include `schema.ts`, `Component.astro`, `Preview.tsx`, `defaults.ts`, and `migrate.ts` with full TypeScript parity.
5. **EmDash Hook-Bypass Discipline:** Any direct plugin SQL write via `getDb()` must explicitly refresh `sektor_facts_refs`, `sektor_slug_index`, and invalidate the KV `L0` brief cache.

## Required Pre-PR Verification Gates

```bash
corepack pnpm -r typecheck
corepack pnpm -r build
corepack pnpm -r test
corepack pnpm --filter @sektor/starter exec sektor validate --json
corepack pnpm --filter @sektor/starter exec sektor doctor --json
corepack pnpm --filter @sektor/showcase exec sektor validate --json
corepack pnpm --filter @sektor/showcase exec sektor doctor --json
corepack pnpm --filter @sektor/benchmark run bench
```
