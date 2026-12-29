/**
 * Zero-dependency WebCrypto RS256 Cloudflare Access JWT verifier.
 * Validates Cf-Access-Jwt-Assertion against https://<teamDomain>/cdn-cgi/access/certs
 * with 1-hour in-memory (+ optional KV) JWKS caching and automatic key-rotation refresh.
 */

export interface CfAccessKvLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export interface CfAccessConfig {
  teamDomain: string;
  aud: string;
  kv?: CfAccessKvLike;
}

export interface CfAccessIdentity {
  email: string;
  sub: string;
  name?: string;
}

interface JwksResponse {
  keys?: Array<JsonWebKey & { kid?: string; alg?: string; use?: string }>;
}

interface CachedJwks {
  keys: Array<JsonWebKey & { kid?: string }>;
  expiresAt: number;
}

const JWKS_TTL_MS = 3_600_000; // 1 hour
const JWKS_TTL_SEC = 3600;
const CLOCK_SKEW_SEC = 30;
const jwksMemoryCache = new Map<string, CachedJwks>();

function normalizeDomain(teamDomain: string): string {
  return teamDomain.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function decodeJsonSegment<T>(segment: string): T | null {
  try {
    const text = new TextDecoder().decode(base64UrlToBytes(segment));
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" ? (parsed as T) : null;
  } catch {
    return null;
  }
}

async function fetchJwks(domain: string, kv?: CfAccessKvLike, forceRefresh = false): Promise<Array<JsonWebKey & { kid?: string }>> {
  const nowMs = Date.now();
  const mem = jwksMemoryCache.get(domain);
  if (!forceRefresh && mem && mem.expiresAt > nowMs) return mem.keys;

  const kvKey = `sektor:cf-access-jwks:${domain}`;
  if (!forceRefresh && kv) {
    try {
      const cached = await kv.get(kvKey);
      if (cached) {
        const parsed = JSON.parse(cached) as JwksResponse;
        if (Array.isArray(parsed.keys) && parsed.keys.length > 0) {
          jwksMemoryCache.set(domain, { keys: parsed.keys, expiresAt: nowMs + JWKS_TTL_MS });
          return parsed.keys;
        }
      }
    } catch {
      // Fall through to live fetch.
    }
  }

  const res = await fetch(`https://${domain}/cdn-cgi/access/certs`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) return [];
  const data = (await res.json()) as JwksResponse;
  const keys = Array.isArray(data.keys) ? data.keys : [];
  if (keys.length > 0) {
    jwksMemoryCache.set(domain, { keys, expiresAt: nowMs + JWKS_TTL_MS });
    if (kv) {
      await kv.put(kvKey, JSON.stringify({ keys }), { expirationTtl: JWKS_TTL_SEC }).catch(() => undefined);
    }
  }
  return keys;
}

/**
 * Verifies the `Cf-Access-Jwt-Assertion` header using WebCrypto RS256.
 * Returns `{ email, sub, name? }` on success, or `null` when absent or invalid.
 */
export async function verifyCfAccessRequest(
  req: Request,
  config: CfAccessConfig,
): Promise<CfAccessIdentity | null> {
  const jwt = req.headers.get("Cf-Access-Jwt-Assertion")?.trim();
  if (!jwt) return null;

  const domain = normalizeDomain(config.teamDomain);
  const aud = config.aud.trim();
  if (!domain || !aud) return null;

  const parts = jwt.split(".");
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];

  const header = decodeJsonSegment<{ alg?: string; kid?: string }>(headerB64);
  if (!header || header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) {
    return null;
  }

  const payload = decodeJsonSegment<{
    iss?: string;
    aud?: string | string[];
    exp?: number;
    nbf?: number;
    email?: string;
    sub?: string;
    name?: string;
  }>(payloadB64);
  if (!payload) return null;

  const expectedIss = `https://${domain}`;
  if (payload.iss !== expectedIss) return null;

  const audMatches = Array.isArray(payload.aud)
    ? payload.aud.includes(aud)
    : payload.aud === aud;
  if (!audMatches) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp <= nowSec - CLOCK_SKEW_SEC) return null;
  if (typeof payload.nbf === "number" && payload.nbf > nowSec + CLOCK_SKEW_SEC) return null;

  const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
  const sub = typeof payload.sub === "string" ? payload.sub.trim() : "";
  if (!email || !sub) return null;

  try {
    let keys = await fetchJwks(domain, config.kv, false);
    let jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) {
      keys = await fetchJwks(domain, config.kv, true);
      jwk = keys.find((k) => k.kid === header.kid);
    }
    if (!jwk) return null;

    const cryptoKey = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const sigBytes = base64UrlToBytes(sigB64);
    const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", cryptoKey, sigBytes, signingInput);
    if (!valid) return null;

    const name = typeof payload.name === "string" && payload.name.trim() ? payload.name.trim() : undefined;
    return name ? { email, sub, name } : { email, sub };
  } catch {
    return null;
  }
}

/** Clears the in-memory JWKS cache (useful in tests). */
export function clearCfAccessJwksCache(): void {
  jwksMemoryCache.clear();
}
