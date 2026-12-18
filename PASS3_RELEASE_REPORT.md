# Sektor v0.3.0 — Pass 3 Release Report

## 1. Release Scorecard

- **Benchmarks (`o200k_base`, deterministic):** Cold start `10,373 -> 3,913` tok (`−62.3%`); 5-step session `33,177 -> 14,120` tok (`−57.4%`); schema/turn `1,255 -> 952` tok (`−24.1%`); trips `18 -> 11`; pre-publish defects caught `2/2` vs `0/2`.
- **Core Ceilings:** `5/5` MCP tools (`sektor__*`); `L0` brief `310` tok starter / `359` w/ alerts / `400–411` showcase (`<= 420`); Sentinel beacon `984 B` gz (`<= 1,024 B`).
- **`apps/showcase` Islands (excl. 68.16 KB shared React):** `BenchmarkProof` `35.33 KB`, `ControlPlane` `39.52 KB`, `McpSandbox` `39.96 KB` (+ lazy `8.03 KB` engine), `WaitlistForm` `34.58 KB` (all `<= 45 KB`); `HeroSchematic` `4.31 KB` shell + lazy `180.84 KB` Three.js wireframe past first paint; `0` admin leaks across `13` showcase & `8` starter chunks.
- **`sektor verify` (5 routes):** `/`, `/dashboard`, `/about`, `/benchmarks`, `/docs` all **`100/100`** (`68–70` tok/route, `0` desktop/mobile/ARIA defects).

## 2. Test & Gate Tally (All 7 Gates Green)

- **Unit/E2E (55/55):** `core` `28/28`, `pass1-e2e` `8/8`, `pass2-e2e` `10/10`, `pass3-e2e` `6/6`, `beacon` `2/2`, `cli` `1/1`.
- **Live Workers Smoke (41/41):** `starter` `18/18`, `showcase` `23/23`.
- **Static & CLI:** `typecheck` `0` errors (`6/6` pkgs), `build` green, `validate` + `doctor` pass on `starter` & `showcase`, `bench` byte-identical.

## 3. Licensing

- **Core (`MIT OR Apache-2.0`):** Root `LICENSE-MIT` & `LICENSE-APACHE` across all 6 workspaces.
- **GSAP Isolation:** `gsap@3.15` is strictly confined to `apps/showcase` and documented in `THIRD_PARTY_NOTICES.md`.

## 4. Deploy `apps/showcase` to `sektor.josefyang.com` (Workers Free)

```bash
cd apps/showcase
npx wrangler d1 create sektor-showcase-db
npx wrangler kv namespace create SEKTOR_KV
npx wrangler r2 bucket create sektor-showcase-media
# Paste returned database_id and KV id into apps/showcase/wrangler.jsonc
corepack pnpm --filter @sektor/showcase run build
npx wrangler deploy
```
