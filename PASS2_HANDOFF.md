# Sektor Pass 2 Handoff

Stack as in PASS1_HANDOFF (adapter 14.x). Use `corepack pnpm`.

**Benchmark** (`o200k_base`, `apps/benchmark/results/latest.json`, deterministic). Naive 26-tool CRUD vs Sektor 5-tool:
- tools/list per turn: 1255 / 952
- cold start: 10373 / 3913 (−62.3%)
- session: 33177 / 14120 (−57.4%), 18 / 11 trips
- injected defects caught: 0 / 2; shipped: 2 / 0

**Budgets:**
- L0 brief: 310 tokens (359 with repair alerts; ceiling 420)
- beacon: 984 B gzip
- oracle report: 68–73 tokens
- repair packet: 175 tokens
- islands: 1.23 KB and 0.31 KB gzip (shared runtime 68.16 KB); no admin code in public chunks

**MCP tools:** still 5, exposed as `sektor__site_brief|cms_read|cms_patch|cms_verify|cms_memory` (Pass 1 exposed `sektor__sektor_*`; fixed).
- read: `branch`, `schemas[]`
- patch: `branch`, shadow `dryRun`
- verify: `branch`, `visual_audit`
- memory adds: `forget`, `branch_{create,list,preview_url,diff,merge,discard}`, `sentinel_{list_packets,resolve_packet,open_pr}`, `bandit_{create,status,promote}`, `flight_{sessions,rollback}`, `operator_run`

**New D1 tables:** `sektor_` + slug_index, brain_tombstones, branches, branch_entries, sentinel_events, repair_packets, snapshots, session_budget, bandit_experiments, bandit_stats, proposals.

**Optional paid bindings:** SEKTOR_COORDINATOR (DO), SEKTOR_VECTORIZE+AI, BROWSER, SEKTOR_WORKFLOW, SEKTOR_ANALYTICS. Helper var: CF_IMAGES_DELIVERY_URL.

**Exports:**
- core: `threeWayMergePage`, preview tokens, `simulateShadowPatch`, `buildCausalRollbackPlan`, `clusterEvents`, `synthesizeRepairPacket`, `computeBanditAllocation`, `formatOracleTokenBudget`
- plugin: `createAdapterRegistry`, `SektorSiteCoordinator`, `/testing`
- CLI: `verify`, `doctor`

**Gates (all green):**
- core 22/22
- pass1-e2e 8/8
- pass2-e2e 10/10
- beacon 2/2
- live smoke 18/18
- validate, doctor 8/8, verify 100/100 (defect fixture exits 1)

**Pass 3:**
- [ ] `apps/showcase` reading `results/latest.json`
- [ ] D1 waitlist
- [ ] 5-tool sandbox
- [ ] Editorial inbox + diff UI
