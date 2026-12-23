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
