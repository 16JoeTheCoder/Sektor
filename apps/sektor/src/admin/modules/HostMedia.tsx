import { MEDIA_LIMITS, type HostMediaItem } from "@sektor/core";
import { ImageUp, RotateCcw } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { useAdmin } from "../lib/context";
import { confirmDialog, toast } from "../lib/dialog";
import { formatBytes, plural } from "../lib/format";
import { Button, Empty, PageHeader, SearchInput } from "../ui/kit";

/** The attached site's own images. Replacing one here changes the live site. */
export function HostMedia({ hostName, items, onChange }: { hostName: string; items: HostMediaItem[]; onChange: () => void }) {
  const { canEdit } = useAdmin();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [stamp, setStamp] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const picking = useRef<HostMediaItem | null>(null);
  const groups = useMemo(() => {
    const wanted = query.trim().toLowerCase();
    const out = new Map<string, HostMediaItem[]>();
    for (const item of items) {
      if (wanted && !`${item.group} ${item.name}`.toLowerCase().includes(wanted)) continue;
      out.set(item.group, [...(out.get(item.group) ?? []), item]);
    }
    return [...out];
  }, [items, query]);

  const run = async (item: HostMediaItem, work: () => Promise<unknown>, done: string) => {
    setBusy(item.id);
    try {
      await work();
      toast(done, "ok");
      setStamp(Date.now());
      onChange();
    } catch (error) { toast(errorMessage(error), "warn"); }
    setBusy(null);
  };
  const replace = async (item: HostMediaItem, file: File) => {
    if (file.size > MEDIA_LIMITS.maxBytes) return toast("That image is too large.", "warn");
    if (!(await confirmDialog({ title: `Replace ${item.name}?`, body: `This changes the live ${hostName} site.${item.note ? ` ${item.note}` : ""}`, confirmLabel: "Replace image" }))) return;
    await run(item, async () => {
      const response = await fetch(`/api/host/media/${item.id}`, { method: "POST", credentials: "same-origin", headers: { "Content-Type": file.type || "application/octet-stream" }, body: file });
      if (!response.ok) throw new Error(((await response.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message ?? "The image was not replaced.");
    }, `${item.name} replaced.`);
  };

  return (
    <div className="grid gap-5">
      <PageHeader title={`${hostName} images`} detail={plural(items.length, "image")}><SearchInput value={query} onChange={setQuery} label="Search site images" /></PageHeader>
      <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" data-testid="host-media-input"
        onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file && picking.current) void replace(picking.current, file); }} />
      {groups.length === 0 && <Empty icon={ImageUp} title="Nothing matches" body="Try a different search." />}
      {groups.map(([group, list]) => (
        <section key={group} className="grid gap-2" aria-label={group}>
          <h2 className="text-2xs font-semibold tracking-wide text-dim uppercase">{group} · {list.length}</h2>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-3">
            {list.map((item) => (
              <li key={item.id} className="grid content-start gap-2 rounded-lg border border-line bg-card p-2" data-testid="host-media-item">
                <a href={item.url} target="_blank" rel="noreferrer" className="checker grid h-32 place-items-center overflow-hidden rounded-md">
                  <img src={stamp ? `${item.url}${item.url.includes("?") ? "&" : "?"}t=${stamp}` : item.url} alt={item.name} loading="lazy" className="max-h-32 max-w-full object-contain" />
                </a>
                <p className="truncate text-xs font-medium text-ink" title={item.name}>{item.name}</p>
                <p className="num text-2xs text-dim">{[item.bytes ? formatBytes(item.bytes) : "", item.sizes && item.sizes > 1 ? `${item.sizes} sizes` : ""].filter(Boolean).join(" · ") || "\u00a0"}</p>
                {canEdit && (item.replaceable || item.restorable) && (
                  <div className="flex gap-1.5">
                    {item.replaceable && <Button size="sm" icon={ImageUp} disabled={busy !== null} onClick={() => { picking.current = item; input.current?.click(); }}>{busy === item.id ? "Working…" : "Replace"}</Button>}
                    {item.restorable && <Button size="sm" variant="ghost" icon={RotateCcw} disabled={busy !== null} onClick={() => void run(item, () => api("DELETE /api/host/media/:id", { params: { id: item.id } }), `${item.name} restored.`)}>Restore</Button>}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
