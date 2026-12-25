import type { D1Database, Fetcher, KVNamespace, R2Bucket } from "@cloudflare/workers-types";

declare global {
  /** Bindings declared in wrangler.jsonc. */
  interface Env {
    DB: D1Database;
    KV: KVNamespace;
    MEDIA: R2Bucket;
    ASSETS: Fetcher;
    SEKTOR_PBKDF2_ITERS?: string;
    /** v2.4.0, optional: bound only when an owner turns vectors on (Settings → Knowledge). */
    AI?: SektorAiBinding;
    VECTORS?: SektorVectorsBinding;
  }
  interface SektorAiBinding { run(model: string, input: Record<string, unknown>): Promise<unknown> }
  interface SektorVectorsBinding {
    upsert(vectors: { id: string; values: number[]; metadata?: Record<string, string> }[]): Promise<unknown>;
    query(vector: number[], options: { topK: number; filter?: Record<string, unknown>; returnValues?: boolean; returnMetadata?: boolean | "none" | "indexed" | "all" }): Promise<{ matches: { id: string; score: number }[] }>;
    deleteByIds(ids: string[]): Promise<unknown>;
  }
}
