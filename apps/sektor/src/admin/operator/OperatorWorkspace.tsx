import {
  LLM_PROVIDER_PRESETS,
  type AgentFocusTarget, type LlmProfileInfo, type OperatorLaunchContext, type OperatorMode, type OperatorSessionSummary, type OperatorVisibility, type SlashPlaybook, type TargetPickedMessage,
} from "@sektor/core";
import { ArrowUp, Download, CircleStop, ClipboardList, Crosshair, Eye, GitBranch, GitMerge, ImagePlus, MonitorPlay, PanelLeft, Plus, RotateCcw, ScanSearch, ShieldCheck, Trash2, X, Zap } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errorMessage, uploadMedia } from "../lib/api";
import { useAdmin } from "../lib/context";
import { toast } from "../lib/dialog";
import { Button, cx } from "../ui/kit";
import { AssistantBlock, CodeBackdrop, PlanCard, ToolCard } from "./AgentParts";
import { useOperator, type StageBridge } from "./engine";
import { LiveFollowStage, type StageHandle } from "./LiveFollowStage";

const MODE_LABEL: Record<OperatorMode, string> = { plan: "Plan", manual: "Manual", auto: "Auto", bypass: "Bypass" };
const MODE_HINT: Record<OperatorMode, string> = {
  plan: "Reads only, then proposes a full plan you approve",
  manual: "Every write waits for you",
  auto: "Writes run, publishing and deleting wait for you",
  bypass: "Everything runs without asking. Protected paths stay locked",
};
const MODES = [
  { mode: "plan" as const, icon: ClipboardList },
  { mode: "auto" as const, icon: ShieldCheck },
  { mode: "bypass" as const, icon: Zap },
];
const VIS_KEY = "sektor.agent.visibility";
const STAGE_KEY = "sektor.agent.stage";
const STARTERS = [
  { label: "Plan a sharper hero headline", prompt: "Change the home hero headline to \"Your whole site, one Worker.\" and check SEO after.", mode: "plan" as const },
  { label: "Audit and fix SEO", prompt: "Run an SEO audit on every page and fix what you can on the drafts.", mode: "auto" as const },
  { label: "Write a blog post", prompt: "Write a 600-word blog post announcing our new Agent, with a title, excerpt, tags and SEO, as a draft.", mode: "auto" as const },
  { label: "Find low stock", prompt: "Which SKUs are low on stock? Propose restock quantities.", mode: "plan" as const },
];

export function OperatorWorkspace({ launch, onClose }: { launch?: OperatorLaunchContext | null; onClose?: () => void }) {
  const { i18n, installedSectors } = useAdmin();
  const [sessions, setSessions] = useState<OperatorSessionSummary[]>([]);
  const [profiles, setProfiles] = useState<LlmProfileInfo[]>([]);
  const [playbooks, setPlaybooks] = useState<SlashPlaybook[]>([]);
  const [profileId, setProfileId] = useState<string | null>(null);
  const [locale, setLocale] = useState(i18n.defaultLocale);
  const [branch, setBranch] = useState<string | null>(null);
  const [target, setTarget] = useState<string | null>(launch?.targetRef ?? null);
  const [text, setText] = useState(launch?.suggestedPrompt ?? "");
  const [follow, setFollow] = useState(true);
  const [targeting, setTargeting] = useState(false);
  const [manualFocus, setManualFocus] = useState<AgentFocusTarget | null>(launch?.focusTarget ?? null);
  const [refresh, setRefresh] = useState(0);
  const [mention, setMention] = useState<string[]>([]);
  const [pane, setPane] = useState<"chat" | "stage">("chat");
  const [visibility, setVisibilityState] = useState<OperatorVisibility>(() => (localStorage.getItem(VIS_KEY) as OperatorVisibility | null) ?? "medium");
  const [stageOpen, setStageOpen] = useState(() => localStorage.getItem(STAGE_KEY) === "1");
  const [railOpen, setRailOpen] = useState(true);
  const setVisibility = (value: OperatorVisibility) => { localStorage.setItem(VIS_KEY, value); setVisibilityState(value); };
  const toggleStage = (open: boolean) => { localStorage.setItem(STAGE_KEY, open ? "1" : "0"); setStageOpen(open); };
  const stageHandle = useRef<StageHandle | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const bridge = useMemo<StageBridge>(() => ({
    scroll: (slug, sectionId) => stageHandle.current?.scroll(slug, sectionId),
    inspect: (slug) => stageHandle.current?.inspect(slug) ?? Promise.resolve(null),
  }), []);
  const op = useOperator({ stage: bridge, profileId, locale, defaultLocale: i18n.defaultLocale, branch, target });
  const { state } = op;
  const focus = state.focus ?? manualFocus;

  const loadSessions = useCallback(() => { api("GET /api/operator/sessions").then(setSessions, () => {}); }, []);
  useEffect(() => {
    loadSessions();
    api("GET /api/operator/profiles").then((list) => { setProfiles(list); setProfileId((id) => id ?? list.find((p) => p.isDefault)?.id ?? list[0]?.id ?? null); }, () => {});
    api("GET /api/operator/playbooks").then(setPlaybooks, () => {});
  }, [loadSessions]);
  useEffect(() => { if (!state.running) { loadSessions(); setRefresh((r) => r + 1); } }, [state.running, loadSessions]);
  useEffect(() => { if (state.focus?.status === "applied" || state.focus?.status === "editing") setRefresh((r) => r + 1); }, [state.focus]);
  const lastText = state.messages.at(-1)?.text.length ?? 0;
  useEffect(() => { bottom.current?.scrollIntoView({ block: "end" }); }, [state.messages.length, lastText, state.approval, state.plan?.status]);
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text]);
  useEffect(() => { if (launch) { setTarget(launch.targetRef); setManualFocus(launch.focusTarget); setText(launch.suggestedPrompt ?? ""); requestAnimationFrame(() => input.current?.focus()); } }, [launch]);

  const mentionables = useMemo(() => {
    const pages = ["home", "pricing", "about"].map((slug) => `@page:${slug}`);
    return [...pages, ...installedSectors.filter((s) => !s.archived).map((s) => `@sector:${s.slug}`), "@repo:apps/sektor/sektor.schema.json"];
  }, [installedSectors]);

  const onType = (value: string) => {
    setText(value);
    const word = /(?:^|\s)([@/][\w:./#-]*)$/.exec(value)?.[1] ?? "";
    if (word.startsWith("@")) setMention(mentionables.filter((m) => m.startsWith(word)).slice(0, 6));
    else if (word.startsWith("/")) setMention(playbooks.map((p) => `/${p.command}`).filter((c) => c.startsWith(word)).slice(0, 6));
    else setMention([]);
  };
  const complete = (token: string) => {
    const playbook = token.startsWith("/") ? playbooks.find((p) => `/${p.command}` === token) : undefined;
    if (playbook) { setText(playbook.prompt); op.setMode(playbook.mode); }
    else { setText((t) => t.replace(/([@/][\w:./#-]*)$/, `${token} `)); if (token.startsWith("@")) setTarget(token); }
    setMention([]);
    input.current?.focus();
  };

  const submit = () => {
    const value = text.trim();
    if (!value || state.running) return;
    const playbook = /^\/([a-z0-9-]+)$/.exec(value)?.[1];
    const pb = playbook ? playbooks.find((p) => p.command === playbook) : undefined;
    if (pb) op.setMode(pb.mode);
    setText("");
    setMention([]);
    void op.send(pb ? pb.prompt : value);
  };

  const dropImage = async (file: File) => {
    try {
      const { asset } = await uploadMedia(file, () => {});
      setText((t) => `${t}${t && !t.endsWith(" ") ? " " : ""}@media:${asset.id} `);
      toast(`${asset.filename} attached.`, "ok");
    } catch (error) { toast(errorMessage(error), "warn"); }
  };

  const toggleWorktree = async () => {
    if (branch) return;
    try {
      const slug = `op-${(state.session?.id ?? crypto.randomUUID()).replace(/[^a-z0-9]/gi, "").slice(-8).toLowerCase()}`;
      await api("POST /api/agents/branches", { body: { slug, label: "Operator worktree", pages: ["home", "pricing", "about"] } });
      setBranch(slug);
      toast("Edits now go to a worktree branch. Merge & Publish when you are happy.", "ok");
    } catch (error) { toast(errorMessage(error), "warn"); }
  };
  const mergeWorktree = async (publish: boolean) => {
    if (!branch) return;
    try {
      if (publish) await api("POST /api/agents/branches/:slug/merge", { params: { slug: branch }, body: { strategy: "ours" } });
      else await api("DELETE /api/agents/branches/:slug", { params: { slug: branch } });
      toast(publish ? "Worktree merged into the drafts." : "Worktree discarded.", "ok");
      setBranch(null);
      setRefresh((r) => r + 1);
    } catch (error) { toast(errorMessage(error), "warn"); }
  };

  const onPicked = (picked: TargetPickedMessage) => {
    setTargeting(false);
    const ref = `@page:${picked.slug}${picked.sectionId ? `#${picked.sectionId}` : ""}${picked.fieldPath ? picked.fieldPath : ""}`;
    setTarget(ref);
    setText((t) => `${t}${t ? " " : ""}${ref} `);
    input.current?.focus();
  };
  const inspectNow = async () => {
    const result = await bridge.inspect(target?.startsWith("@page:") ? target.slice(6).split("#")[0] ?? "home" : "home");
    if (!result) { toast("The preview did not answer.", "warn"); return; }
    setText((t) => `${t}${t ? "\n" : ""}Viewport ${result.viewport.width}×${result.viewport.height}, visible: ${result.visibleSections.join(", ") || "none"}, overflow ${result.overflowX}px, broken images ${result.brokenImages}.`);
  };

  const exportChat = () => {
    const lines = state.messages.filter((m) => !m.pending).map((m) => m.role === "user" ? `## You\n\n${m.text}` : m.role === "tool" ? `\`${m.toolName}.${String(m.call?.args.action ?? "")}\` ${m.isError ? "failed" : "ok"}: ${m.text.slice(0, 400)}` : `## Agent\n\n${m.text}`);
    const blob = new Blob([`# ${state.session?.title ?? "Agent chat"}\n\n${lines.join("\n\n")}\n`], { type: "text/markdown" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `agent-${(state.session?.id ?? "chat").slice(-8)}.md`;
    link.click();
    URL.revokeObjectURL(link.href);
  };
  const planCallId = state.plan?.callId;
  const busyTool = [...state.messages].reverse().find((m) => m.role === "tool" && m.pending);
  return (
    <div className={cx("agent-shell grid h-full min-h-0 grid-cols-1", railOpen && "xl:grid-cols-[15rem_minmax(0,1fr)]", stageOpen && (railOpen ? "lg:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)] xl:grid-cols-[15rem_minmax(0,1fr)_minmax(0,0.85fr)]" : "lg:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)]"))} data-testid="operator-workspace" data-visibility={visibility}>
      {/* Left rail: sessions, worktree */}
      {railOpen && (
        <aside className="hidden min-h-0 flex-col border-r border-line bg-side xl:flex" aria-label="Agent sessions">
          <div className="flex items-center gap-2 p-3">
            <Button size="sm" variant="primary" icon={Plus} className="flex-1" onClick={() => void op.openSession(null)} testId="new-session">New chat</Button>
          </div>
          <p className="px-4 pb-1 text-2xs font-semibold tracking-wide text-dim uppercase">Recent</p>
          <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-2" data-testid="session-list">
            {sessions.length === 0 && <li className="px-2 py-3 text-xs text-dim">No chats yet.</li>}
            {sessions.map((s) => (
              <li key={s.id}>
                <button type="button" onClick={() => void op.openSession(s.id)} className={cx("w-full rounded-lg px-2.5 py-2 text-left", state.session?.id === s.id ? "adm-nav-active" : "hover:bg-raised")}>
                  <span className="block truncate text-xs font-medium text-ink">{s.title}</span>
                  <span className="num text-2xs text-dim">{MODE_LABEL[s.mode]} · {s.messageCount} msgs</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="grid gap-2 border-t border-line p-3" data-testid="worktree">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-ink"><GitBranch size={13} aria-hidden />Worktree branch</p>
            {branch ? (
              <>
                <p className="num truncate text-2xs text-dim">{branch}</p>
                <div className="flex gap-1.5"><Button size="sm" variant="primary" icon={GitMerge} onClick={() => void mergeWorktree(true)} testId="worktree-merge">Merge &amp; Publish</Button><Button size="sm" icon={Trash2} onClick={() => void mergeWorktree(false)} testId="worktree-discard">Discard</Button></div>
              </>
            ) : (
              <label className="flex items-center justify-between gap-2 text-xs text-soft">Edit pages on a branch
                <input type="checkbox" role="switch" className="switch" checked={false} onChange={() => void toggleWorktree()} data-testid="worktree-toggle" />
              </label>
            )}
          </div>
        </aside>
      )}

      {/* Center: the chat */}
      <section className={cx("relative min-h-0 flex-col overflow-hidden lg:flex", pane === "chat" ? "flex" : "hidden")} aria-label="Conversation">
        <CodeBackdrop />
        <header className="relative z-10 flex items-center gap-2 border-b border-line bg-[color-mix(in_oklab,var(--adm-bg)_82%,transparent)] px-3 py-2 backdrop-blur">
          <button type="button" className="icon-btn hidden xl:grid" aria-label={railOpen ? "Hide chats" : "Show chats"} aria-pressed={railOpen} onClick={() => setRailOpen(!railOpen)}><PanelLeft size={16} aria-hidden /></button>
          <span className="text-accent" aria-hidden>✦</span>
          <p className="min-w-0 truncate font-display text-sm font-semibold" data-testid="agent-title">{state.session?.title ?? "Sektor Agent"}</p>
          <div className="ml-auto flex items-center gap-1.5">
            <span className="hidden items-center gap-1 text-2xs text-dim sm:inline-flex"><Eye size={13} aria-hidden />Detail</span>
            <div role="radiogroup" aria-label="How much thinking and streaming to show" className="inline-flex rounded-lg border border-line bg-well p-0.5" data-testid="visibility">
              {(["low", "medium", "high"] as const).map((v) => (
                <button key={v} type="button" role="radio" aria-checked={visibility === v} data-testid={`visibility-${v}`} onClick={() => setVisibility(v)}
                  className={cx("rounded-md px-2 py-0.5 text-2xs font-semibold capitalize", visibility === v ? "bg-accent text-accent-ink" : "text-dim hover:text-ink")}>{v === "medium" ? "Med" : v}</button>
              ))}
            </div>
            <button type="button" className={cx("chip hidden h-7 min-h-0 max-w-56 gap-1.5 px-2.5 text-2xs lg:inline-flex", stageOpen && "border-accent text-ink")} aria-pressed={stageOpen} onClick={() => toggleStage(!stageOpen)} data-testid="stage-toggle">
              <MonitorPlay size={13} aria-hidden /><span className="truncate">{focus ? focus.label : "Live stage"}</span>
            </button>
            {state.messages.length > 0 && <button type="button" className="icon-btn size-7! hidden sm:grid" aria-label="Export chat as Markdown" title="Export chat as Markdown" data-testid="export-chat" onClick={exportChat}><Download size={14} aria-hidden /></button>}
            <button type="button" className="chip h-7 min-h-0 px-2.5 text-2xs lg:hidden" onClick={() => setPane("stage")}>Stage</button>
            {onClose && <button type="button" className="icon-btn" aria-label="Close Agent" onClick={onClose}><X size={16} aria-hidden /></button>}
          </div>
        </header>

        <div className="relative z-10 min-h-0 flex-1 overflow-y-auto" data-testid="operator-stream">
          <div className="mx-auto grid w-full max-w-[46rem] gap-5 px-4 pt-6 pb-8">
            {state.messages.length === 0 && (
              <div className="grid gap-6 pt-[8vh]" data-testid="agent-empty">
                <div className="grid gap-2">
                  <p className="font-display text-[clamp(1.6rem,3.2vw,2.3rem)] leading-tight font-semibold tracking-tight">What should we change on the site?</p>
                  <p className="max-w-[34rem] text-sm text-soft">Pages, products, stock, posts, SEO, redirects, languages, theme and code. Point at anything with @, pick a playbook with /, and Shift+Tab to switch mode.</p>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {STARTERS.map((starter) => (
                    <button key={starter.label} type="button" className="agent-starter" data-testid="agent-starter" onClick={() => { setText(starter.prompt); op.setMode(starter.mode); input.current?.focus(); }}>
                      <span className="text-sm font-medium text-ink">{starter.label}</span>
                      <span className="num text-2xs text-dim">{MODE_LABEL[starter.mode]} mode</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {state.messages.map((m, i) => {
              if (m.role === "user") {
                const turnStart = m.turnId && state.messages.findIndex((x) => x.turnId === m.turnId) === i;
                return (
                  <div key={m.id} className={cx("ml-auto grid max-w-[85%] gap-1", m.rewound && "opacity-50")}>
                    {/^Approved\. Run the plan/.test(m.text)
                      ? <p className={cx("agent-user flex items-center gap-2 text-xs", m.rewound && "line-through")} data-testid="plan-approved-chip"><ClipboardList size={14} className="text-accent" aria-hidden />Approved the plan{/Skip step ([\d, ]+)/.exec(m.text) ? `, skipping step ${/Skip step ([\d, ]+)/.exec(m.text)![1]}` : ""}</p>
                      : <p className={cx("agent-user", m.rewound && "line-through")}>{m.text}</p>}
                    {turnStart && !m.rewound && !state.running && m.turnId && (
                      <button type="button" className="justify-self-end text-2xs text-dim hover:text-ink" data-testid="rewind-turn" onClick={() => void op.rewind(m.turnId!).then(() => { setRefresh((r) => r + 1); toast("Turn rewound. Every change it made is undone.", "ok"); }).catch((e: unknown) => toast(errorMessage(e), "warn"))}>
                        <RotateCcw size={11} className="mr-1 inline" aria-hidden />Rewind turn
                      </button>
                    )}
                    {m.rewound && <span className="justify-self-end text-2xs text-dim">Rewound</span>}
                  </div>
                );
              }
              if (m.role === "tool") {
                if (m.toolName === "plan" && state.plan && m.toolCallId === planCallId) {
                  return <PlanCard key={m.id} state={state.plan} running={state.running} onApprove={(skipped, bypass) => void op.approvePlan(skipped, bypass)} onReject={(feedback) => void op.rejectPlan(feedback)} />;
                }
                if (m.toolName === "plan") return null;
                return <ToolCard key={m.id} message={m} visibility={visibility} onJump={(f) => { setManualFocus(f); setFollow(true); toggleStage(true); setPane("stage"); }} />;
              }
              return <AssistantBlock key={m.id} message={m} visibility={visibility} />;
            })}
            {state.approval && (
              <div className="agent-plan grid gap-3 p-4" role="alertdialog" aria-label="Approve this action" data-testid="permission-card">
                <p className="text-sm font-semibold">Allow <span className="num">{state.approval.call.name}.{String(state.approval.call.args.action ?? "")}</span>?</p>
                <p className="text-xs text-soft">{state.approval.focus.label} · {state.approval.reason}</p>
                <pre className="num well max-h-40 overflow-auto p-2 text-2xs text-soft">{JSON.stringify(state.approval.call.args, null, 2)}</pre>
                <div className="flex flex-wrap gap-2">
                  <Button variant="primary" onClick={() => op.answerApproval("approve")} testId="approve">Allow once</Button>
                  <Button onClick={() => op.answerApproval("approve_auto")} testId="approve-auto">Allow &amp; switch to Auto</Button>
                  <Button variant="ghost" onClick={() => op.answerApproval("reject")} testId="reject">Reject</Button>
                </div>
              </div>
            )}
            {state.paused && (
              <div className="agent-plan flex items-center gap-3 p-3" data-testid="continue-card"><p className="flex-1 text-xs text-soft">Paused after 12 steps so you can check the work.</p><Button size="sm" variant="primary" onClick={() => void op.resume()}>Continue</Button></div>
            )}
            {state.error && <p role="alert" className="rounded-[var(--adm-r)] bg-[var(--adm-danger-soft)] px-3 py-2 text-xs text-bad">{state.error}</p>}
            <div ref={bottom} />
          </div>
        </div>

        {/* Composer */}
        <div className="relative z-10 px-3 pb-3" onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }} onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) void dropImage(f); }}>
          <div className={cx("agent-composer mx-auto w-full max-w-[46rem]", state.mode === "bypass" && "is-bypass", state.mode === "plan" && "is-plan")}>
            {(target || busyTool) && (
              <div className="flex items-center gap-1.5 px-3 pt-2.5">
                {target && <><span className="chip num border-accent text-2xs text-ink" data-testid="composer-target">{target}</span><button type="button" className="icon-btn size-6!" aria-label="Clear target" onClick={() => setTarget(null)}><X size={12} aria-hidden /></button></>}
                {busyTool && <span className="num ml-auto truncate text-2xs text-dim agent-shimmer">{busyTool.toolName}.{String(busyTool.call?.args.action ?? "")} · {busyTool.focus?.label}</span>}
              </div>
            )}
            <div className="relative">
              {mention.length > 0 && (
                <ul className="absolute bottom-full left-2 z-20 mb-1 grid w-72 gap-0.5 rounded-[var(--adm-r)] border border-edge bg-card p-1 shadow-lg" role="listbox" data-testid="mention-list">
                  {mention.map((m) => <li key={m}><button type="button" role="option" aria-selected={false} className="num w-full rounded px-2 py-1.5 text-left text-xs hover:bg-raised" onClick={() => complete(m)}>{m}</button></li>)}
                </ul>
              )}
              <textarea ref={input} value={text} rows={1} data-testid="composer-input" aria-label="Message the Agent" placeholder={state.mode === "plan" ? "Describe the change. I will read, then propose a plan." : "Ask anything, @ to target, / for a playbook"}
                onChange={(e) => onType(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Tab" && e.shiftKey) { e.preventDefault(); op.cycleMode(); return; }
                  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (mention[0]) complete(mention[0]); else submit(); }
                  if (e.key === "Escape") { if (mention.length) setMention([]); else if (state.running) op.stop(); }
                }}
                className="block max-h-60 min-h-12 w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-[0.92rem] leading-6 text-ink outline-none placeholder:text-dim" />
            </div>
            <div className="flex flex-wrap items-center gap-1.5 px-2.5 pb-2.5">
              <div role="radiogroup" aria-label="Permission mode" className="inline-flex rounded-full border border-line bg-well p-0.5" data-testid="mode-pill" title="Shift+Tab to switch">
                {MODES.map(({ mode, icon: Icon }) => (
                  <button key={mode} type="button" role="radio" aria-checked={state.mode === mode} title={MODE_HINT[mode]} data-testid={`mode-${mode}`} onClick={() => op.setMode(mode)}
                    className={cx("inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-2xs font-semibold", state.mode === mode ? (mode === "bypass" ? "bg-[var(--adm-danger)] text-white" : "bg-accent text-accent-ink") : "text-dim hover:text-ink")}>
                    <Icon size={12} aria-hidden />{MODE_LABEL[mode]}
                  </button>
                ))}
              </div>
              <select className="input h-7 min-h-0 w-auto max-w-44 rounded-full py-0 pr-7 text-2xs" aria-label="Model" data-testid="model-switcher" value={profileId ?? ""} onChange={(e) => setProfileId(e.target.value || null)}>
                {profiles.length === 0 && <option value="">No provider yet</option>}
                {profiles.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.model}</option>)}
              </select>
              {i18n.locales.length > 1 && (
                <span className="inline-flex rounded-full border border-line p-0.5" role="radiogroup" aria-label="Reply language">
                  {i18n.locales.map((l) => <button key={l.code} type="button" role="radio" aria-checked={locale === l.code} onClick={() => setLocale(l.code)} className={cx("rounded-full px-2 py-0.5 text-2xs font-semibold uppercase", locale === l.code ? "bg-accent text-accent-ink" : "text-soft")}>{l.code}</button>)}
                </span>
              )}
              <button type="button" className="icon-btn size-7!" aria-label="Click to target" aria-pressed={targeting} data-testid="target-crosshair" onClick={() => { setTargeting(!targeting); toggleStage(true); setPane("stage"); }}><Crosshair size={14} aria-hidden /></button>
              <button type="button" className="icon-btn size-7!" aria-label="Inspect viewport" data-testid="inspect-viewport" onClick={() => void inspectNow()}><ScanSearch size={14} aria-hidden /></button>
              <label className="icon-btn size-7! cursor-pointer" aria-label="Attach an image"><ImagePlus size={14} aria-hidden /><input type="file" accept="image/*" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) void dropImage(f); e.target.value = ""; }} /></label>
              <span className="num ml-auto text-2xs text-dim" data-testid="usage">{visibility !== "low" && state.usage.input + state.usage.output > 0 ? `${state.usage.input.toLocaleString()} in · ${state.usage.output.toLocaleString()} out` : ""}</span>
              {state.running
                ? <button type="button" className="agent-send is-stop" aria-label="Stop" onClick={op.stop} data-testid="stop"><CircleStop size={16} aria-hidden /></button>
                : <button type="button" className="agent-send" aria-label="Send" onClick={submit} disabled={!text.trim()} data-testid="send"><ArrowUp size={16} aria-hidden /></button>}
            </div>
          </div>
          <p className="mx-auto mt-1.5 max-w-[46rem] px-2 text-center text-2xs text-dim">{profiles.length === 0 ? `Add a provider in Settings, AI Providers. ${LLM_PROVIDER_PRESETS["opencode-go"].label} is the default.` : `${MODE_LABEL[state.mode]}: ${MODE_HINT[state.mode]}. Every turn can be rewound.`}</p>
          <p className="sr-only" aria-live="polite">{`Mode ${MODE_LABEL[state.mode]}`}</p>
        </div>
      </section>

      {/* Right stage */}
      <div className={cx("min-h-0 min-w-0 flex-col border-l border-line", pane === "stage" ? "flex" : "hidden", stageOpen ? "lg:flex" : "lg:hidden")}>
        <div className="flex items-center gap-2 border-b border-line px-3 py-2">
          <button type="button" className="chip lg:hidden" onClick={() => setPane("chat")}>Back to chat</button>
          <button type="button" className="icon-btn ml-auto hidden lg:grid" aria-label="Hide stage" onClick={() => toggleStage(false)}><X size={15} aria-hidden /></button>
        </div>
        <LiveFollowStage focus={focus} refresh={refresh} follow={follow} setFollow={setFollow} targeting={targeting} onTargetPicked={onPicked} bind={(h) => { stageHandle.current = h; }} />
      </div>
    </div>
  );
}
