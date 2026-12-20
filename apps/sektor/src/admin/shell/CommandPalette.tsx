import type { BlogPost, PageSummary } from "@sektor/core";
import { Bot, CornerDownLeft, FileText, Newspaper, PenLine, Plus, Search, Settings, Upload, type LucideIcon } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { api } from "../lib/api";
import { useAdmin } from "../lib/context";
import { cx } from "../ui/kit";
import { NamedIcon } from "../ui/icons";

interface Command { id: string; label: string; group: string; href: string; icon?: LucideIcon; iconName?: string; keywords?: string }
const ACTIONS: Command[] = [
  { id: "new-page", label: "New page", group: "Actions", href: "/admin/pages?new=1", icon: Plus },
  { id: "write-post", label: "Write post", group: "Actions", href: "/admin/blog?new=1", icon: PenLine, keywords: "blog article" },
  { id: "upload", label: "Upload media", group: "Actions", href: "/admin/media?upload=1", icon: Upload, keywords: "image file" },
  { id: "new-module", label: "Register a module", group: "Actions", href: "/admin/settings/modules?new=1", icon: Plus, keywords: "custom schema" },
  { id: "playground", label: "Run an agent tool", group: "Actions", href: "/admin/agents", icon: Bot, keywords: "mcp playground" },
  { id: "facts", label: "Edit facts", group: "Settings", href: "/admin/settings/facts", icon: Settings, keywords: "canonical variables" },
  { id: "theme", label: "Edit theme", group: "Settings", href: "/admin/settings/theme", icon: Settings, keywords: "color contrast apca font" },
  { id: "users", label: "Manage users", group: "Settings", href: "/admin/settings/users", icon: Settings, keywords: "roles password" },
  { id: "tokens", label: "Connect an agent", group: "Settings", href: "/admin/agents/connect", icon: Settings, keywords: "token bearer claude codex" },
  { id: "branches", label: "Review branches", group: "Settings", href: "/admin/agents/branches", icon: Settings, keywords: "merge diff" },
];

/** Every typed word has to appear; matches at the start of the label rank first. */
function rank(command: Command, words: string[]): number {
  const label = command.label.toLowerCase();
  const text = `${label} ${command.group} ${command.keywords ?? ""}`.toLowerCase();
  let score = 0;
  for (const word of words) {
    if (!text.includes(word)) return -1;
    score += label.startsWith(word) ? 3 : label.includes(word) ? 2 : 1;
  }
  return score;
}

export function CommandPalette({ onClose, onGo }: { onClose: () => void; onGo: (href: string) => void }) {
  const { modules } = useAdmin();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const [pages, setPages] = useState<PageSummary[]>([]);
  const [posts, setPosts] = useState<BlogPost[]>([]);
  const dialog = useRef<HTMLDialogElement>(null);
  const listId = useId();

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
    api("GET /api/pages").then(setPages, () => setPages([]));
    api("GET /api/blog").then(setPosts, () => setPosts([]));
  }, []);

  const results = useMemo(() => {
    const all: Command[] = [
      ...modules.filter((module) => module.enabled).map((module): Command => ({ id: `module-${module.slug}`, label: module.label, group: "Modules", iconName: module.icon, href: module.builtIn ? (module.slug === "dashboard" ? "/admin" : `/admin/${module.slug}`) : `/admin/m/${module.slug}` })),
      ...ACTIONS,
      ...pages.map((page): Command => ({ id: `page-${page.slug}`, label: page.title, group: "Pages", icon: FileText, href: `/admin/pages/${page.slug}`, keywords: page.slug })),
      ...posts.map((post): Command => ({ id: `post-${post.slug}`, label: post.title, group: "Posts", icon: Newspaper, href: `/admin/blog/${post.slug}`, keywords: post.slug })),
    ];
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return all;
    const scored = all.map((command) => ({ command, score: rank(command, words) })).filter((entry) => entry.score >= 0);
    const best = new Map<string, number>();
    for (const { command, score } of scored) best.set(command.group, Math.max(best.get(command.group) ?? 0, score));
    return scored.sort((a, b) => (best.get(b.command.group) ?? 0) - (best.get(a.command.group) ?? 0) || a.command.group.localeCompare(b.command.group) || b.score - a.score).map((entry) => entry.command);
  }, [modules, pages, posts, query]);

  const at = Math.min(cursor, Math.max(0, results.length - 1));
  useEffect(() => { document.getElementById(`${listId}-${at}`)?.scrollIntoView({ block: "nearest" }); }, [at, listId]);
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "ArrowDown") { event.preventDefault(); setCursor(results.length ? (at + 1) % results.length : 0); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setCursor(results.length ? (at - 1 + results.length) % results.length : 0); }
    else if (event.key === "Enter") { event.preventDefault(); const pick = results[at]; if (pick) onGo(pick.href); }
  };

  return (
    <dialog ref={dialog} data-testid="command-palette" aria-label="Search or jump to" onCancel={(event) => { event.preventDefault(); onClose(); }} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
      className="anim-rise mx-auto mt-[12dvh] mb-auto w-[min(38rem,calc(100vw-1.5rem))] max-w-none overflow-hidden rounded-xl border border-edge bg-card p-0 text-ink shadow-2xl shadow-black/60 backdrop:bg-[#03060c]/75">
      <div className="flex items-center gap-3 border-b border-line px-4">
        <Search size={18} className="shrink-0 text-dim" aria-hidden />
        <input autoFocus role="combobox" aria-expanded aria-controls={listId} aria-activedescendant={results.length ? `${listId}-${at}` : undefined} aria-label="Search or jump to" placeholder="Search or jump to" value={query} onKeyDown={onKey}
          onChange={(event) => { setQuery(event.target.value); setCursor(0); }} className="h-13 w-full min-w-0 bg-transparent text-base outline-none placeholder:text-dim" />
        <kbd className="num rounded border border-line px-1.5 text-2xs text-dim">Esc</kbd>
      </div>
      <div id={listId} role="listbox" aria-label="Results" className="max-h-[min(26rem,60dvh)] overflow-y-auto p-2">
        {results.length === 0 && <p className="px-3 py-8 text-center text-soft">Nothing matches "{query}".</p>}
        {results.map((command, i) => {
          const heading = results[i - 1]?.group !== command.group;
          const Icon = command.icon;
          return (
            <div key={command.id} role="presentation">
              {heading && <p role="presentation" className="px-3 pt-3 pb-1 text-2xs font-medium text-dim first:pt-1">{command.group}</p>}
              <div id={`${listId}-${i}`} role="option" aria-selected={i === at} onMouseMove={() => { if (i !== at) setCursor(i); }} onClick={() => onGo(command.href)}
                className={cx("flex h-10 cursor-pointer items-center gap-3 rounded-lg px-3 text-[0.8125rem]", i === at ? "bg-[#1a2b50] text-ink" : "text-soft")}>
                {Icon ? <Icon size={17} strokeWidth={1.75} className="shrink-0 text-dim" aria-hidden /> : <NamedIcon name={command.iconName ?? "Box"} className="shrink-0 text-dim" />}
                <span className="min-w-0 flex-1 truncate">{command.label}</span>
                {i === at && <CornerDownLeft size={14} className="text-dim" aria-hidden />}
              </div>
            </div>
          );
        })}
      </div>
    </dialog>
  );
}
