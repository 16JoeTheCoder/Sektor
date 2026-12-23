# Sektor Agent: capabilities

The Agent is the chat at `/admin/operator` (also Cmd/Ctrl+J on any admin screen). It runs in the
browser: each model turn streams through the Worker proxy with your own key (BYOK), tool calls run
against the same admin API a human uses, and every turn is one checkpoint you can rewind.

Separate from the Agent, the public MCP server (`/mcp`) still exposes exactly 5 tools for outside
agents: `site_brief`, `cms_read`, `cms_patch`, `cms_verify`, `cms_memory`.

## Models (BYOK)

Profiles in Settings → AI Providers, keys AES-GCM encrypted at rest, never echoed back.

| Provider | Wire | Notes |
|---|---|---|
| OpenCode Go (default) | OpenAI chat | sends `x-opencode-session` |
| Anthropic | Messages API | |
| OpenAI | chat completions | |
| Google Gemini | native generateContent stream | |
| OpenRouter | OpenAI chat | |
| Custom | OpenAI-compatible | any https base URL (SSRF-guarded) |

Switch model per chat from the composer. Replies can be forced to any enabled site language.

## Modes (Shift+Tab cycles Plan → Auto → Bypass)

| Mode | Reads | Writes | Destructive | Protected |
|---|---|---|---|---|
| Plan | run | blocked | blocked | blocked |
| Auto (default) | run | run | asks | blocked |
| Bypass | run | run | run | blocked |
| Manual (API only) | run | asks | asks | blocked |

- **Destructive:** `sections.remove`, `pages.publish`, `blog.publish`, `seo.autoconfig`,
  `sectors.apply_template`, `stock.set`, `repo_code.commit`.
- **Protected (never runs, any mode):** anything touching sign-in, sessions, tokens or users;
  purge without backup; core-path commits unless enabled in Settings; direct commits to `main`
  unless enabled.
- Permission card choices: Allow once, Allow & switch to Auto, Reject.

### Plan mode

1. The model may only read. It investigates with read actions.
2. It must call `plan.propose` once with: a summary; every step with tool, action, target, why,
   risk, the exact arguments it will run, and the field-level before/after; every affected item;
   open questions.
3. The plan renders as a card: untick steps to skip them, Approve & run (switches to Auto), Run in
   Bypass, or type feedback and Revise.
4. On approval the plan is sent back verbatim and executed step by step; the card ticks each step
   live and ends as Done. The whole run is one checkpoint, so Rewind undoes all of it.

## Visibility (header: Low / Med / High, remembered per browser)

| | Low | Med | High |
|---|---|---|---|
| Thinking | "Thought for Ns" only | live last line, collapsed after | full text, expanded |
| Reply text | shown when the turn ends | streams with caret | streams with caret |
| Tool cards | one line, target label | args line + field diff | args + full call + result JSON |
| Token counter | hidden | shown | shown |

## Tools (12) and actions

| Tool | Read actions | Write actions |
|---|---|---|
| `pages` | list, get | create, patch (JSON Patch + `_rev`), update_section, set_seo, publish* |
| `sections` | types | add, remove*, move, block_tree (sanitized Tier B tree) |
| `sectors` | list, records | install, create_record, update_record, create_custom, apply_template* |
| `stock` | list, low | adjust, set* |
| `media` | list, get | update (alt text, focal point) |
| `blog` | list, get | create (full Markdown post, tags, SEO), update, publish* |
| `site_config` | facts, theme, i18n | update_fact, set_i18n |
| `ops` | verify, alerts, redirects, webhooks | add_redirect |
| `seo` | config, audit | set_config, fix (page), autoconfig* |
| `repo_code` | tree, read | commit* (to a branch; core paths and main locked by default) |
| `preview_inspect` | inspect (viewport, visible sections, overflow, broken images), scroll | |
| `plan` | propose (runs in the browser, ends the turn) | |

`*` = destructive. Products are `sectors` records on `product-catalogue`; every one of the 18
plugins is reachable the same way.

## What a person sees

- Claude-style chat with a code-glyph backdrop, starters, Markdown replies, copy, export to `.md`.
- Live tool cards: spinner and timer while running, result state, "Show" jumps the stage to the
  exact tab (page section, record, SKU, post, settings, repo file at the line).
- Live stage (toggle): preview at desktop/tablet/mobile, active admin tab, repo explorer; follows
  the agent unless you stray, with "return to agent".
- `@` mentions (`@page:home#hero`, `@sector:slug`, `@stock:SKU`, `@media:id`, `@repo:path`),
  click-to-target in the preview, image attach/drop (uploaded to Media and referenced).
- `/` playbooks: translate-id, seo-audit, new-promo, build-sector, restock-check, write-post,
  new-page, new-product, launch-check (each sets its mode). Custom playbooks via API.
- Worktree branch toggle: edits go to a page branch, then Merge & Publish or Discard.
- Rewind any turn; pauses after 12 steps with Continue; Stop or Esc to abort.

## Limits

- 12 tool steps per turn before a pause; 60 messages of history sent per turn (20 KB each).
- 300 messages stored per session; system prompt ≤ 24 KB; stream request ≤ 512 KB.
- Viewers cannot run the Agent. Protected actions are re-checked on the server.
- No web browsing, no email, no payments, no deploys from the Agent.

## Tested

- Mock model (`SEKTOR_MOCK_LLM=1`), real browser at 1440x900 and 390x844: plan → approve →
  run → rewind, permission card, Auto write + rewind, visibility levels, follow-along a/b/c,
  click-to-target, inspect, worktree, SEO area. Gates 3 and 5.
- Real providers: request shape and key redaction checked (Gate 3); no live model call was made.

## Ideas not built yet (to make it smarter)

1. **Self-verify loop:** after writes, auto-run `ops.verify` + `seo.audit` + `preview_inspect`
   and retry once on regressions before reporting.
2. **Site memory:** a per-site notes table the agent reads at turn start (brand voice, banned
   words, decisions), editable by the owner.
3. **Vision check:** send a preview screenshot to vision models to critique layout and contrast.
4. **Sub-agents:** fan out read-only research (e.g. audit 50 posts) in parallel, merge results.
5. **Scheduled agents:** cron triggers that run a playbook (weekly SEO, daily low stock) and
   leave a plan for approval instead of acting.
6. **Diff review for repo commits:** side-by-side code diff with per-hunk accept.
7. **Cost meter:** per-profile price table, per-turn cost, monthly budget cap.
8. **Model routing:** cheap model for reads and plans, strong model for writing posts.
9. **Content calendar:** blog drafts with publish dates the agent proposes and you approve.
10. **Analytics tool:** read page views and search queries so SEO fixes target real traffic.
11. **Import tool:** paste a URL or CSV and map it to pages or plugin records.
12. **Undo preview:** show what Rewind would restore before pressing it.
