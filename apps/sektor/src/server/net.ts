/** Outbound HTTP for webhooks, stock connectors and BYOK model calls: HTTPS only, SSRF-guarded, time-boxed, no redirects. */
import { validateWebhookUrl } from "@sektor/core";
import { ApiException } from "./http";

/** Throws BAD_REQUEST (400) when a URL is not a public HTTPS address. */
export function assertPublicHttps(url: string, what = "URL"): void {
  const check = validateWebhookUrl(url);
  if (!check.ok) throw new ApiException("BAD_REQUEST", check.reason.replace(/^Webhook URL/, what).replace(/^Webhook/, what));
}

/** fetch() after the SSRF check, with a hard timeout and `redirect: "error"` so a 30x cannot bounce into a private range. */
export async function safeFetch(url: string, init: RequestInit = {}, timeoutMs = 5000): Promise<Response> {
  assertPublicHttps(url);
  return fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
}

const enc = new TextEncoder();
/** Lowercase hex HMAC-SHA256 of `body` with `secret`. */
export async function hmacSha256Hex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(body)));
  let hex = "";
  for (const byte of signature) hex += byte.toString(16).padStart(2, "0");
  return hex;
}
