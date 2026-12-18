# Sektor token benchmark

Tokenizer `o200k_base` (js-tiktoken) · generated 2026-12-18T02:46:01.744Z · commit `uncommitted` · Sektor 0.2.0

Baseline A: a fair naive 26-tool CRUD MCP. Subject B: the real `@sektor/plugin` 5-tool gateway, invoked through its private routes. Both run the same 5-step iteration on the starter's real seeded pages.

| Metric | Naive CRUD (26 tools) | Sektor (5 tools) | Δ |
| --- | ---: | ---: | ---: |
| tools/list tokens per turn | 1255 | 952 | 24.1% |
| Cold-start input tokens (step 1) | 10373 | 3913 | **62.3%** |
| Round trips | 18 | 11 |  |
| Input tokens | 29076 | 13220 |  |
| Output tokens | 4101 | 900 |  |
| Total session tokens | 33177 | 14120 | **57.4%** |
| Injected defects caught before publish | 0 / 2 | 2 / 2 |  |
| Injected defects shipped | 2 | 0 |  |
| Policy errors on live pages | DESIGN_VIOLATION@home, DESIGN_VIOLATION@home, SEO_DESCRIPTION_MISSING@launch | 0 |  |

## Steps

| # | Step | Naive trips / tokens | Sektor trips / tokens |
| --- | --- | ---: | ---: |
| 1 | Cold-start orient + add a cta-banner section | 6 / 11302 | 3 / 4169 |
| 2 | Targeted nested edit: hero headline + CTA href | 2 / 4215 | 1 / 1341 |
| 3 | Restyle + adversarial low-contrast guard | 4 / 8499 | 2 / 2908 |
| 4 | Canonical fact cascade (pro price) + pre-publish SEO hygiene | 4 / 6459 | 3 / 3515 |
| 5 | Pre-publish verification + publish | 2 / 2702 | 2 / 2187 |

## Method

- per round trip: input = tools/list definitions (re-injected every turn) + JSON-RPC response; output = JSON-RPC request. No transcript accumulation (conservative: accumulation would penalise the larger baseline payloads further).
- Injected defects: (1) a low-contrast `--token-fg` override (APCA |Lc| < 45) in step 3; (2) the launch draft ships without an SEO description. Sektor's shadow dry-run and audit flag both; the naive API has no validation tool, so its agent never sees them.
- The naive agent does read-modify-write (it re-reads the full page before each rewrite, since there are no rev guards). Its writes get minimal `{ok,id}` replies, and its 26 tool definitions are terse (~48 tokens each), which favours the baseline. Sektor's definitions are serialized exactly as the MCP SDK sends them (`draft-7`, `io: input`).
- Shipped defects come from running the real policy gate over each side's published pages after step 5.
- IDs come from a fixed-seed PRNG, so repeated runs produce identical payloads and token counts.
