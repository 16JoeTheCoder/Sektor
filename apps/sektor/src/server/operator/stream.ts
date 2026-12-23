/**
 * POST /api/operator/stream: one model turn per request (Workers Free safe: one upstream subrequest, streaming, no
 * tool loop on the server). Translates to Anthropic, OpenAI-compatible (OpenAI, OpenCode Go, OpenRouter, custom)
 * and Gemini, and normalizes their SSE into OperatorStreamEvent frames.
 */
import type { Hono } from "hono";
import { z } from "zod";
import {
  geminiToolList, OPERATOR_TOOL_SCHEMAS, openAiToolList, operatorStreamSchema, isOperatorTool,
  type OperatorStreamEvent, type OperatorToolCall,
} from "@sektor/core";
import { ApiException, readBody, type AppEnv } from "../http";
import { assertPublicHttps } from "../net";
import { envFlag } from "../secrets";
import { loadProfile, type ProfileRow } from "./profiles";

type StreamBody = z.output<typeof operatorStreamSchema>;
type Msg = StreamBody["messages"][number];

export interface ProviderRequest { url: string; headers: Record<string, string>; body: Record<string, unknown> }

/** Pure translation of one turn into the provider's HTTP request. Exported for the request preview and tests. */
export function buildProviderRequest(profile: Pick<ProfileRow, "provider" | "model" | "base_url" | "wire" | "max_tokens">, body: StreamBody, key: string): ProviderRequest {
  const base = profile.base_url.replace(/\/+$/, "");
  const { messages, system } = body;
  if (profile.wire === "anthropic") {
    const out: Record<string, unknown>[] = [];
    for (const msg of messages) {
      if (msg.role === "user") out.push({ role: "user", content: [{ type: "text", text: msg.text || " " }] });
      else if (msg.role === "assistant") {
        const content: Record<string, unknown>[] = msg.text ? [{ type: "text", text: msg.text }] : [];
        for (const call of msg.toolCalls ?? []) content.push({ type: "tool_use", id: call.id, name: call.name, input: call.args });
        out.push({ role: "assistant", content: content.length ? content : [{ type: "text", text: " " }] });
      } else {
        const block = { type: "tool_result", tool_use_id: msg.toolCallId ?? "", content: msg.text };
        const last = out.at(-1);
        // Consecutive tool results share one user turn, as Anthropic requires.
        if (last?.role === "user" && Array.isArray(last.content) && (last.content as { type: string }[]).every((part) => part.type === "tool_result")) (last.content as unknown[]).push(block);
        else out.push({ role: "user", content: [block] });
      }
    }
    return {
      url: `${base}/messages`,
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: { model: profile.model, max_tokens: profile.max_tokens, system, messages: out, stream: true, ...(body.tools ? { tools: OPERATOR_TOOL_SCHEMAS } : {}) },
    };
  }
  if (profile.wire === "gemini") {
    const contents: Record<string, unknown>[] = [];
    for (const msg of messages) {
      if (msg.role === "user") contents.push({ role: "user", parts: [{ text: msg.text || " " }] });
      else if (msg.role === "assistant") {
        const parts: Record<string, unknown>[] = msg.text ? [{ text: msg.text }] : [];
        for (const call of msg.toolCalls ?? []) parts.push({ functionCall: { name: call.name, args: call.args } });
        contents.push({ role: "model", parts: parts.length ? parts : [{ text: " " }] });
      } else {
        let response: unknown;
        try { response = JSON.parse(msg.text); } catch { response = { result: msg.text }; }
        contents.push({ role: "user", parts: [{ functionResponse: { name: msg.toolName ?? "ops", response: typeof response === "object" && response ? response : { result: response } } }] });
      }
    }
    return {
      url: `${base}/models/${encodeURIComponent(profile.model)}:streamGenerateContent?alt=sse`,
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: { systemInstruction: { parts: [{ text: system }] }, contents, generationConfig: { maxOutputTokens: profile.max_tokens }, ...(body.tools ? { tools: geminiToolList() } : {}) },
    };
  }
  // OpenAI-compatible chat completions.
  const out: Record<string, unknown>[] = [{ role: "system", content: system }];
  for (const msg of messages) {
    if (msg.role === "user") out.push({ role: "user", content: msg.text });
    else if (msg.role === "assistant") {
      out.push({
        role: "assistant", content: msg.text || null,
        ...(msg.toolCalls?.length ? { tool_calls: msg.toolCalls.map((call) => ({ id: call.id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } })) } : {}),
      });
    } else out.push({ role: "tool", tool_call_id: msg.toolCallId ?? "", content: msg.text });
  }
  const headers: Record<string, string> = { "content-type": "application/json", authorization: `Bearer ${key}` };
  if (profile.provider === "opencode-go") headers["x-opencode-session"] = body.sessionId;
  if (profile.provider === "openrouter") headers["x-title"] = "Sektor Operator";
  return {
    url: `${base}/chat/completions`,
    headers,
    body: { model: profile.model, messages: out, stream: true, stream_options: { include_usage: true }, max_tokens: profile.max_tokens, ...(body.tools ? { tools: openAiToolList(), tool_choice: "auto" } : {}) },
  };
}

const frame = (event: OperatorStreamEvent) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
const parseArgs = (raw: string): Record<string, unknown> => {
  try {
    const value: unknown = raw ? JSON.parse(raw) : {};
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** Reads `data:` payloads from an SSE body. */
async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut: number;
    while ((cut = buffer.search(/\r?\n\r?\n/)) !== -1) {
      const chunk = buffer.slice(0, cut);
      buffer = buffer.slice(cut).replace(/^\r?\n\r?\n/, "");
      const data = chunk.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
      if (data) yield data;
    }
  }
  const tail = buffer.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
  if (tail) yield tail;
}

/** Normalizes one provider stream into Operator events. */
export async function* normalize(wire: ProfileRow["wire"], body: ReadableStream<Uint8Array>): AsyncGenerator<OperatorStreamEvent> {
  const calls = new Map<number | string, { id: string; name: string; args: string }>();
  let stop = "end_turn";
  const emitCalls = function* () {
    for (const call of calls.values()) {
      if (isOperatorTool(call.name)) yield { type: "tool_call", call: { id: call.id, name: call.name, args: parseArgs(call.args) } } satisfies OperatorStreamEvent;
    }
    calls.clear();
  };
  for await (const data of sseData(body)) {
    if (data === "[DONE]") break;
    let json: Record<string, unknown>;
    try { json = JSON.parse(data) as Record<string, unknown>; } catch { continue; }
    if (wire === "anthropic") {
      const type = json.type;
      if (type === "content_block_start") {
        const block = json.content_block as { type?: string; id?: string; name?: string } | undefined;
        if (block?.type === "tool_use") calls.set(json.index as number, { id: block.id ?? "", name: block.name ?? "", args: "" });
      } else if (type === "content_block_delta") {
        const delta = json.delta as { type?: string; text?: string; thinking?: string; partial_json?: string };
        if (delta.type === "text_delta" && delta.text) yield { type: "text_delta", text: delta.text };
        else if (delta.type === "thinking_delta" && delta.thinking) yield { type: "thinking_delta", text: delta.thinking };
        else if (delta.type === "input_json_delta") {
          const call = calls.get(json.index as number);
          if (call) call.args += delta.partial_json ?? "";
        }
      } else if (type === "message_start") {
        const usage = (json.message as { usage?: { input_tokens?: number } } | undefined)?.usage;
        if (usage) yield { type: "usage", inputTokens: usage.input_tokens ?? 0, outputTokens: 0 };
      } else if (type === "message_delta") {
        const usage = json.usage as { output_tokens?: number } | undefined;
        stop = ((json.delta as { stop_reason?: string } | undefined)?.stop_reason) ?? stop;
        if (usage) yield { type: "usage", inputTokens: 0, outputTokens: usage.output_tokens ?? 0 };
      } else if (type === "error") {
        yield { type: "error", message: ((json.error as { message?: string } | undefined)?.message) ?? "The provider reported an error." };
      }
    } else if (wire === "gemini") {
      const candidate = (json.candidates as { content?: { parts?: Record<string, unknown>[] }; finishReason?: string }[] | undefined)?.[0];
      for (const part of candidate?.content?.parts ?? []) {
        if (typeof part.text === "string" && part.text) yield part.thought === true ? { type: "thinking_delta", text: part.text } : { type: "text_delta", text: part.text };
        const fn = part.functionCall as { name?: string; args?: Record<string, unknown> } | undefined;
        if (fn?.name) calls.set(`g${calls.size}`, { id: `call_${crypto.randomUUID().slice(0, 12)}`, name: fn.name, args: JSON.stringify(fn.args ?? {}) });
      }
      if (candidate?.finishReason) stop = candidate.finishReason.toLowerCase();
      const usage = json.usageMetadata as { promptTokenCount?: number; candidatesTokenCount?: number } | undefined;
      if (usage && candidate?.finishReason) yield { type: "usage", inputTokens: usage.promptTokenCount ?? 0, outputTokens: usage.candidatesTokenCount ?? 0 };
    } else {
      const choice = (json.choices as { delta?: Record<string, unknown>; finish_reason?: string | null }[] | undefined)?.[0];
      const delta = choice?.delta ?? {};
      const reasoning = delta.reasoning_content ?? delta.reasoning;
      if (typeof reasoning === "string" && reasoning) yield { type: "thinking_delta", text: reasoning };
      if (typeof delta.content === "string" && delta.content) yield { type: "text_delta", text: delta.content };
      for (const raw of (delta.tool_calls as { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] | undefined) ?? []) {
        const index = raw.index ?? 0;
        const call = calls.get(index) ?? { id: "", name: "", args: "" };
        if (raw.id) call.id = raw.id;
        if (raw.function?.name) call.name += raw.function.name;
        if (raw.function?.arguments) call.args += raw.function.arguments;
        calls.set(index, call);
      }
      if (choice?.finish_reason) stop = choice.finish_reason;
      const usage = json.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined;
      if (usage) yield { type: "usage", inputTokens: usage.prompt_tokens ?? 0, outputTokens: usage.completion_tokens ?? 0 };
      const error = json.error as { message?: string } | undefined;
      if (error?.message) yield { type: "error", message: error.message };
    }
  }
  yield* emitCalls();
  yield { type: "done", stopReason: stop };
}

/* ---------------------------- deterministic mock (SEKTOR_MOCK_LLM=1) ---------------------------- */

/**
 * Scripted turns for tests and demos: the last user message picks a tool call, a tool result gets a short summary.
 * `[[tool:{json}]]` in the user text forces an exact call.
 */
export function mockTurn(messages: Msg[]): OperatorStreamEvent[] {
  const last = messages.at(-1);
  const id = () => `call_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  if (!last || last.role === "tool") {
    return [{ type: "thinking_delta", text: "Checked the tool result." }, { type: "text_delta", text: "Done. The change is applied and visible in the live stage." }, { type: "usage", inputTokens: 120, outputTokens: 14 }, { type: "done", stopReason: "end_turn" }];
  }
  const text = last.text;
  const forced = /\[\[tool:(\{.*\})\]\]/s.exec(text);
  let call: OperatorToolCall | null = null;
  if (forced) {
    try {
      const parsed = JSON.parse(forced[1] ?? "{}") as { name?: string; args?: Record<string, unknown> };
      if (parsed.name && isOperatorTool(parsed.name)) call = { id: id(), name: parsed.name, args: parsed.args ?? {} };
    } catch { call = null; }
  } else if (/stock|restock|sku/i.test(text)) call = { id: id(), name: "stock", args: { action: "low" } };
  else if (/repo|file|code/i.test(text)) call = { id: id(), name: "repo_code", args: { action: "read", path: "apps/sektor/sektor.schema.json", start: 1, end: 20 } };
  else if (/hero|section|headline|page/i.test(text)) call = { id: id(), name: "pages", args: { action: "get", slug: "home" } };
  const events: OperatorStreamEvent[] = [{ type: "thinking_delta", text: "Planning the smallest change that answers the request." }];
  if (call) events.push({ type: "text_delta", text: `Working on it with ${call.name}.` }, { type: "tool_call", call });
  else events.push({ type: "text_delta", text: "Tell me which page, Sector, SKU or file to work on." });
  events.push({ type: "usage", inputTokens: 180, outputTokens: 22 }, { type: "done", stopReason: call ? "tool_use" : "end_turn" });
  return events;
}

export function registerStream(app: Hono<AppEnv>): void {
  app.post("/api/operator/stream", async (c) => {
    const principal = c.get("principal");
    if (principal.role === "viewer") throw new ApiException("FORBIDDEN", "Viewers cannot run the Operator.");
    const body = await readBody(c, operatorStreamSchema, 512 * 1024);
    const preview = c.req.query("preview") === "1";
    const encoder = new TextEncoder();
    const headers = { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" };

    if (envFlag(c.env, "SEKTOR_MOCK_LLM") && !preview) {
      const events = mockTurn(body.messages);
      return new Response(events.map(frame).join(""), { headers });
    }

    const { row, key } = await loadProfile(c.env, body.profileId);
    const request = buildProviderRequest(row, body, key);
    if (preview) {
      // Lets the admin (and Gate 3) inspect the outbound request with the key redacted.
      const redacted = Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name, /key|authorization/i.test(name) ? (value ? "[redacted]" : "") : value]));
      return c.json({ ok: true, data: { url: request.url, headers: redacted, model: row.model, provider: row.provider, toolCount: body.tools ? OPERATOR_TOOL_SCHEMAS.length : 0 } });
    }
    if (!key) throw new ApiException("BAD_REQUEST", `The provider "${row.name}" has no API key yet.`);
    assertPublicHttps(request.url, "Provider URL");
    const upstream = await fetch(request.url, { method: "POST", headers: request.headers, body: JSON.stringify(request.body), redirect: "error", signal: AbortSignal.timeout(120_000) }).catch((error: unknown) => {
      throw new ApiException("BAD_REQUEST", `Could not reach ${row.name}: ${error instanceof Error ? error.message : String(error)}`);
    });
    if (!upstream.ok || !upstream.body) {
      const detail = (await upstream.text().catch(() => "")).slice(0, 400);
      return new Response(frame({ type: "error", message: `${row.name} answered ${upstream.status}. ${detail}` }) + frame({ type: "done", stopReason: "error" }), { headers });
    }
    const source = upstream.body;
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          for await (const event of normalize(row.wire, source)) controller.enqueue(encoder.encode(frame(event)));
        } catch (error) {
          controller.enqueue(encoder.encode(frame({ type: "error", message: error instanceof Error ? error.message : "Stream interrupted." })));
          controller.enqueue(encoder.encode(frame({ type: "done", stopReason: "error" })));
        } finally {
          controller.close();
        }
      },
    });
    return new Response(stream, { headers });
  });
}
