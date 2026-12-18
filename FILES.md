# FILES.md

Complete file manifest (all git-tracked files). Format: `path  LOC` (lines of text, or bytes for binary).

## (root)

```
.gitignore  19L
.mcp.json  8L
PASS1_HANDOFF.md  38L
PASS2_HANDOFF.md  45L
PLAN.md  40L
package.json  26L
pnpm-lock.yaml  8886L
pnpm-workspace.yaml  10L
tsconfig.base.json  22L
turbo.json  31L
```

## apps/benchmark

```
apps/benchmark/package.json  23L
apps/benchmark/tsconfig.json  10L
```

## packages/cli

```
packages/cli/package.json  36L
packages/cli/tsconfig.build.json  10L
packages/cli/tsconfig.json  10L
packages/cli/vitest.config.ts  9L
```

## packages/core

```
packages/core/package.json  31L
packages/core/tsconfig.build.json  9L
packages/core/tsconfig.json  9L
```

## packages/plugin

```
packages/plugin/package.json  81L
packages/plugin/tsconfig.build.json  10L
packages/plugin/tsconfig.json  10L
packages/plugin/tsconfig.test.json  12L
packages/plugin/vitest.config.ts  12L
```

## templates/starter

```
templates/starter/.mcp.json  21L
templates/starter/AGENTS.md  89L
templates/starter/README.md  21L
templates/starter/astro.config.mjs  39L
templates/starter/emdash-env.d.ts  28L
templates/starter/package.json  47L
templates/starter/tsconfig.json  13L
templates/starter/wrangler.jsonc  78L
```

## apps/benchmark/results

```
apps/benchmark/results/REPORT.md  35L
apps/benchmark/results/latest.json  324L
```

## apps/benchmark/src

```
apps/benchmark/src/bench.ts  352L
apps/benchmark/src/naive.ts  161L
apps/benchmark/src/site.ts  75L
apps/benchmark/src/wire.ts  71L
```

## packages/cli/src

```
packages/cli/src/cli.ts  128L
packages/cli/src/index.ts  7L
```

## packages/cli/tests

```
packages/cli/tests/verify.test.ts  62L
```

## packages/core/src

```
packages/core/src/errors.ts  87L
packages/core/src/index.ts  34L
```

## packages/core/tests

```
packages/core/tests/core.test.ts  174L
packages/core/tests/pass2.test.ts  221L
```

## packages/plugin/src

```
packages/plugin/src/constants.ts  7L
packages/plugin/src/index.ts  75L
packages/plugin/src/plugin.ts  297L
packages/plugin/src/runtime.ts  20L
packages/plugin/src/site-config.ts  102L
packages/plugin/src/virtual-modules.d.ts  19L
```

## packages/plugin/tests

```
packages/plugin/tests/beacon.test.ts  82L
packages/plugin/tests/pass1-e2e.test.ts  438L
packages/plugin/tests/pass2-e2e.test.ts  597L
```

## templates/starter/.cms-brain

```
templates/starter/.cms-brain/blueprints.json  164L
templates/starter/.cms-brain/decisions.json  47L
templates/starter/.cms-brain/facts.snapshot.json  8L
templates/starter/.cms-brain/playbooks.json  26L
```

## templates/starter/.emdash

```
templates/starter/.emdash/migrations.json  118L
```

## templates/starter/public

```
templates/starter/public/favicon.svg  1L
templates/starter/public/og-sektor.png  3171B (binary)
```

## templates/starter/seed

```
templates/starter/seed/seed.json  276L
```

## templates/starter/src

```
templates/starter/src/env.d.ts  8L
templates/starter/src/facts.schema.ts  18L
templates/starter/src/live.config.ts  6L
templates/starter/src/middleware.ts  7L
templates/starter/src/worker.ts  7L
```

## templates/starter/tests

```
templates/starter/tests/live-runtime.smoke.ts  235L
```

## packages/cli/src/commands

```
packages/cli/src/commands/brain.ts  212L
packages/cli/src/commands/doctor.ts  202L
packages/cli/src/commands/init-section.ts  119L
packages/cli/src/commands/validate.ts  246L
packages/cli/src/commands/verify.ts  155L
```

## packages/cli/src/lib

```
packages/cli/src/lib/islands.ts  123L
packages/cli/src/lib/load.ts  12L
packages/cli/src/lib/parity.ts  78L
packages/cli/src/lib/preview.ts  130L
```

## packages/cli/tests/fixtures

```
packages/cli/tests/fixtures/defective.html  20L
```

## packages/core/src/adapters

```
packages/core/src/adapters/contracts.ts  171L
```

## packages/core/src/bandits

```
packages/core/src/bandits/thompson.ts  149L
```

## packages/core/src/branch

```
packages/core/src/branch/merge.ts  267L
```

## packages/core/src/context

```
packages/core/src/context/brief.ts  133L
```

## packages/core/src/contracts

```
packages/core/src/contracts/blueprint.ts  106L
packages/core/src/contracts/section.ts  328L
```

## packages/core/src/design

```
packages/core/src/design/apca.ts  71L
packages/core/src/design/color.ts  164L
packages/core/src/design/tokens.ts  374L
```

## packages/core/src/facts

```
packages/core/src/facts/graph.ts  348L
```

## packages/core/src/oracle

```
packages/core/src/oracle/report.ts  163L
```

## packages/core/src/pass2

```
packages/core/src/pass2/contracts.ts  247L
```

## packages/core/src/patch

```
packages/core/src/patch/pointer.ts  58L
packages/core/src/patch/rfc6902.ts  325L
```

## packages/core/src/policy

```
packages/core/src/policy/gate.ts  443L
```

## packages/core/src/sentinel

```
packages/core/src/sentinel/cluster.ts  204L
```

## packages/core/src/serialize

```
packages/core/src/serialize/markdown.ts  193L
```

## packages/core/src/telemetry

```
packages/core/src/telemetry/causal.ts  200L
```

## packages/core/src/upcaster

```
packages/core/src/upcaster/upcast.ts  101L
```

## packages/core/src/util

```
packages/core/src/util/crypto.ts  52L
packages/core/src/util/id.ts  37L
packages/core/src/util/json.ts  95L
```

## packages/plugin/src/adapters

```
packages/plugin/src/adapters/coordinator.ts  180L
packages/plugin/src/adapters/index.ts  287L
```

## packages/plugin/src/admin

```
packages/plugin/src/admin/MissionControlPage.tsx  392L
packages/plugin/src/admin/SectionComposer.tsx  316L
packages/plugin/src/admin/api.ts  11L
packages/plugin/src/admin/index.ts  19L
packages/plugin/src/admin/inspector.tsx  292L
packages/plugin/src/admin/mission.ts  57L
packages/plugin/src/admin/styles.ts  48L
```

## packages/plugin/src/bandits

```
packages/plugin/src/bandits/service.ts  228L
```

## packages/plugin/src/brain

```
packages/plugin/src/brain/sync.ts  335L
```

## packages/plugin/src/branch

```
packages/plugin/src/branch/overlay.ts  36L
packages/plugin/src/branch/service.ts  308L
```

## packages/plugin/src/cache

```
packages/plugin/src/cache/brief-cache.ts  119L
```

## packages/plugin/src/content

```
packages/plugin/src/content/pages.ts  156L
```

## packages/plugin/src/cron

```
packages/plugin/src/cron/maintenance.ts  56L
```

## packages/plugin/src/db

```
packages/plugin/src/db/driver.ts  57L
packages/plugin/src/db/node-sqlite.ts  33L
packages/plugin/src/db/repository.ts  1375L
packages/plugin/src/db/schema.ts  321L
```

## packages/plugin/src/edge

```
packages/plugin/src/edge/index.ts  295L
packages/plugin/src/edge/negotiate.ts  169L
packages/plugin/src/edge/render.ts  64L
```

## packages/plugin/src/engine

```
packages/plugin/src/engine/media.ts  86L
packages/plugin/src/engine/self-heal.ts  37L
packages/plugin/src/engine/service.ts  1421L
```

## packages/plugin/src/integration

```
packages/plugin/src/integration/index.ts  67L
```

## packages/plugin/src/mcp

```
packages/plugin/src/mcp/schemas.ts  312L
packages/plugin/src/mcp/tools.ts  208L
```

## packages/plugin/src/operators

```
packages/plugin/src/operators/runners.ts  160L
```

## packages/plugin/src/registry

```
packages/plugin/src/registry/loader.ts  264L
```

## packages/plugin/src/sentinel

```
packages/plugin/src/sentinel/beacon.ts  37L
packages/plugin/src/sentinel/github-pr.ts  82L
packages/plugin/src/sentinel/ingest.ts  178L
packages/plugin/src/sentinel/service.ts  49L
```

## packages/plugin/src/telemetry

```
packages/plugin/src/telemetry/recorder.ts  221L
```

## packages/plugin/src/testing

```
packages/plugin/src/testing/contract-host.ts  294L
```

## packages/plugin/tests/harness

```
packages/plugin/tests/harness/host.ts  2L
```

## templates/starter/src/components

```
templates/starter/src/components/PageView.astro  15L
templates/starter/src/components/SectionRenderer.astro  55L
```

## templates/starter/src/layouts

```
templates/starter/src/layouts/Base.astro  66L
```

## templates/starter/src/lib

```
templates/starter/src/lib/page.ts  58L
```

## templates/starter/src/pages

```
templates/starter/src/pages/404.astro  13L
templates/starter/src/pages/[slug].astro  14L
templates/starter/src/pages/index.astro  10L
```

## templates/starter/src/sektor

```
templates/starter/src/sektor/admin.ts  22L
templates/starter/src/sektor/site.ts  41L
```

## templates/starter/src/styles

```
templates/starter/src/styles/theme.css  75L
```

## templates/starter/src/sections/cta-banner

```
templates/starter/src/sections/cta-banner/Component.astro  30L
templates/starter/src/sections/cta-banner/Preview.tsx  20L
templates/starter/src/sections/cta-banner/defaults.ts  8L
templates/starter/src/sections/cta-banner/migrate.ts  5L
templates/starter/src/sections/cta-banner/schema.ts  17L
```

## templates/starter/src/sections/features

```
templates/starter/src/sections/features/Component.astro  27L
templates/starter/src/sections/features/Preview.tsx  31L
templates/starter/src/sections/features/defaults.ts  14L
templates/starter/src/sections/features/migrate.ts  6L
templates/starter/src/sections/features/schema.ts  28L
```

## templates/starter/src/sections/hero

```
templates/starter/src/sections/hero/Component.astro  30L
templates/starter/src/sections/hero/Preview.tsx  30L
templates/starter/src/sections/hero/defaults.ts  9L
templates/starter/src/sections/hero/migrate.ts  19L
templates/starter/src/sections/hero/schema.ts  30L
```

## templates/starter/src/sections/interactive-calculator

```
templates/starter/src/sections/interactive-calculator/Component.astro  61L
templates/starter/src/sections/interactive-calculator/Preview.tsx  39L
templates/starter/src/sections/interactive-calculator/SavingsCalculator.tsx  39L
templates/starter/src/sections/interactive-calculator/defaults.ts  11L
templates/starter/src/sections/interactive-calculator/migrate.ts  5L
templates/starter/src/sections/interactive-calculator/savings.ts  37L
templates/starter/src/sections/interactive-calculator/schema.ts  21L
```

## templates/starter/src/sections/pricing

```
templates/starter/src/sections/pricing/Component.astro  40L
templates/starter/src/sections/pricing/Preview.tsx  45L
templates/starter/src/sections/pricing/defaults.ts  29L
templates/starter/src/sections/pricing/migrate.ts  5L
templates/starter/src/sections/pricing/schema.ts  31L
```

## Summary

- Total files: 175
- Directories: `.`, `apps/benchmark`, `packages/cli`, `packages/core`, `packages/plugin`, `templates/starter`, `apps/benchmark/results`, `apps/benchmark/src`, `packages/cli/src`, `packages/cli/tests`, `packages/core/src`, `packages/core/tests`, `packages/plugin/src`, `packages/plugin/tests`, `templates/starter/.cms-brain`, `templates/starter/.emdash`, `templates/starter/public`, `templates/starter/seed`, `templates/starter/src`, `templates/starter/tests`, `packages/cli/src/commands`, `packages/cli/src/lib`, `packages/cli/tests/fixtures`, `packages/core/src/adapters`, `packages/core/src/bandits`, `packages/core/src/branch`, `packages/core/src/context`, `packages/core/src/contracts`, `packages/core/src/design`, `packages/core/src/facts`, `packages/core/src/oracle`, `packages/core/src/pass2`, `packages/core/src/patch`, `packages/core/src/policy`, `packages/core/src/sentinel`, `packages/core/src/serialize`, `packages/core/src/telemetry`, `packages/core/src/upcaster`, `packages/core/src/util`, `packages/plugin/src/adapters`, `packages/plugin/src/admin`, `packages/plugin/src/bandits`, `packages/plugin/src/brain`, `packages/plugin/src/branch`, `packages/plugin/src/cache`, `packages/plugin/src/content`, `packages/plugin/src/cron`, `packages/plugin/src/db`, `packages/plugin/src/edge`, `packages/plugin/src/engine`, `packages/plugin/src/integration`, `packages/plugin/src/mcp`, `packages/plugin/src/operators`, `packages/plugin/src/registry`, `packages/plugin/src/sentinel`, `packages/plugin/src/telemetry`, `packages/plugin/src/testing`, `packages/plugin/tests/harness`, `templates/starter/src/components`, `templates/starter/src/layouts`, `templates/starter/src/lib`, `templates/starter/src/pages`, `templates/starter/src/sektor`, `templates/starter/src/styles`, `templates/starter/src/sections/cta-banner`, `templates/starter/src/sections/features`, `templates/starter/src/sections/hero`, `templates/starter/src/sections/interactive-calculator`, `templates/starter/src/sections/pricing`
