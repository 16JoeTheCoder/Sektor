import {
  LLM_PROVIDER_PRESETS, OPERATOR_MODES,
  type AgentFocusTarget, type LlmProfileInfo, type OperatorLaunchContext, type OperatorMode, type OperatorSessionSummary, type SlashPlaybook, type TargetPickedMessage,
} from "@sektor/core";
import { Check, ChevronRight, CircleStop, Crosshair, GitBranch, GitMerge, ImagePlus, Plus, RotateCcw, ScanSearch, SendHorizonal, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errorMessage, uploadMedia } from "../lib/api";
import { useAdmin } from "../lib/context";
import { toast } from "../lib/dialog";
import { Button, cx, Empty } from "../ui/kit";
import { planFrom, useOperator, type StageBridge, type StreamMessage } from "./engine";
import { LiveFollowStage, type StageHandle } from "./LiveFollowStage";

const MODE_LABEL: Record<OperatorMode, string> = { plan: "Plan", manual: "Manual", auto: "Auto", bypass: "Bypass" };
const MODE_HINT: Record<OperatorMode, string> = { plan: "Reads only, ends with a plan", manual: "Every write waits for you", auto: "Writes run, destructive steps wait", bypass: "Writes run without asking" };

function ToolCard({ message, onJump }: { message: StreamMessage; onJump: (focus: AgentFocusTarget) => void }) {
  const [open, setOpen] = useState(false);
  const preview = message.text.length > 160 ? `${message.text.slice(0, 160)}…` : message.text;
  return (
    <div className={cx("well text-xs", message.rewound && "opacity-50 line-through")} data-testid="tool-card">
      <div className="flex items-center gap-2 px-3 py-2">
        <span className={cx("size-1.5 shrink-0 rounded-full", message.isError ? "bg-bad" : "bg-ok")} aria-hidden />
        <span className="num font-semibold text-ink">{message.toolName}</span>
        <span className="min-w-0 flex-1 truncate text-soft">{message.focus?.label}</span>
        {message.focus && <button type="button" className="chip h-6 min-h-0 px-2" data-testid="jump-to-tab" onClick={() => onJump(message.focus!)}>Jump to Tab</button>}
        <button type="button" className="icon-btn size-6!" aria-expanded={open} aria-label="Show result" onClick={() => setOpen(!open)}><ChevronRight size={13} className={cx("transition-transform", open && "rotate-90")} aria-hidden /></button>
      </div>
      {message.diff && (
        <div className="grid gap-1 border-t border-line px-3 py-2" data-testid="tool-diff">
          {Object.keys(message.diff.after as object).filter((k) => JSON.stringify((message.diff!.before as Record<string, unknown>)[k]) !== JSON.stringify((message.diff!.after as Record<string, unknown>)[k])).slice(0, 4).map((k) => (
            <div key={k} className="num grid gap-0.5"><span className="text-dim">{k}</span>
              <span className="rounded bg-[var(--adm-danger-soft)] px-1.5 text-bad line-through">{String((message.diff!.before as Record<string, unknown>)[k] ?? "")}</span>
              <span className="rounded bg-[var(--adm-success-soft)] px-1.5 text-ok">{String((message.diff!.after as Record<string, unknown>)[k] ?? "")}</span>
            </div>
          ))}
        </div>
      )}
      {open ? <pre className="num max-h-64 overflow-auto border-t border-line p-3 whitespace-pre-wrap text-soft">{message.text}</pre> : <p className="num truncate border-t border-line px-3 py-1.5 text-dim">{preview}</p>}
    </div>
  );
}

function AssistantBlock({ message }: { message: StreamMessage }) {
  const plan = planFrom(message.text);
  return (
    <div className={cx("grid gap-2", message.rewound && "opacity-50")}>
      {message.thinking && (
        <details className="text-xs text-dim" data-testid="thinking">
          <summary className="cursor-pointer select-none">Thinking{message.pending ? "…" : ""}</summary>
          <p className="mt-1 border-l-2 border-line pl-3 whitespace-pre-wrap">{message.thinking}</p>
        </details>
      )}
      {message.text && <p className={cx("text-[0.875rem] leading-6 whitespace-pre-wrap text-ink", message.rewound && "line-through")}>{message.text}</p>}
      {plan.length > 1 && (
        <ol className="well grid gap-1 p-3 text-xs" aria-label="Plan" data-testid="plan-checklist">
          {plan.map((step, i) => <li key={i} className="flex gap-2"><span className={cx("grid size-4 shrink-0 place-items-center rounded border", step.done ? "border-ok bg-ok text-accent-ink" : "border-edge")} aria-hidden>{step.done && <Check size={10} />}</span><span className="text-soft">{step.text}</span></li>)}
        </ol>
      )}
      {message.pending && !message.text && !message.thinking && <span className="boot-bar" aria-label="Waiting for the model" />}
    </div>
  );
}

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
  useEffect(() => { bottom.current?.scrollIntoView({ block: "end" }); }, [state.messages.length, state.approval]);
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

  const modeRing = state.mode === "bypass";
  return (
    <div className="grid h-full min-h-0 grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] xl:grid-cols-[15rem_minmax(0,1fr)_minmax(0,1.15fr)]" data-testid="operator-workspace">
      {/* Left rail: threads, worktree */}
      <aside className="hidden min-h-0 flex-col border-r border-line bg-side xl:flex" aria-label="Operator sessions">
        <div className="flex items-center gap-2 border-b border-line p-3">
          <p className="flex-1 font-display text-sm font-semibold">Operator</p>
          <Button size="sm" icon={Plus} onClick={() => void op.openSession(null)} testId="new-session">New</Button>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto p-2" data-testid="session-list">
          {sessions.length === 0 && <li className="px-2 py-3 text-xs text-dim">No sessions yet.</li>}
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

      {/* Center: stream + composer */}
      <section className={cx("min-h-0 flex-col border-line lg:flex lg:border-r", pane === "chat" ? "flex" : "hidden")} aria-label="Conversation">
        <div className="flex items-center gap-2 border-b border-line px-3 py-2 lg:hidden">
          <button type="button" className="chip" aria-pressed={pane === "chat"} onClick={() => setPane("chat")}>Chat</button>
          <button type="button" className="chip" aria-pressed={false} onClick={() => setPane("stage")}>Stage</button>
          {onClose && <button type="button" className="icon-btn ml-auto" aria-label="Close Operator" onClick={onClose}><X size={16} aria-hidden /></button>}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4" data-testid="operator-stream">
          {state.messages.length === 0 && (
            <Empty icon={ScanSearch} title="Ask the Operator" body="Point it at a page, section, SKU, image or file with @, or pick a playbook with /. Shift+Tab switches the permission mode." />
          )}
          <div className="grid gap-4">
            {state.messages.map((m, i) => {
              if (m.role === "user") {
                const turnStart = m.turnId && state.messages.findIndex((x) => x.turnId === m.turnId) === i;
                return (
                  <div key={m.id} className={cx("ml-auto grid max-w-[85%] gap-1", m.rewound && "opacity-50")}>
                    <p className={cx("rounded-[var(--adm-r-lg)] bg-raised px-3.5 py-2 text-[0.875rem] whitespace-pre-wrap", m.rewound && "line-through")}>{m.text}</p>
                    {turnStart && !m.rewound && !state.running && m.turnId && (
                      <button type="button" className="justify-self-end text-2xs text-dim hover:text-ink" data-testid="rewind-turn" onClick={() => void op.rewind(m.turnId!).then(() => { setRefresh((r) => r + 1); toast("Turn rewound. Every change it made is undone.", "ok"); }).catch((e: unknown) => toast(errorMessage(e), "warn"))}>
                        <RotateCcw size={11} className="mr-1 inline" aria-hidden />Rewind turn
                      </button>
                    )}
                    {m.rewound && <span className="justify-self-end text-2xs text-dim">Rewound</span>}
                  </div>
                );
              }
              if (m.role === "tool") return <ToolCard key={m.id} message={m} onJump={(f) => { setManualFocus(f); setFollow(true); }} />;
              return <AssistantBlock key={m.id} message={m} />;
            })}
            {state.approval && (
              <div className="card grid gap-3 border-accent p-4" role="alertdialog" aria-label="Approve this action" data-testid="permission-card">
                <p className="text-sm font-semibold">Allow <span className="num">{state.approval.call.name}.{String(state.approval.call.args.action ?? "")}</span>?</p>
                <p className="text-xs text-soft">{state.approval.focus.label} · {state.approval.reason}</p>
                <pre className="num well max-h-40 overflow-auto p-2 text-2xs text-soft">{JSON.stringify(state.approval.call.args, null, 2)}</pre>
                <div className="flex flex-wrap gap-2">
                  <Button variant="primary" onClick={() => op.answerApproval("approve")} testId="approve">Approve</Button>
                  <Button onClick={() => op.answerApproval("approve_auto")} testId="approve-auto">Approve &amp; Auto</Button>
                  <Button variant="ghost" onClick={() => op.answerApproval("reject")} testId="reject">Reject</Button>
                </div>
              </div>
            )}
            {state.paused && (
              <div className="card flex items-center gap-3 p-3" data-testid="continue-card"><p className="flex-1 text-xs text-soft">Paused after 12 steps so you can check the work.</p><Button size="sm" variant="primary" onClick={() => void op.resume()}>Continue</Button></div>
            )}
            {state.error && <p role="alert" className="rounded-[var(--adm-r)] bg-[var(--adm-danger-soft)] px-3 py-2 text-xs text-bad">{state.error}</p>}
            <div ref={bottom} />
          </div>
        </div>

        {/* Composer */}
        <div className="border-t border-line p-3" onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }} onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) void dropImage(f); }}>
          {target && (
            <div className="mb-2 flex items-center gap-1.5"><span className="chip num border-accent text-ink" data-testid="composer-target">{target}</span><button type="button" className="icon-btn size-6!" aria-label="Clear target" onClick={() => setTarget(null)}><X size={12} aria-hidden /></button></div>
          )}
          <div className="relative">
            {mention.length > 0 && (
              <ul className="absolute bottom-full left-0 z-20 mb-1 grid w-72 gap-0.5 rounded-[var(--adm-r)] border border-edge bg-card p-1 shadow-lg" role="listbox" data-testid="mention-list">
                {mention.map((m) => <li key={m}><button type="button" role="option" aria-selected={false} className="num w-full rounded px-2 py-1.5 text-left text-xs hover:bg-raised" onClick={() => complete(m)}>{m}</button></li>)}
              </ul>
            )}
            <textarea ref={input} value={text} rows={3} data-testid="composer-input" aria-label="Message the Operator" placeholder="Ask, or type @ to target and / for a playbook"
              onChange={(e) => onType(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Tab" && e.shiftKey) { e.preventDefault(); op.cycleMode(); return; }
                if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (mention[0]) complete(mention[0]); else submit(); }
                if (e.key === "Escape") setMention([]);
              }}
              className="input min-h-20 resize-none" />
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <button type="button" data-testid="mode-pill" title={`${MODE_HINT[state.mode]}. Shift+Tab to switch.`} onClick={op.cycleMode}
              className={cx("chip font-semibold", modeRing ? "border-[#E83B1F] text-ink ring-2 ring-[#E83B1F]" : state.mode === "plan" ? "text-soft" : "text-ink")} aria-label={`Mode: ${MODE_LABEL[state.mode]}`}>
              {MODE_LABEL[state.mode]}
            </button>
            <select className="input h-7 min-h-0 w-auto py-0 pr-7 text-xs" aria-label="Model" data-testid="model-switcher" value={profileId ?? ""} onChange={(e) => setProfileId(e.target.value || null)}>
              {profiles.length === 0 && <option value="">No provider yet</option>}
              {profiles.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.model}</option>)}
            </select>
            {i18n.locales.length > 1 && (
              <span className="inline-flex rounded-full border border-line p-0.5" role="radiogroup" aria-label="Reply language">
                {i18n.locales.map((l) => <button key={l.code} type="button" role="radio" aria-checked={locale === l.code} onClick={() => setLocale(l.code)} className={cx("rounded-full px-2 py-0.5 text-2xs font-semibold uppercase", locale === l.code ? "bg-accent text-accent-ink" : "text-soft")}>{l.code}</button>)}
              </span>
            )}
            <button type="button" className="icon-btn" aria-label="Click to target" aria-pressed={targeting} data-testid="target-crosshair" onClick={() => { setTargeting(!targeting); setPane("stage"); }}><Crosshair size={15} aria-hidden /></button>
            <button type="button" className="icon-btn" aria-label="Inspect viewport" data-testid="inspect-viewport" onClick={() => void inspectNow()}><ScanSearch size={15} aria-hidden /></button>
            <label className="icon-btn cursor-pointer" aria-label="Attach an image"><ImagePlus size={15} aria-hidden /><input type="file" accept="image/*" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) void dropImage(f); e.target.value = ""; }} /></label>
            <span className="num ml-auto text-2xs text-dim">{state.usage.input + state.usage.output > 0 ? `${state.usage.input}↑ ${state.usage.output}↓` : ""}</span>
            {state.running
              ? <Button size="sm" variant="danger" icon={CircleStop} onClick={op.stop} testId="stop">Stop</Button>
              : <Button size="sm" variant="primary" icon={SendHorizonal} onClick={submit} disabled={!text.trim()} testId="send">Send</Button>}
          </div>
          {profiles.length === 0 && <p className="mt-2 text-2xs text-dim">Add an AI provider in Settings, AI Providers. {LLM_PROVIDER_PRESETS["opencode-go"].label} is the default.</p>}
          <p className="sr-only" aria-live="polite">{OPERATOR_MODES.includes(state.mode) ? `Mode ${MODE_LABEL[state.mode]}` : ""}</p>
        </div>
      </section>

      {/* Right stage */}
      <div className={cx("min-h-0 min-w-0 flex-col lg:flex", pane === "stage" ? "flex" : "hidden")}>
        <div className="flex items-center gap-2 border-b border-line px-3 py-2 lg:hidden">
          <button type="button" className="chip" onClick={() => setPane("chat")}>Back to chat</button>
        </div>
        <LiveFollowStage focus={focus} refresh={refresh} follow={follow} setFollow={setFollow} targeting={targeting} onTargetPicked={onPicked} bind={(h) => { stageHandle.current = h; }} />
      </div>
    </div>
  );
}
