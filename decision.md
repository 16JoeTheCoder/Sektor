# Decisions (v2.2.0)

Short record of choices made mid-build, newest last.

- **Branch, not local main.** The cloud container is disposable, so work happens on `claude/sektor-v2.2.0` with the requested checkpoint commits and ends in a PR to `main` (not merged).
- **Legacy theme aliases.** `slate-blue`, `obsidian-carbon` → `obsidian-ember`; `midnight-cobalt` → `forest-terminal`; `architectural-vellum`, `crisp-paper` → `nordic-vellum`. Stored values keep working; the API answers with the canonical id.
- **Themes differ beyond colour.** Each built-in also carries a corner radius and a type personality (grotesk, sans, mono) so the four presets are unmistakable.
- **Tier A primitives are section types.** They are declared in `sektor.schema.json` like any section and rendered by core components in `src/components/sektor-blocks/**`. `cta-banner` and `pricing-cards` keep their v2.1 field keys, so existing pages keep rendering.
- **Localized values.** `{ "$i18n": { "en": "…", "id": "…" } }` inside props; plain strings mean "same in every locale". No duplicated `(EN)/(ID)` fields.
- **Core vs site for Sectors.** Official code Sectors (`lead-forms`, `stock-manager`, `redirects-manager`, `webhooks-automation`) and both registries are core; site Sectors live in `src/sectors/custom/**` and are picked up through `custom/server.ts` and `custom/admin.ts`.
- **Product catalogue has no tyre lock-in.** Its base fields are generic; verticals come from Industry Templates.
- **Mockups.** Josef sent three mockups mid-run. They live in the gitignored `sektor-landing-design/` and are used as inspiration, not copied.
- **Provider defaults are editable.** Preset base URLs and default model names in `LLM_PROVIDER_PRESETS` only prefill the form.
- **Landing ships no JS.** The v2.1 interaction script now loads only from the four legacy sections that need it (hero console, Sector rack, tools rail, schema preview). Pages built from Sektor blocks ship 0 KB.
- **Hero stat shows the L0 ceiling (380), not a measured count.** The measured brief moves with installed Sectors (373-380); the fact `briefBudget` is the stable promise.
- **Localized values always collapse.** Public pages resolve `$i18n` even when i18n is off, so turning languages off never prints raw objects.
- **Firebase is not used.** Sektor needs D1/KV/R2 bindings that only Workers provide; SETUP.md tells a Firebase-holding deploy agent to do nothing for Sektor.
- **Release cutover order.** Merging publishes `release-manifest.json` with `latest: 2.2.0`, so the `v2.2.0` GitHub Release should be cut on the merge commit right after.

## v2.2.1 round (landing, pages, upgrade, agent, SEO)

- **Still v2.2.0.** PR #1 merged but was never released, so this PR completes 2.2.0 instead of bumping; cut the `v2.2.0` Release after this merges.
- **Upgrade 404 root cause.** The repo and workflow exist and are public, so a 404 on dispatch means the saved token cannot see the configured repo (wrong owner/name, or a fine-grained token that did not select it). It would then fail anyway because no `v2.2.0` tag exists yet. Fix: a preflight (`POST /api/versions/github/check`) runs before every dispatch and names the exact failing step; the drawer shows a 6-step walkthrough and a manual CLI path.
- **Modes: Plan, Auto, Bypass.** Shift+Tab cycles those three. `manual` stays in core and the API (stricter Auto for scripts and old sessions); old sessions saved as manual open in Auto.
- **Plan is a tool, not prose.** `plan.propose` carries steps (tool, action, target, why, risk, exact args, field before/after), affected items and open questions. It runs in the browser, ends the turn, and nothing writes until Approve. Approve switches to Auto (or Bypass) and sends the plan back verbatim; unticked steps are skipped.
- **Visibility is display only.** Low/Med/High changes what the chat shows (thinking, streamed text, call detail); the model and the stored session are the same at every level.
- **12 Operator tools.** Added `seo` and `plan`; `pages` gained `create` and `set_seo`. The public MCP surface is unchanged at 5 tools.
- **SEO lives in core.** `sektor_seo_config` (SCHEMA_VERSION 4), `/robots.txt`, `/sitemap.xml`, audit/autoconfig/fix API, JSON-LD in `SiteLayout`. `seo.autoconfig` counts as destructive (asks in Auto) because it rewrites many drafts at once.
- **SiteLayout is site-owned.** Existing sites get the SEO API and admin on upgrade, but the JSON-LD/title-template head tags only after they take the new `SiteLayout.astro` (noted in the upgrade guide).
- **L0 brief reserves room.** The core brief now leaves space for the stock, locale and Sector lines so the extra pages never push them out (376/380).
- **No real LLM call was made.** No provider key exists in this environment; every agent path was tested with `SEKTOR_MOCK_LLM`, which streams paced deltas so the UI is exercised as with a real provider.

## v2.3.0

- **Manual redirects everywhere.** Workers reject the "error" redirect mode at runtime, so `safeFetch` uses `redirect: "manual"` and throws a 400 on any 3xx. GitHub, BYOK streams and lead-form webhooks now go through it; the CLI refuses 3xx too so a token never follows a redirect.
- **Upgrade reads the upstream manifest.** The workflow runs `git checkout TAG -- sektor.core-files.json` first, pulls every upstream core path (failing if one is missing from the tag), deletes files the tag removed under core paths, then checks the upstream `siteOwnedPaths`. It now also commits what it staged; before, it deployed without committing, so the next push from `main` would have reverted the upgrade.
- **Core paths grew from 14 to 19.** A real v2.1.0 → v2.3.0 dry run (tests/upgrade-workflow.test.mjs on a Sektor-Core copy) failed typecheck: `sektor-blocks` imports `Actions.astro`, `Picture.astro` and landing art, and the registries import `sectors/custom`. Fix: blocks art moved into `sektor-blocks/art`, `worker.ts` + `Actions`/`Icon`/`icons`/`Picture` became core, and `seedIfMissingPaths` copies `sectors/custom` only into sites that lack it. After that the upgraded copy installs with the frozen lockfile and typechecks with 0 errors.
- **Workflow self-update is manual.** `GITHUB_TOKEN` cannot push `.github/workflows/*`, so the job never touches its own file and prints a notice when it differs from the tag.
- **Playbooks are seeded by bootstrap.** A `playbooks_hash` meta row re-seeds once when a deploy changes the built-in text; `GET /api/operator/playbooks` is read-only.
- **Checkpoints are copy-on-write by row.** `begin` inserts `'{}'`; the tool runner calls `ensureScopeSnapshotted` before the first mutating call per scope (page slug, post slug, record id or sector records, SKU, fact key, theme, i18n/SEO config, redirect). Restore runs newest capture first so an earlier row capture wins over a later whole-table one; stock movements written after the turn began are deleted for restored SKUs. Pre-2.3 whole-table snapshots still rewind. Branch writes are not captured (the branch is the sandbox). Webhook and repo changes are not rewindable, as before.
- **In-process tool dispatch, two tiers.** Pages, sections, theme, facts lookups, stock lookups, verify and repo call services directly. Sectors, media, blog, SEO, redirects and webhooks still go through their Hono routes, but in-process via `app.fetch` with the principal attached to the Request object (WeakMap in auth.ts), so there is no cookie hash, session JOIN or CSRF check per call and their validation/audit/webhooks stay in one place. A full service refactor of those six domains would roughly double the change for little CPU gain; recorded here rather than hidden.
- **Isolate caches.** SiteContext keyed by `content_version` (+ 60 s ceiling), AES key per secret/D1 binding, redirects 30 s in front of KV. Edge HTML cache keys on URL + locale + `content_version`; skips previews, branches, signed-in requests, Set-Cookie and non-200.
- **Multi-model profiles.** `enabled_models_json` + `default_model` (the legacy `model` column mirrors the default). Presets pick no model; OpenCode Go's base URL moved to `https://opencode.ai/inference/go/v1` per opencode.ai/docs/go (Dec 2026). Its chat path is assumed OpenAI-style `/chat/completions`; not verified against a live key.
- **Compaction lives in core** (`compactToolResult`) so it is unit-tested without the Worker.
- **One Agent entry.** `/admin/agent` (Chat), `/agent/mcp` (MCP & API Keys: telemetry, playground, connect), `/agent/history[/branches|/sentinel]`. The nav id stays `agents` so saved sidebar order and the built-in module switch carry over; `/admin/operator` and `/admin/agents/*` redirect.
- **No autofill on AI Providers.** The key field is `type="text"` with CSS disc masking plus `autocomplete="new-password"` and the 1Password/LastPass/Bitwarden ignore attributes, so password managers never see a login form; Base URL uses `name="sektor_endpoint_uri"`.
- **Composer owns its text.** `OperatorComposer` is memoised with an imperative handle (set/insert/focus); height comes from `field-sizing: content` with a rAF fallback. Deltas flush once per frame; tool timers tick at 2 Hz (1 Hz after 10 s).
- **Inspect Viewport** opens the stage, waits two frames for layout, then the existing ready handshake (5 s) and shows a diagnostic card with Send to Agent, or a plain failure card.
- **Five pages, not eight.** Home, Operator, Sectors, Architecture, Docs. How it works became Architecture, the plugin store became Sectors (per-plugin pages stay at `/plugins/<slug>`), Pricing and About folded into Home (Sektor is free). Old slugs 301 so links and search results keep working.
- **Docs is one page with a sticky contents rail** (`doc-hub` block), not a docs site: seven chapters, zero JS except one inline copy-button script; agents get `/llms.txt` and `/llms-full.txt`.
- **Blueprint no longer clips.** The old scan animation used `clip-path`, which cut the art at rest in short viewports. It now fades and rises over `entry 0%–55%` and is fully visible once in view.
- **Tier filter is CSS only** (`:has()` on radios); no JS shipped to public pages.
- **CSS pruning: nothing removed.** A selector audit found no dead rules; the unmatched ones are built at runtime (`data-tier`, locale and state classes). Removing them would break the filter and i18n.
- **The landing zip was inspiration only**: borrowed the mono `NN · Label` eyebrows and a few headline lines; kept the existing theme, type and art.
- **Audit defects fixed (Pass 5):** headline wipe left headings half-clipped at rest (range now `entry 0%–100%`); Docs agent-note links picked up nav styles (selector scoped); mobile Agent tabs wrapped onto two lines and the empty chat auto-scrolled past the welcome (tabs scroll in one row; scroll only once there is content); composer send button dropped to the left when the stage was open (`ml-auto`).
- **Worker size 550 KiB gzip** (was 537 KiB in 2.2.0), within Workers Free.
