import type { ApiResponse, ErrorCode, MediaAsset, RouteBody, RouteKey, RouteRes } from "@sektor/core";

export class ApiFailure extends Error {
  constructor(readonly code: ErrorCode | "OFFLINE", message: string, readonly details?: unknown) {
    super(message);
    this.name = "ApiFailure";
  }
}

type Options<K extends RouteKey> = {
  params?: Record<string, string | number>;
  query?: Record<string, string | number | undefined>;
  signal?: AbortSignal;
} & (RouteBody<K> extends undefined ? { body?: undefined } : { body: RouteBody<K> });

export const SIGNED_OUT_EVENT = "sektor:signed-out";
const signedOut = () => window.dispatchEvent(new Event(SIGNED_OUT_EVENT));

function buildUrl(template: string, params: Record<string, string | number> = {}, query: Record<string, string | number | undefined> = {}): string {
  const path = template.replace(/:([a-z]+)/gi, (_, name: string) => encodeURIComponent(String(params[name] ?? "")));
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== "") search.set(key, String(value));
  return search.size > 0 ? `${path}?${search}` : path;
}

function unwrap<T>(payload: ApiResponse<T> | null, status: number): T {
  if (payload?.ok) return payload.data;
  if (payload) throw new ApiFailure(payload.error.code, payload.error.message, payload.error.details);
  throw new ApiFailure("INTERNAL", `The server sent an unreadable reply (${status}).`);
}

/** The one typed client for every REST route. Throws ApiFailure with the server's code and details. */
export async function api<K extends RouteKey>(key: K, ...rest: RouteBody<K> extends undefined ? [options?: Options<K>] : [options: Options<K>]): Promise<RouteRes<K>> {
  const options = rest[0];
  const [method = "GET", template = ""] = key.split(" ");
  let response: Response;
  try {
    response = await fetch(buildUrl(template, options?.params, options?.query), {
      method,
      signal: options?.signal,
      credentials: "same-origin",
      headers: options?.body === undefined ? { Accept: "application/json" } : { Accept: "application/json", "Content-Type": "application/json" },
      body: options?.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiFailure("OFFLINE", "Can't reach the server. Check your connection and try again.");
  }
  const payload = (await response.json().catch(() => null)) as ApiResponse<RouteRes<K>> | null;
  if (response.status === 401 && !template.startsWith("/api/auth/")) signedOut();
  return unwrap(payload, response.status);
}

/** XHR because fetch has no upload progress. */
export function uploadMedia(file: File, onProgress: (fraction: number) => void): Promise<{ asset: MediaAsset; deduped: boolean }> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    const form = new FormData();
    form.append("file", file, file.name);
    request.open("POST", "/api/media");
    request.responseType = "json";
    request.upload.addEventListener("progress", (event) => { if (event.lengthComputable) onProgress(event.loaded / event.total); });
    request.addEventListener("load", () => {
      if (request.status === 401) signedOut();
      try {
        resolve(unwrap(request.response as ApiResponse<RouteRes<"POST /api/media">> | null, request.status));
      } catch (error) {
        reject(error instanceof Error ? error : new ApiFailure("INTERNAL", "Upload failed."));
      }
    });
    request.addEventListener("error", () => reject(new ApiFailure("OFFLINE", "The upload was interrupted. Try again.")));
    request.send(form);
  });
}

export const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : "Something went wrong.");
export const isCode = (error: unknown, code: ErrorCode): error is ApiFailure => error instanceof ApiFailure && error.code === code;
