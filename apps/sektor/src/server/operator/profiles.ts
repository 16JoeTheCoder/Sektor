/** BYOK model profiles. Keys are AES-GCM encrypted at rest and never returned; only a 4-character hint is. */
import type { Hono } from "hono";
import { LLM_PROVIDER_PRESETS, llmProfileInputSchema, type LlmProfileInfo, type LlmProviderKind, type LlmWireFormat } from "@sektor/core";
import { newId, now, rows } from "../db";
import { ApiException, notFound, readBody, reply, type AppContext, type AppEnv } from "../http";
import { assertPublicHttps } from "../net";
import { decryptSecret, encryptSecret, secretHint } from "../secrets";

export interface ProfileRow { id: string; name: string; provider: LlmProviderKind; model: string; base_url: string; wire: LlmWireFormat; api_key_enc: string; key_hint: string; max_tokens: number; is_default: number; created_at: string; updated_at: string }

export const toProfile = (row: ProfileRow): LlmProfileInfo => ({
  id: row.id, name: row.name, provider: row.provider, model: row.model, baseUrl: row.base_url, wire: row.wire, maxTokens: row.max_tokens,
  isDefault: row.is_default === 1, hasKey: row.api_key_enc !== "", keyHint: row.key_hint, createdAt: row.created_at, updatedAt: row.updated_at,
});

/** Preset providers keep their documented base URL; custom ones must be public HTTPS. */
function resolveEndpoint(provider: LlmProviderKind, baseUrl: string | undefined, wire: LlmWireFormat | undefined): { baseUrl: string; wire: LlmWireFormat } {
  const preset = LLM_PROVIDER_PRESETS[provider];
  const url = (baseUrl?.trim() || preset.baseUrl).replace(/\/+$/, "");
  if (!url) throw new ApiException("BAD_REQUEST", "A custom provider needs a base URL.");
  assertPublicHttps(url, "Base URL");
  return { baseUrl: url, wire: provider === "custom" ? (wire ?? "openai") : preset.wire };
}

export async function loadProfile(env: Env, id: string | undefined): Promise<{ row: ProfileRow; key: string }> {
  const row = id
    ? await env.DB.prepare("SELECT * FROM sektor_llm_profiles WHERE id = ?1").bind(id).first<ProfileRow>()
    : await env.DB.prepare("SELECT * FROM sektor_llm_profiles ORDER BY is_default DESC, created_at LIMIT 1").first<ProfileRow>();
  if (!row) throw new ApiException("BAD_REQUEST", "Add an AI provider in Settings → AI Providers first.");
  return { row, key: row.api_key_enc ? await decryptSecret(env, row.api_key_enc) : "" };
}

const ownerOnly = (c: AppContext) => {
  const principal = c.get("principal");
  if (principal.kind === "user" && principal.role !== "owner") throw new ApiException("FORBIDDEN", "Only an owner can manage AI provider keys.");
};

export function registerProfiles(app: Hono<AppEnv>): void {
  app.get("/api/operator/profiles", async (c) => {
    const result = await c.env.DB.prepare("SELECT * FROM sektor_llm_profiles ORDER BY is_default DESC, created_at").all<ProfileRow>();
    return reply(c, "GET /api/operator/profiles", rows<ProfileRow>(result).map(toProfile));
  });

  app.post("/api/operator/profiles", async (c) => {
    ownerOnly(c);
    const body = await readBody(c, llmProfileInputSchema, 8192);
    const { baseUrl, wire } = resolveEndpoint(body.provider, body.baseUrl, body.wire);
    const id = newId("llm");
    const at = now();
    const count = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM sektor_llm_profiles").first<{ n: number }>();
    const isDefault = body.isDefault || !count?.n;
    const key = body.apiKey?.trim() ?? "";
    await c.env.DB.batch([
      ...(isDefault ? [c.env.DB.prepare("UPDATE sektor_llm_profiles SET is_default = 0")] : []),
      c.env.DB.prepare(`INSERT INTO sektor_llm_profiles (id, name, provider, model, base_url, wire, api_key_enc, key_hint, max_tokens, is_default, created_at, updated_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)`).bind(id, body.name, body.provider, body.model, baseUrl, wire, key ? await encryptSecret(c.env, key) : "", key ? secretHint(key) : "", body.maxTokens, isDefault ? 1 : 0, at),
    ]);
    c.set("audit", { action: "operator.profile.create", target: `llm:${id}`, keys: { name: body.name, provider: body.provider, model: body.model } });
    return reply(c, "POST /api/operator/profiles", toProfile((await c.env.DB.prepare("SELECT * FROM sektor_llm_profiles WHERE id = ?1").bind(id).first<ProfileRow>())!), 201);
  });

  app.put("/api/operator/profiles/:id", async (c) => {
    ownerOnly(c);
    const body = await readBody(c, llmProfileInputSchema.partial(), 8192);
    const row = await c.env.DB.prepare("SELECT * FROM sektor_llm_profiles WHERE id = ?1").bind(c.req.param("id")).first<ProfileRow>();
    if (!row) throw notFound("The AI provider");
    const provider = body.provider ?? row.provider;
    const { baseUrl, wire } = resolveEndpoint(provider, body.baseUrl ?? (body.provider && body.provider !== row.provider ? undefined : row.base_url), body.wire ?? row.wire);
    const key = body.apiKey === undefined ? null : body.apiKey.trim();
    await c.env.DB.batch([
      ...(body.isDefault ? [c.env.DB.prepare("UPDATE sektor_llm_profiles SET is_default = 0")] : []),
      c.env.DB.prepare(`UPDATE sektor_llm_profiles SET name = ?2, provider = ?3, model = ?4, base_url = ?5, wire = ?6, api_key_enc = ?7, key_hint = ?8, max_tokens = ?9, is_default = ?10, updated_at = ?11 WHERE id = ?1`)
        .bind(row.id, body.name ?? row.name, provider, body.model ?? row.model, baseUrl, wire,
          key === null ? row.api_key_enc : key ? await encryptSecret(c.env, key) : "", key === null ? row.key_hint : key ? secretHint(key) : "",
          body.maxTokens ?? row.max_tokens, body.isDefault ? 1 : row.is_default, now()),
    ]);
    c.set("audit", { action: "operator.profile.update", target: `llm:${row.id}` });
    return reply(c, "PUT /api/operator/profiles/:id", toProfile((await c.env.DB.prepare("SELECT * FROM sektor_llm_profiles WHERE id = ?1").bind(row.id).first<ProfileRow>())!));
  });

  app.delete("/api/operator/profiles/:id", async (c) => {
    ownerOnly(c);
    const result = await c.env.DB.prepare("DELETE FROM sektor_llm_profiles WHERE id = ?1").bind(c.req.param("id")).run();
    if (!result.meta.changes) throw notFound("The AI provider");
    c.set("audit", { action: "operator.profile.delete", target: `llm:${c.req.param("id")}` });
    return reply(c, "DELETE /api/operator/profiles/:id", { deleted: true });
  });
}
