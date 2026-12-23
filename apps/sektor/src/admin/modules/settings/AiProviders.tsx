import { LLM_PROVIDER_KINDS, LLM_PROVIDER_PRESETS, type LlmProfileInfo, type LlmProviderKind } from "@sektor/core";
import { Bot, KeyRound, Plus, Star, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "../../lib/api";
import { useAdmin } from "../../lib/context";
import { toast } from "../../lib/dialog";
import { Badge, Button, Empty, Field, Panel } from "../../ui/kit";

/** Bring your own key: each profile is a provider, model and an encrypted key. OpenCode Go is the default preset. */
export default function AiProviders() {
  const { canEdit } = useAdmin();
  const [profiles, setProfiles] = useState<LlmProfileInfo[]>([]);
  const [form, setForm] = useState<{ provider: LlmProviderKind; name: string; model: string; baseUrl: string; apiKey: string }>({ provider: "opencode-go", name: "OpenCode Go", model: LLM_PROVIDER_PRESETS["opencode-go"].defaultModel, baseUrl: "", apiKey: "" });
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => { api("GET /api/operator/profiles").then(setProfiles, (e: unknown) => toast(errorMessage(e), "warn")); }, []);
  useEffect(load, [load]);
  const pickProvider = (provider: LlmProviderKind) => setForm({ provider, name: LLM_PROVIDER_PRESETS[provider].label, model: LLM_PROVIDER_PRESETS[provider].defaultModel, baseUrl: "", apiKey: "" });
  const act = async (key: string, work: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try { await work(); toast(done, "ok"); load(); } catch (e) { toast(errorMessage(e), "warn"); } finally { setBusy(null); }
  };
  return (
    <div className="grid gap-5" data-testid="settings-ai-providers">
      <Panel title="AI providers" note={<Badge tone="plain" icon={KeyRound}>Keys encrypted at rest</Badge>}>
        {profiles.length === 0 ? <Empty icon={Bot} title="No provider yet" body="Add one to use the Operator. OpenCode Go works with one key and many open models." /> : (
          <ul className="grid gap-2">
            {profiles.map((p) => (
              <li key={p.id} className="well flex flex-wrap items-center gap-3 px-3 py-2.5">
                <span className="min-w-0 flex-1"><span className="flex items-center gap-2 text-sm font-medium">{p.name}{p.isDefault && <Badge tone="info" icon={Star}>Default</Badge>}</span>
                  <span className="num block truncate text-2xs text-dim">{LLM_PROVIDER_PRESETS[p.provider].label} · {p.model} · {p.baseUrl} · key {p.hasKey ? `…${p.keyHint}` : "missing"}</span></span>
                {canEdit && !p.isDefault && <Button size="sm" onClick={() => void act(`def-${p.id}`, () => api("PUT /api/operator/profiles/:id", { params: { id: p.id }, body: { isDefault: true } }), `${p.name} is the default.`)}>Make default</Button>}
                {canEdit && <button type="button" className="icon-btn" aria-label={`Delete ${p.name}`} onClick={() => void act(`del-${p.id}`, () => api("DELETE /api/operator/profiles/:id", { params: { id: p.id } }), "Provider removed.")}><Trash2 size={15} aria-hidden /></button>}
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {canEdit && (
        <Panel title="Add a provider">
          <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void act("add", () => api("POST /api/operator/profiles", { body: { provider: form.provider, name: form.name, model: form.model, ...(form.baseUrl ? { baseUrl: form.baseUrl } : {}), ...(form.apiKey ? { apiKey: form.apiKey } : {}), isDefault: profiles.length === 0 } }), `${form.name} added.`).then(() => setForm((f) => ({ ...f, apiKey: "" }))); }}>
            <Field label="Provider" id="ai-provider"><select id="ai-provider" className="input" value={form.provider} onChange={(e) => pickProvider(e.target.value as LlmProviderKind)}>{LLM_PROVIDER_KINDS.map((k) => <option key={k} value={k}>{LLM_PROVIDER_PRESETS[k].label}</option>)}</select></Field>
            <Field label="Name" id="ai-name"><input id="ai-name" className="input" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
            <Field label="Model" id="ai-model"><input id="ai-model" className="input num" required value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} /></Field>
            <Field label="Base URL" id="ai-url" hint={`Default: ${LLM_PROVIDER_PRESETS[form.provider].baseUrl || "required for custom"}`}><input id="ai-url" className="input num" placeholder={LLM_PROVIDER_PRESETS[form.provider].baseUrl} value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} /></Field>
            <Field label="API key" id="ai-key" hint="Stored with AES-GCM. Only the last four characters are shown again."><input id="ai-key" type="password" autoComplete="off" className="input" value={form.apiKey} onChange={(e) => setForm({ ...form, apiKey: e.target.value })} /></Field>
            <div className="flex items-end"><Button type="submit" variant="primary" icon={Plus} busy={busy === "add"} disabled={!form.name || !form.model}>Add provider</Button></div>
          </form>
        </Panel>
      )}
    </div>
  );
}
