# Sektor v2.3.0 Handoff

## Metrics (2.2.0 → 2.3.0)
- Worker gzip 537 → 550 KiB. Public JS 0 KB on every public page (unchanged).
- MCP 5 tools; L0 brief 376 → 375–377 / 380 tok.
- Checkpoint per read-only turn: whole tables → 2 B; a 3-scope write turn 20.6 KB.
- D1 schema 4 → 5 (applied on first request). Core paths 14 → 19.

## Verified locally
Gates 1+2 33/33, 3 12/12, 4 5/5, unit 2/2, upgrade dry run (Sektor-Core v2.1.0 → v2.3.0, frozen install + typecheck), visual audit 92 shots at 1440x900 and 390x844 with 4 defects fixed.

## Not verified
Real LLM calls (mock only), OpenCode Go chat path, real GitHub search/commit, real Cloudflare deploy and edge cache in production.

## Release
1. Merge the PR into `main`.
2. Create GitHub Release `v2.3.0` on the merge commit.
3. `wrangler deploy --domain sektor.josefyang.com` from `apps/sektor`.

## Sektor-Core sync
1. Merge the Sektor-Core PR that updates `.github/workflows/sektor-upgrade.yml` (the workflow cannot update itself).
2. In Sektor-Core: Actions → Sektor upgrade → Run workflow with target `2.3.0`, or `gh workflow run sektor-upgrade.yml -f target_version=2.3.0`.
