/**
 * The attached site's own images, shown in Media next to Sektor's uploads. The site owns the files and the
 * permissions; replacing one here changes what visitors see.
 * - GET    /api/host/media      (authenticated)
 * - POST   /api/host/media/:id  (editor+, raw PNG/JPEG/WebP body)
 * - DELETE /api/host/media/:id  (editor+, restore the previous file)
 */
import type { Hono } from "hono";
import { MEDIA_LIMITS, parseImage, type HostAdapter, type HostMediaAdapter } from "@sektor/core";
import { hostAdapter } from "../host/adapter";
import { ApiException, reply, safeExecutionCtx, type AppContext, type AppEnv } from "./http";
import { hostActionContext } from "./mcp-extended";

const ITEM_ID = /^[\w-]{1,400}$/;
const hostOf = (c: AppContext): HostAdapter => c.get("host") ?? hostAdapter;

function target(c: AppContext): { media: HostMediaAdapter; id: string } {
  const media = hostOf(c).media;
  const id = c.req.param("id") ?? "";
  if (!media || !ITEM_ID.test(id)) throw new ApiException("NOT_FOUND", "That site image was not found.");
  if (c.get("principal").role === "viewer") throw new ApiException("FORBIDDEN", "Viewers cannot change site images.");
  return { media, id };
}

/** A site refuses with an Error carrying a 4xx `status`; anything else is a real fault. */
async function answer<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    const status = (error as { status?: number }).status;
    const message = error instanceof Error ? error.message : "The site refused this.";
    if (status === 403) throw new ApiException("FORBIDDEN", message);
    if (status === 404) throw new ApiException("NOT_FOUND", message);
    if (status && status >= 400 && status < 500) throw new ApiException("BAD_REQUEST", message);
    throw error;
  }
}

export function registerHostMedia(app: Hono<AppEnv>): void {
  app.get("/api/host/media", async (c) => {
    const host = hostOf(c);
    const context = hostActionContext(safeExecutionCtx(c), c.get("principal"));
    const items = host.media ? await answer(host.media.list(c.env as unknown as Record<string, unknown>, context)) : [];
    return reply(c, "GET /api/host/media", { hostName: host.name, items });
  });

  app.post("/api/host/media/:id", async (c) => {
    const { media, id } = target(c);
    const tooBig = () => new ApiException("BAD_REQUEST", "That image is too large.");
    if (Number(c.req.header("Content-Length") ?? 0) > MEDIA_LIMITS.maxBytes) throw tooBig();
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.byteLength > MEDIA_LIMITS.maxBytes) throw tooBig();
    const info = parseImage(bytes);
    if (!info || !["image/png", "image/jpeg", "image/webp"].includes(info.mime)) throw new ApiException("BAD_REQUEST", "Upload a PNG, JPEG or WebP image.");
    const context = hostActionContext(safeExecutionCtx(c), c.get("principal"));
    const item = await answer(media.replace(c.env as unknown as Record<string, unknown>, id, { bytes, mime: info.mime, width: info.width, height: info.height }, context));
    c.set("audit", { action: "host.media.replace", target: `host-media:${item.name}` });
    return reply(c, "POST /api/host/media/:id", item);
  });

  app.delete("/api/host/media/:id", async (c) => {
    const { media, id } = target(c);
    if (!media.restore) throw new ApiException("BAD_REQUEST", "This site cannot restore images.");
    const context = hostActionContext(safeExecutionCtx(c), c.get("principal"));
    const item = await answer(media.restore(c.env as unknown as Record<string, unknown>, id, context));
    c.set("audit", { action: "host.media.restore", target: `host-media:${item.name}` });
    return reply(c, "DELETE /api/host/media/:id", item);
  });
}
