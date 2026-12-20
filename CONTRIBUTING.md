# Contributing to Sektor

Unless you say otherwise, any contribution you submit is dual-licensed under **MIT OR Apache-2.0**, with no extra terms.

## Setup

Sektor needs Node.js 22.23 or newer and pnpm through Corepack.

```bash
corepack pnpm install
corepack pnpm -r typecheck
corepack pnpm -r build
corepack pnpm run test:live
corepack pnpm run test:visual
```

`test:visual` needs Chromium once: `corepack pnpm exec playwright install chromium`.

## Rules

1. **Five MCP tools.** Extend an existing tool's `mode`, `target` or `action` instead of adding a sixth.
2. **One contract.** Types and Zod schemas live in `packages/core/src/contracts.ts`. The server, admin, public site and CLI all import from it.
3. **Permissive dependencies only.** No package under a custom or restricted license.
4. **`@astrojs/cloudflare` stays on 14.x**, and `apps/sektor/wrangler.jsonc` is the only Wrangler config.
5. **No admin code on public pages.** The live smoke test fails if React, Recharts or admin modules reach a visitor.
6. **Bound parameters only.** Never build SQL from input.
