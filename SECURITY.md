# Security policy

Please do **not** open a public issue for a vulnerability. Report it through [GitHub Security Advisories](https://github.com/16JoeTheCoder/Sektor/security/advisories/new) with steps to reproduce, the affected package and the possible impact. We aim to reply within 48 hours.

## What Sektor guarantees

1. **Passwords** are stored as PBKDF2-HMAC-SHA256 with a 16-byte random salt and 10,000 to 100,000 iterations, and compared in constant time. Repeated failures lock the account briefly.
2. **Sessions and API tokens** are stored only as SHA-256 hashes. Session cookies are HttpOnly and SameSite=Lax, and Secure over HTTPS.
3. **Cookie mutations** need a same-origin `Origin` header.
4. **MCP access** needs the `mcp:tools:sektor` scope, or a signed-in owner or editor on the same origin.
5. **JSON Patch** rejects `__proto__`, `constructor` and `prototype`, and is capped at 64 operations and 128 KB.
6. **The audit log** records argument key paths only, never values.
7. **Uploads** are identified by their bytes, capped at 10 MB, and served with `nosniff`. SVG files with scripts or external references are refused, and served SVGs are sandboxed.
8. **Branch previews** need a signed link that expires, and are never indexed.
9. **Public pages** send `X-Frame-Options: SAMEORIGIN`.
