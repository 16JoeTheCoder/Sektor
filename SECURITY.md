# Security Policy

## Reporting a Vulnerability

Please do **not** open public GitHub issues for security vulnerabilities.
Report suspected security issues privately via GitHub Security Advisories at:
`https://github.com/16JoeTheCoder/Sektor/security/advisories/new`

Include reproduction steps, affected package (`@sektor/core`, `@sektor/plugin`, `@sektor/cli`, or `apps/showcase`), and potential impact. We aim to acknowledge reports within 48 hours.

## Core Security Invariants

1. **Key-Only Audit Logging (`sektor_audit_log`):** Every MCP and admin invocation logs only argument key paths — never raw user or prompt values.
2. **Prototype-Pollution Defense:** RFC 6902 pointer parsing (`@sektor/core`) and `formatHumanDiff()` strip and reject `__proto__`, `constructor`, and `prototype` segments.
3. **Scoped MCP Access (`mcp:tools:sektor`):** All 5 MCP tools sit behind private EmDash POST routes requiring explicit RBAC permissions (`content:read_drafts`, `content:edit_any`, `content:publish_any` role >= 40).
4. **Signed Branch Previews:** D1 copy-on-write branch preview links require Web Crypto HMAC-SHA256 signatures with expiration timestamps (`?branch&exp&sig`), return `403` on tamper/expiry, and force `X-Robots-Tag: noindex, nofollow`.
5. **CSS Injection & APCA Guardrails:** Theme Studio (`sektor_theme_state`) and section overrides reject raw `url()`, `expression()`, `javascript:`, and malformed CSS declarations while enforcing APCA-W3 contrast thresholds.
6. **Zero Server-Side BYO Credentials:** The `/dashboard` BYO-Worker connector in `apps/showcase` stores user-supplied Worker URLs and Bearer tokens strictly in browser `sessionStorage` and never persists them to D1 or server logs.
7. **Admin Bundle Purity:** `/_emdash/admin` UI (`MissionControlPage`, `ReviewInboxTab`, `VisualDiffViewer`, `ThemeStudioTab`, `ConnectAgentTab`, `SectionComposer`) is verified by CI (`sektor validate`) to never leak into public visitor chunks.
