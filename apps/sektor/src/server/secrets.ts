/** AES-GCM secret storage shared by the updater, LLM profiles, stock connectors and webhooks. Plaintext never leaves. */
import { randomBytes, toBase64 } from "./random";

/** Optional string bindings read through one helper so every module trims and defaults the same way. */
export interface SektorEnvVars {
  SEKTOR_RELEASE_MANIFEST_URL?: string;
  SEKTOR_MOCK_LATEST_VERSION?: string;
  SEKTOR_ENCRYPTION_KEY?: string;
  SEKTOR_MOCK_LLM?: string;
  SEKTOR_MOCK_SYNC?: string;
  SEKTOR_MOCK_GITHUB?: string;
}
export const envString = (env: Env, key: keyof SektorEnvVars): string | undefined =>
  (env as Env & SektorEnvVars)[key]?.trim() || undefined;
export const envFlag = (env: Env, key: keyof SektorEnvVars): boolean => envString(env, key) === "1";


const fromBase64 = (text: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

const toHex = (bytes: Uint8Array): string => {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
};

const fromHex = (hex: string): Uint8Array<ArrayBuffer> => {
  const clean = hex.trim();
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
};

async function getEncryptionKey(env: Env): Promise<{ key: CryptoKey; hardened: boolean }> {
  const configured = envString(env, "SEKTOR_ENCRYPTION_KEY");
  if (configured) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(configured));
    const key = await crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
    return { key, hardened: true };
  }

  let row = await env.DB.prepare("SELECT value FROM sektor_meta WHERE key = 'updater_enc_key'").first<{ value: string }>();
  if (!row?.value || !/^[a-f0-9]{64}$/i.test(row.value)) {
    const generated = toHex(randomBytes(32));
    await env.DB.prepare(
      "INSERT OR IGNORE INTO sektor_meta (key, value) VALUES ('updater_enc_key', ?1)",
    ).bind(generated).run();
    row = await env.DB.prepare("SELECT value FROM sektor_meta WHERE key = 'updater_enc_key'").first<{ value: string }>();
  }
  const keyBytes = fromHex(row?.value ?? toHex(randomBytes(32)));
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt", "decrypt"]);
  return { key, hardened: false };
}

export async function encryptSecret(env: Env, plaintext: string): Promise<string> {
  if (!plaintext) return "";
  const { key } = await getEncryptionKey(env);
  const iv = randomBytes(12);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plaintext)),
  );
  const combined = new Uint8Array(iv.byteLength + ciphertext.byteLength);
  combined.set(iv, 0);
  combined.set(ciphertext, iv.byteLength);
  return `v1:${toBase64(combined)}`;
}

export async function decryptSecret(env: Env, stored: string): Promise<string> {
  if (!stored || !stored.startsWith("v1:")) return "";
  const { key } = await getEncryptionKey(env);
  const combined = fromBase64(stored.slice(3));
  if (combined.byteLength <= 12) return "";
  const iv = combined.slice(0, 12);
  const ciphertext = combined.slice(12);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  return new TextDecoder().decode(plain);
}


/** Last four characters for display, e.g. "…a1b2". Never more. */
export function secretHint(secret: string): string {
  const clean = secret.trim();
  return clean.length >= 8 ? `…${clean.slice(-4)}` : "…";
}
