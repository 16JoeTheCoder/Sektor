import type { AuthUser, ModuleManifest } from "@sektor/core";
import { ExternalLink, LogOut, Menu, PanelLeftClose, PanelLeftOpen, Search } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type ComponentType, type LazyExoticComponent } from "react";
import { api, errorMessage } from "../lib/api";
import { AdminContext, type AdminContextValue } from "../lib/context";
import { toast } from "../lib/dialog";
import { pageUrl } from "../lib/format";
import { Link, navigate, useRoute } from "../lib/router";
import { useApi } from "../lib/use-api";
import { cx, Empty, ErrorState, IconButton, Skeleton } from "../ui/kit";
import { ICON_MAP, NamedIcon } from "../ui/icons";
import { CommandPalette } from "./CommandPalette";
import { ModuleBoundary } from "./ModuleBoundary";

const BUILT_IN: Record<string, LazyExoticComponent<ComponentType>> = {
  dashboard: lazy(() => import("../modules/Dashboard")),
  pages: lazy(() => import("../modules/Pages")),
  media: lazy(() => import("../modules/Media")),
  blog: lazy(() => import("../modules/Blog")),
  settings: lazy(() => import("../modules/Settings")),
  agents: lazy(() => import("../modules/Agents")),
};
const CustomModule = lazy(() => import("../modules/CustomModule"));
const GROUPS: { id: ModuleManifest["group"]; label: string }[] = [
  { id: "workspace", label: "Workspace" }, { id: "content", label: "Content" }, { id: "custom", label: "Your modules" }, { id: "system", label: "System" },
];
const moduleHref = (module: ModuleManifest) => (!module.builtIn ? `/admin/m/${module.slug}` : module.slug === "dashboard" ? "/admin" : `/admin/${module.slug}`);
const FOLD_KEY = "sektor.sidebar.folded";
const readFold = () => { try { return localStorage.getItem(FOLD_KEY) === "1"; } catch { return false; } };

type Health = { state: "unknown" | "ok" | "bad" | "offline"; count: number };

function ModuleLoading() {
  return <div role="status" className="grid gap-4"><span className="sr-only">Loading</span><Skeleton className="h-10 w-56" /><div className="grid gap-4 md:grid-cols-3"><Skeleton className="h-40" /><Skeleton className="h-40" /><Skeleton className="h-40" /></div><Skeleton className="h-72" /></div>;
}

function Nav({ modules, active, folded, onPick }: { modules: ModuleManifest[]; active: string; folded: boolean; onPick?: () => void }) {
  return (
    <nav aria-label="Modules" className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3 py-4">
      {GROUPS.map((group) => {
        const items = modules.filter((module) => module.enabled && module.group === group.id);
        if (items.length === 0) return null;
        return (
          <div key={group.id} className="mb-5">
            <p className={cx("mb-1 px-2.5 text-2xs font-medium text-dim", folded && "sr-only")}>{group.label}</p>
            <ul className="grid gap-0.5">
              {items.map((module) => {
                const current = active === (module.builtIn ? module.slug : `m/${module.slug}`);
                return (
                  <li key={module.slug}>
                    <Link href={moduleHref(module)} onClick={onPick} data-testid={`nav-${module.slug}`} aria-current={current ? "page" : undefined} title={folded ? module.label : undefined}
                      className={cx("flex h-9 items-center gap-3 rounded-lg px-2.5 text-[0.8125rem] font-medium transition-colors pointer-coarse:h-11", folded && "justify-center px-0", current ? "bg-[#1a2b50] text-ink shadow-[inset_0_0_0_1px_#2b4378]" : "text-soft hover:bg-raised hover:text-ink")}>
                      <NamedIcon name={module.icon} className={cx("shrink-0", current ? "text-sky" : "text-dim")} />
                      <span className={cx("min-w-0 flex-1 truncate", folded && "sr-only")}>{module.label}</span>
                      {!module.builtIn && !folded && <span className="num text-xs text-dim">{module.recordCount}</span>}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

function Account({ me, folded, onSignOut }: { me: AuthUser; folded: boolean; onSignOut: () => void }) {
  const signOut = async () => {
    try { await api("POST /api/auth/logout"); onSignOut(); } catch (error) { toast(errorMessage(error), "warn"); }
  };
  return (
    <div className={cx("flex items-center gap-2.5 border-t border-line p-3", folded && "flex-col")}>
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-[#1a2b50] text-xs font-semibold" aria-hidden>{me.name.slice(0, 1).toUpperCase()}</span>
      <div className={cx("min-w-0 flex-1", folded && "sr-only")}><p className="truncate text-[0.8125rem] font-medium">{me.name}</p><p className="truncate text-xs text-dim">{me.email}</p></div>
      <IconButton label="Sign out" icon={LogOut} onClick={() => void signOut()} />
    </div>
  );
}

export function Shell({ me, onSignOut }: { me: AuthUser; onSignOut: () => void }) {
  const route = useRoute();
  const modules = useApi("GET /api/modules");
  const [foldPreference, setFoldPreference] = useState(readFold);
  const [focusMode, setFocusModeState] = useState(false);
  const [focusFold, setFocusFold] = useState(true);
  const [drawer, setDrawer] = useState(false);
  const [palette, setPalette] = useState(false);
  const [health, setHealth] = useState<Health>({ state: "unknown", count: 0 });

  const folded = focusMode ? focusFold : foldPreference;
  const toggleFold = () => {
    if (focusMode) return setFocusFold(!focusFold);
    setFoldPreference(!foldPreference);
    try { localStorage.setItem(FOLD_KEY, foldPreference ? "0" : "1"); } catch { /* Private browsing keeps the in-memory value. */ }
  };
  const setFocusMode = useCallback((on: boolean) => { setFocusModeState(on); setFocusFold(true); }, []);

  const reloadStatus = useCallback(() => {
    api("GET /api/dashboard/overview").then(
      (data) => setHealth({ state: data.alerts.length > 0 ? "bad" : "ok", count: data.alerts.length }),
      () => setHealth({ state: "offline", count: 0 }),
    );
  }, []);
  useEffect(() => {
    reloadStatus();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") reloadStatus(); }, 60_000);
    return () => window.clearInterval(timer);
  }, [reloadStatus]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") { event.preventDefault(); setPalette((open) => !open); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const list = modules.data;
  const first = route.segments[0] ?? "dashboard";
  const custom = first === "m";
  const active = custom ? `m/${route.segments[1] ?? ""}` : first;
  const current = list?.find((module) => (custom ? !module.builtIn && module.slug === route.segments[1] : module.builtIn && module.slug === first));
  const title = current?.label ?? "Admin";
  useEffect(() => { document.title = `${title} | Sektor admin`; }, [title]);

  const { reload, set } = modules;
  const context = useMemo<AdminContextValue>(() => ({
    me, modules: list ?? [], reloadModules: reload, setModules: set, canEdit: me.role !== "viewer", isOwner: me.role === "owner",
    reloadStatus, openPalette: () => setPalette(true), setFocusMode,
  }), [me, list, reload, set, reloadStatus, setFocusMode]);

  const Screen = custom ? CustomModule : BUILT_IN[first];
  const statusText = { unknown: "Checking", ok: "Nominal", bad: `${health.count} open`, offline: "Offline" }[health.state];
  const statusColor = { unknown: "bg-dim", ok: "bg-ok", bad: "bg-bad", offline: "bg-warn" }[health.state];
  const pageSlug = first === "pages" ? route.segments[1] : first === "blog" && route.segments[1] ? `blog/${route.segments[1]}` : undefined;

  const sidebar = (inDrawer: boolean) => {
    const slim = folded && !inDrawer;
    return (
      <>
        <div className={cx("flex h-14 shrink-0 items-center gap-2 border-b border-line px-4", slim && "justify-center px-0")}>
          <Link href="/admin" className={cx("min-w-0 flex-1 truncate font-display text-lg font-bold tracking-[-0.03em]", slim && "sr-only")} onClick={() => setDrawer(false)}>Sektor</Link>
          {!inDrawer && <IconButton label={slim ? "Expand sidebar" : "Collapse sidebar"} icon={slim ? PanelLeftOpen : PanelLeftClose} onClick={toggleFold} />}
        </div>
        {list ? <Nav modules={list} active={active} folded={slim} onPick={() => setDrawer(false)} /> : <div className="grid flex-1 content-start gap-2 p-3">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-9" />)}</div>}
        <Account me={me} folded={slim} onSignOut={onSignOut} />
      </>
    );
  };

  return (
    <AdminContext.Provider value={context}>
      <a href="#screen" className="sr-only z-50 rounded-lg bg-accent px-4 py-2 focus:not-sr-only focus:fixed focus:top-3 focus:left-3">Skip to content</a>
      <div className="flex min-h-dvh">
        <aside data-testid="sidebar" className={cx("sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-line bg-side transition-[width] duration-200 lg:flex", folded ? "w-16" : "w-60")}>{sidebar(false)}</aside>
        {drawer && (
          <DrawerNav onClose={() => setDrawer(false)}>{sidebar(true)}</DrawerNav>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b border-line bg-canvas px-3 sm:px-5">
            <IconButton label="Open menu" icon={Menu} className="lg:hidden" onClick={() => setDrawer(true)} aria-expanded={drawer} />
            <p className="min-w-0 truncate text-[0.8125rem] font-medium text-soft lg:hidden">{title}</p>
            <button type="button" onClick={() => setPalette(true)} className="well mr-auto hidden h-9 w-full max-w-xs items-center gap-2.5 px-3 text-[0.8125rem] text-dim transition-colors hover:border-edge hover:text-soft lg:flex">
              <Search size={15} aria-hidden /><span className="flex-1 text-left">Search or jump to</span><kbd className="num rounded border border-line px-1.5 text-2xs">Ctrl K</kbd>
            </button>
            <span className="flex-1 lg:hidden" />
            <IconButton label="Search" icon={Search} className="lg:hidden" onClick={() => setPalette(true)} />
            <Link href="/admin" className="chip" aria-label={`Site status: ${statusText}`}>
              <span className="relative flex size-2" aria-hidden>
                {health.state !== "unknown" && <span className={cx("absolute inset-0 rounded-full opacity-60 motion-safe:animate-ping", statusColor)} style={{ animationDuration: "2.4s" }} />}
                <span className={cx("relative size-2 rounded-full", statusColor)} />
              </span>
              <span className="num">{statusText}</span>
            </Link>
            <a href={pageSlug ? pageUrl(pageSlug) : "/"} target="_blank" rel="noopener" className="btn btn-plain btn-sm" aria-label="View site"><ExternalLink size={14} aria-hidden /><span className="hidden sm:inline">View site</span></a>
          </header>
          <main id="screen" tabIndex={-1} className={cx("min-w-0 flex-1 outline-none", !focusMode && "mx-auto w-full max-w-[100rem] px-4 py-6 sm:px-6 lg:px-8 lg:py-8")}>
            {modules.error && !list ? <ErrorState message={modules.error.message} onRetry={() => void modules.reload()} />
              : !list ? <ModuleLoading />
              : !Screen || (custom && !current) ? <Empty icon={ICON_MAP.CircleHelp ?? Search} title="This screen doesn't exist" body="It may have been removed or renamed."><Link href="/admin" className="btn btn-plain">Go to the dashboard</Link></Empty>
              : current && !current.enabled ? <Empty icon={ICON_MAP.CircleHelp ?? Search} title={`${current.label} is turned off`} body="Turn it on in Settings to use it."><Link href="/admin/settings/modules" className="btn btn-plain">Open module settings</Link></Empty>
              : <ModuleBoundary key={active}><Suspense fallback={<ModuleLoading />}><Screen /></Suspense></ModuleBoundary>}
          </main>
        </div>
      </div>
      {palette && <CommandPalette onClose={() => setPalette(false)} onGo={(href) => { setPalette(false); void navigate(href); }} />}
    </AdminContext.Provider>
  );
}

function DrawerNav({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  const open = useCallback((node: HTMLDialogElement | null) => { if (node && !node.open) node.showModal(); }, []);
  return (
    <dialog ref={open} aria-label="Menu" onCancel={(event) => { event.preventDefault(); onClose(); }} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
      className="anim-right m-0 h-dvh max-h-none w-[min(18rem,85vw)] max-w-none border-0 border-r border-line bg-side p-0 text-ink backdrop:bg-[#03060c]/75 lg:hidden">
      <div className="flex h-full flex-col" data-testid="sidebar-drawer">{children}</div>
    </dialog>
  );
}
