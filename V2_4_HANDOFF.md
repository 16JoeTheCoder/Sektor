# Sektor v2.4.0 handoff

## What shipped

- **Next Pass** (Tier 2 code Sector, install from the store): a shared backlog for the next version. Anyone signed in files friction, bugs, ideas and fixes they worked out with their own AI, from any screen (header button) or from an outside agent with a personal token. Reviewers (`backlog.review`) triage, accept, rank and target a version and edit the version plan. Maintainers (`code.maintain`) export a ready-to-paste coding-agent brief and mark items shipped.
- **Memory**: notes for only you, a role, or everyone, with proposals, curators (`memory.curate`), forgetting with tombstones and a secret filter. The agent sees up to 400 tokens of note titles and writes your own memory only when you ask it to remember.
- **Knowledge index**: keyword search everywhere, optional meaning search (Workers AI + Vectorize), permission-checked citations, automatic context for each agent turn, and three new agent tools: `recall`, `memory`, `backlog` (15 tools; 14 without GitHub).
- **Access**: one policy function, capabilities on top of roles, the agent as a separate actor that never reviews, private agent chats (this fixes editors reading everyone's chats), personal "Connect your own AI" tokens.
- **Connection modes**: Standalone (no GitHub), CLI, GitHub. Experimental signed direct upgrade through the Cloudflare API, off by default.
- **Mobile**: bottom tabs, safe areas, keyboard-safe viewport, 44 px targets, and the agent's `preview_inspect.run_flow` to test flows at phone size.

## Gates

`corepack pnpm -r build`, then in a terminal at the repo root:

| Gate | Command | Result |
|---|---|---|
| 1+2 | `corepack pnpm test:live` | 33/33, L0 377 tokens |
| 3 | `corepack pnpm test:operator` | 12/12 |
| 4 | `corepack pnpm test:mcp` | 5/5, L0 375 tokens, 19 Sectors |
| unit | `corepack pnpm test:unit` | 2/2 |
| 5 | `SEKTOR_CHROMIUM_PATH=… corepack pnpm test:visual` | 92 screenshots clean |
| 6 | `corepack pnpm test:v24` | 14/14 (policy, memory, retrieval, lead-form privacy, Next Pass, injection, tokens, direct upgrade) |
| upgrade | `node tests/upgrade-workflow.test.mjs <Sektor-Core checkout> v2.4.0 --typecheck` | PASS |
| 7 | `SEKTOR_CHROMIUM_PATH=… corepack pnpm test:mobile` | 6/6 flows at 390x844 |

## Not verified

- No real LLM call and no real Workers AI/Vectorize call (mock modes).
- The direct upgrade ran end to end against a mocked Cloudflare API and a signed local fixture; the real asset and version upload calls follow Cloudflare's documented API but have not run on a live account. It stays Experimental and off.
- `RELEASE_PUBLIC_KEYS` is empty until the maintainer generates the key (SETUP.md §5), so direct upgrades refuse every release until then.

## After merge

1. Cut the `v2.4.0` GitHub Release on the merge commit (the GitHub upgrade path and the release manifest point at it).
2. Deploy as in SETUP.md. Schema 6 migrates on the first request.
3. Optional: Settings → Users → give reviewers and maintainers their capabilities; install Next Pass from the store.
