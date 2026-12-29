import type { HostPage, HostStat } from "@sektor/core";
import { ExternalLink, Pencil, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { useAdmin } from "../lib/context";
import { toast } from "../lib/dialog";
import { Link } from "../lib/router";
import { Badge, Button, cx, Modal, Panel, SearchInput } from "../ui/kit";

/** Same-origin paths only: these become iframe and link targets. */
const local = (path: string | undefined) => (path && /^\/(?![\/\\])/.test(path) ? path : null);

/** The attached site's figures, above the Dashboard. */
export function HostStats({ hostName, stats }: { hostName: string; stats: HostStat[] }) {
  if (stats.length === 0) return null;
  return (
    <section aria-label={`${hostName} figures`} className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="host-stats">
      {stats.map((stat) => (
        <div key={stat.label} className="card p-4">
          <p className="text-xs text-dim">{stat.label}</p>
          <p className="num mt-1 text-2xl font-semibold text-ink">{stat.value}</p>
          {stat.hint && <p className="text-2xs text-soft">{stat.hint}</p>}
          {local(stat.href) && <Link href={stat.href!} className="text-2xs text-accent">Open</Link>}
        </div>
      ))}
    </section>
  );
}

/** The site's real pages, each with a live preview and the site's own editor. */
export function HostPages({ pages }: { pages: HostPage[] }) {
  const [editing, setEditing] = useState<HostPage | null>(null);
  const [query, setQuery] = useState("");
  const [stamp, setStamp] = useState(0);
  const shown = pages.filter((page) => `${page.title} ${page.path}`.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <>
      <SearchInput value={query} onChange={setQuery} label="Search pages" className="mb-4 w-full sm:w-72" />
      <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {shown.map((page) => (
          <li key={page.id} className="card overflow-hidden" data-testid="host-page">
            <div className="h-48 overflow-hidden bg-well" aria-hidden>
              {local(page.previewUrl) && <iframe key={stamp} src={page.previewUrl} title={page.title} loading="lazy" tabIndex={-1} sandbox="allow-same-origin allow-scripts"
                className="pointer-events-none h-[768px] w-[400%] origin-top-left scale-25 border-0" />}
            </div>
            <div className="flex items-center gap-2 border-t border-line p-3">
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-sm font-semibold">{page.title}</h2>
                <p className="num truncate text-xs text-dim">{page.path}</p>
              </div>
              {page.drafts ? <Badge tone="warn">{page.drafts} unpublished</Badge> : null}
              <a className="icon-btn" href={local(page.path) ?? "/"} target="_blank" rel="noreferrer" aria-label={`Open ${page.title}`}><ExternalLink size={14} aria-hidden /></a>
              {local(page.editUrl) && <Button size="sm" icon={Pencil} onClick={() => setEditing(page)}>Edit</Button>}
            </div>
          </li>
        ))}
      </ul>
      {editing && (
        <Modal title={`Edit ${editing.title}`} width="96rem" onClose={() => { setEditing(null); setStamp((n) => n + 1); }}>
          <iframe src={local(editing.editUrl)!} title={`Editor for ${editing.title}`} className="h-[calc(100dvh-10rem)] w-full border-0" />
        </Modal>
      )}
    </>
  );
}

interface Seen { title: string; description: string; canonical: boolean; structured: number; noindex: boolean }

/** What a search engine is actually served for a page. */
async function read(path: string): Promise<Seen> {
  const html = await (await fetch(`${path}${path.includes("?") ? "&" : "?"}seo=1`, { credentials: "omit" })).text();
  const doc = new DOMParser().parseFromString(html, "text/html");
  return {
    title: doc.title,
    description: doc.querySelector('meta[name="description"]')?.getAttribute("content") ?? "",
    canonical: Boolean(doc.querySelector('link[rel="canonical"]')),
    structured: doc.querySelectorAll('script[type="application/ld+json"]').length,
    noindex: /noindex/i.test(doc.querySelector('meta[name="robots"]')?.getAttribute("content") ?? ""),
  };
}

const problems = (seen: Seen) => [
  seen.title.length < 15 ? "title is very short" : seen.title.length > 75 ? "title is cut off in results" : "",
  seen.description.length < 50 ? "no useful description" : seen.description.length > 200 ? "description is cut off" : "",
  seen.canonical ? "" : "no canonical address",
  seen.noindex ? "hidden from search" : "",
].filter(Boolean);

/** Search titles and descriptions of the real pages, read from the live HTML. */
export function HostSeo({ hostName, pages }: { hostName: string; pages: HostPage[] }) {
  const { canEdit } = useAdmin();
  const listed = pages.filter((page) => page.seo);
  const [seen, setSeen] = useState<Record<string, Seen>>({});
  const [editing, setEditing] = useState<{ page: HostPage; title: string; description: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = (page: HostPage) => read(page.path).then((value) => setSeen((all) => ({ ...all, [page.id]: value })), () => {});
  const key = listed.map((page) => page.id).join();
  useEffect(() => { listed.forEach((page) => void load(page)); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const good = listed.filter((page) => seen[page.id] && problems(seen[page.id]!).length === 0).length;

  const save = async () => {
    if (!editing) return;
    setBusy(true);
    try {
      await api("PUT /api/host/site/pages/:id/seo", { params: { id: editing.page.id }, body: { title: editing.title.trim(), description: editing.description.trim() } });
      toast("Saved. It is live now.", "ok");
      await load(editing.page);
      setEditing(null);
    } catch (error) { toast(errorMessage(error), "warn"); }
    setBusy(false);
  };

  return (
    <Panel title={`${hostName} search results`} testId="host-seo" note={<Badge tone={good === listed.length ? "ok" : "warn"}>{good}/{listed.length} optimized</Badge>}>
      <ul className="grid gap-3">
        {listed.map((page) => {
          const value = seen[page.id];
          const issues = value ? problems(value) : [];
          return (
            <li key={page.id} className="flex items-start gap-3 border-b border-line pb-3 last:border-0">
              <Search size={14} className="mt-1 shrink-0 text-dim" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-ink">{value?.title ?? "Reading…"}</p>
                <p className="num truncate text-2xs text-dim">{page.path}{value?.structured ? " · structured data" : ""}</p>
                <p className="line-clamp-2 text-xs text-soft">{value?.description}</p>
                {issues.length > 0 && <p className={cx("text-2xs text-warn")}>{issues.join(" · ")}</p>}
              </div>
              {canEdit && page.seo === "editable" && value && <Button size="sm" variant="ghost" icon={Pencil} onClick={() => setEditing({ page, title: value.title, description: value.description })}>Edit</Button>}
            </li>
          );
        })}
      </ul>
      {editing && (
        <Modal title={`Search listing for ${editing.page.path}`} onClose={() => setEditing(null)}
          footer={<><Button variant="ghost" onClick={() => setEditing(null)}>Cancel</Button><Button variant="primary" disabled={busy} onClick={() => void save()}>Save</Button></>}>
          <div className="grid gap-3 p-4">
            <label className="label" htmlFor="host-seo-title">Title ({editing.title.length})</label>
            <input id="host-seo-title" className="input" maxLength={120} value={editing.title} onChange={(e) => setEditing({ ...editing, title: e.target.value })} />
            <label className="label" htmlFor="host-seo-description">Description ({editing.description.length})</label>
            <textarea id="host-seo-description" className="input min-h-24" maxLength={320} value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
            <p className="text-2xs text-dim">Leave a box empty to go back to the site&apos;s own wording.</p>
          </div>
        </Modal>
      )}
    </Panel>
  );
}
