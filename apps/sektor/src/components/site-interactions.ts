/**
 * Lightweight, zero-dependency vanilla JS interactivity for Sektor public landing sections.
 * Zero React, zero Admin SPA, zero third-party bundles. Safe to re-run after live preview DOM swaps.
 */

const reducedMotion = (): boolean =>
  typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => window.setTimeout(resolve, reducedMotion() ? 0 : ms));

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch] ?? ch));
}

function bindHeroConsole(root: HTMLElement): void {
  if (root.dataset.bound === "1") return;
  root.dataset.bound = "1";

  const form = root.querySelector<HTMLFormElement>("[data-console-form]");
  const input = root.querySelector<HTMLInputElement>("[data-console-input]");
  const runBtn = root.querySelector<HTMLButtonElement>("[data-console-run]");
  const log = root.querySelector<HTMLElement>("[data-console-log]");
  const tokEl = root.querySelector<HTMLElement>("[data-console-tokens]");
  const undoBtn = root.querySelector<HTMLButtonElement>("[data-console-undo]");
  const surface = root.querySelector<HTMLElement>("[data-console-surface]");
  const hud = root.querySelector<HTMLElement>("[data-console-hud]");
  const headlineEl = root.querySelector<HTMLElement>("[data-surface-headline]");
  const subEl = root.querySelector<HTMLElement>("[data-surface-sub]");
  const badgeEl = root.querySelector<HTMLElement>("[data-surface-badge]");
  const ctaEl = root.querySelector<HTMLElement>("[data-surface-cta]");
  const skuList = root.querySelector<HTMLElement>("[data-surface-skus]");

  if (!log || !surface || !headlineEl || !subEl || !ctaEl) return;
  const logEl = log;
  const surfaceEl = surface;
  const headNode = headlineEl;
  const subNode = subEl;
  const ctaNode = ctaEl;

  const briefBudget = Number(root.dataset.briefBudget) || 380;
  const siteTitle = root.dataset.siteName || "Sektor";
  const gates = {
    dry: root.querySelector<HTMLElement>('[data-gate="dry"]'),
    apca: root.querySelector<HTMLElement>('[data-gate="apca"]'),
    policy: root.querySelector<HTMLElement>('[data-gate="policy"]'),
    rb: root.querySelector<HTMLElement>('[data-gate="rb"]'),
  };

  let busy = false;
  let rev = 2;
  let tokTotal = 0;
  const undoStack: Array<{ label: string; revert: () => void }> = [];

  const setGate = (key: keyof typeof gates, state: "" | "pass" | "fail") => {
    const el = gates[key];
    if (!el) return;
    el.dataset.state = state;
  };

  const resetGates = () => {
    setGate("dry", "");
    setGate("apca", "");
    setGate("policy", "");
    setGate("rb", "");
  };

  const setTokens = (value: number) => {
    tokTotal = value;
    if (tokEl) tokEl.textContent = String(value);
  };

  const appendLine = (kind: string, html: string) => {
    const row = document.createElement("div");
    row.className = `console-line console-line-${kind}`;
    row.innerHTML = html;
    logEl.append(row);
    logEl.scrollTop = logEl.scrollHeight;
  };

  const flashTarget = (el: HTMLElement | null) => {
    if (!el) return;
    el.classList.remove("is-flashing");
    void el.offsetWidth;
    el.classList.add("is-flashing");
    window.setTimeout(() => el.classList.remove("is-flashing"), 1200);
  };

  const updateUndoState = () => {
    if (undoBtn) undoBtn.disabled = busy || undoStack.length === 0;
  };

  interface Step {
    kind: string;
    html: string;
    tok?: number;
    gate?: [keyof typeof gates, "pass" | "fail"];
    wait?: number;
  }

  function buildPlan(rawPrompt: string): { steps: Step[]; apply?: () => void; revert?: () => void; label: string } {
    const lower = rawPrompt.toLowerCase();
    const nextSnap = `snap_${String(undoStack.length + 1).padStart(2, "0")}`;

    if (/roll\s*back|undo|revert/.test(lower)) {
      if (undoStack.length === 0) {
        return {
          label: "Rollback check",
          steps: [
            { kind: "tool", html: `▸ <strong>site_brief</strong>() <span class="dim">→ ${Math.min(briefBudget, 312)} tok · rev ${rev}</span>`, tok: Math.min(briefBudget, 312) },
            { kind: "tool", html: `▸ <strong>cms_memory</strong>({ action: "flight_sessions", limit: 3 })`, tok: 38 },
            { kind: "ok", html: "✓ Working tree matches published snapshot. Run an edit above to create a rollback point.", gate: ["rb", "pass"] },
          ],
        };
      }
      return {
        label: "Rollback",
        steps: [
          { kind: "tool", html: `▸ <strong>cms_memory</strong>({ action: "flight_sessions", limit: 1 })`, tok: 42 },
          { kind: "tool", html: `▸ <strong>cms_memory</strong>({ action: "flight_rollback", id: "snap_${String(undoStack.length).padStart(2, "0")}" })`, tok: 54, gate: ["dry", "pass"] },
          { kind: "ok", html: `✓ Reverted to rev ${Math.max(1, rev - 1)} · live surface restored`, gate: ["rb", "pass"] },
        ],
        apply() {
          const last = undoStack.pop();
          if (last) {
            last.revert();
            rev = Math.max(1, rev - 1);
          }
          if (hud) hud.textContent = `6/6 sectors online · rev ${rev} · public site UP`;
          updateUndoState();
        },
      };
    }

    if (/contrast|apca|readable|legib|color|button/.test(lower)) {
      const alreadyFixed = surfaceEl.dataset.contrastFixed === "1";
      if (alreadyFixed) {
        return {
          label: "Contrast check",
          steps: [
            { kind: "tool", html: `▸ <strong>cms_verify</strong>({ scope: "theme" }) <span class="dim">→ APCA |Lc| 92 (min 45)</span>`, tok: 58, gate: ["apca", "pass"] },
            { kind: "ok", html: "✓ All 7 theme contrast pairs pass APCA. Ready to ship.", gate: ["policy", "pass"] },
          ],
        };
      }
      return {
        label: "Fix APCA contrast",
        steps: [
          { kind: "tool", html: `▸ <strong>cms_verify</strong>({ scope: "theme" })`, tok: 64 },
          { kind: "bad", html: `✗ button contrast |Lc| 19 &lt; 45 required · CONTRAST_BLOCKED`, gate: ["apca", "fail"], wait: 480 },
          { kind: "tool", html: `▸ <strong>cms_patch</strong>({ mode: "theme", _rev: ${rev}, dryRun: true })`, tok: 68, gate: ["dry", "pass"] },
          { kind: "del", html: `− accentInk: #6B7B94 on #2B3952` },
          { kind: "add", html: `+ accent: #6CB0FF · accentInk: #04101F` },
          { kind: "tool", html: `▸ <strong>cms_verify</strong>({ scope: "theme" }) <span class="dim">→ |Lc| 92 · score 100/100</span>`, tok: 44, gate: ["apca", "pass"] },
          { kind: "ok", html: `✓ Published rev ${rev + 1} · snapshot ${nextSnap}`, gate: ["rb", "pass"] },
        ],
        apply() {
          surfaceEl.dataset.contrastFixed = "1";
          ctaNode.classList.add("is-high-contrast");
          flashTarget(ctaNode);
          rev += 1;
          if (hud) hud.textContent = `6/6 sectors online · rev ${rev} · APCA verified`;
        },
        revert() {
          delete surfaceEl.dataset.contrastFixed;
          ctaNode.classList.remove("is-high-contrast");
          flashTarget(ctaNode);
        },
      };
    }

    if (/sku|product|catalogue|catalog|item/.test(lower)) {
      let created: HTMLElement | null = null;
      const skuCount = (skuList?.children.length ?? 2) + 1;
      const skuCode = `SKU-0${skuCount}`;
      const skuName = rawPrompt.length > 34 ? "Edge Starter Kit" : "Cloudflare Worker Kit";
      return {
        label: `Add ${skuCode}`,
        steps: [
          { kind: "tool", html: `▸ <strong>site_brief</strong>() <span class="dim">→ ${Math.min(briefBudget, 324)} tok · 6 sectors</span>`, tok: Math.min(briefBudget, 324) },
          { kind: "tool", html: `▸ <strong>cms_read</strong>({ target: "records", slug: "product-catalogue", limit: 4 })`, tok: 48 },
          { kind: "tool", html: `▸ <strong>cms_patch</strong>({ mode: "record", slug: "product-catalogue", dryRun: true })`, tok: 62, gate: ["dry", "pass"] },
          { kind: "add", html: `+ record.sku: "${skuCode}" · "${escapeHtml(skuName)}"` },
          { kind: "add", html: `+ status: "published" · stock: "In stock"` },
          { kind: "tool", html: `▸ <strong>cms_verify</strong>({ scope: "page", slug: "home" }) <span class="dim">→ 100/100</span>`, tok: 40, gate: ["policy", "pass"] },
          { kind: "ok", html: `✓ Committed rev ${rev + 1} · snapshot ${nextSnap}`, gate: ["rb", "pass"] },
        ],
        apply() {
          if (!skuList) return;
          created = document.createElement("div");
          created.className = "surface-sku is-new";
          created.innerHTML = `<span class="surface-sku-code">${skuCode}</span><strong>${escapeHtml(skuName)}</strong><span class="surface-sku-pill">In stock</span>`;
          skuList.prepend(created);
          flashTarget(created);
          rev += 1;
          if (hud) hud.textContent = `6/6 sectors online · rev ${rev} · catalogue synced`;
        },
        revert() {
          created?.remove();
        },
      };
    }

    if (/headline|hero|publish|title/.test(lower)) {
      const prevHead = headNode.textContent || "";
      const prevBadge = badgeEl?.textContent || "";
      const nextHead = `${siteTitle} ships in one Worker.`;
      const nextBadge = "Published · rev " + String(rev + 1);
      return {
        label: "Update hero headline",
        steps: [
          { kind: "tool", html: `▸ <strong>site_brief</strong>() <span class="dim">→ ${Math.min(briefBudget, 318)} tok · rev ${rev}</span>`, tok: Math.min(briefBudget, 318) },
          { kind: "tool", html: `▸ <strong>cms_read</strong>({ target: "section", slug: "home", id: "hero" })`, tok: 44 },
          { kind: "tool", html: `▸ <strong>cms_patch</strong>({ mode: "page", slug: "home", _rev: ${rev}, dryRun: true })`, tok: 66, gate: ["dry", "pass"] },
          { kind: "del", html: `− /sections/0/props/headline: "${escapeHtml(prevHead)}"` },
          { kind: "add", html: `+ /sections/0/props/headline: "${escapeHtml(nextHead)}"` },
          { kind: "tool", html: `▸ <strong>cms_verify</strong>({ scope: "page", slug: "home" }) <span class="dim">→ 100/100 · APCA ok</span>`, tok: 46, gate: ["policy", "pass"] },
          { kind: "ok", html: `✓ Published rev ${rev + 1} · snapshot ${nextSnap}`, gate: ["rb", "pass"] },
        ],
        apply() {
          headNode.textContent = nextHead;
          if (badgeEl) badgeEl.textContent = nextBadge;
          setGate("apca", "pass");
          flashTarget(headNode);
          rev += 1;
          if (hud) hud.textContent = `6/6 sectors online · rev ${rev} · published`;
        },
        revert() {
          headNode.textContent = prevHead;
          if (badgeEl) badgeEl.textContent = prevBadge;
          flashTarget(headNode);
        },
      };
    }

    const prevSub = subNode.textContent || "";
    const cleanPrompt = rawPrompt.trim().slice(0, 72);
    const nextSub = cleanPrompt.endsWith(".") ? cleanPrompt : `${cleanPrompt}.`;
    return {
      label: "Update hero lede",
      steps: [
        { kind: "tool", html: `▸ <strong>site_brief</strong>() <span class="dim">→ ${Math.min(briefBudget, 316)} tok · rev ${rev}</span>`, tok: Math.min(briefBudget, 316) },
        { kind: "tool", html: `▸ <strong>cms_read</strong>({ target: "section", slug: "home", id: "hero" })`, tok: 42 },
        { kind: "tool", html: `▸ <strong>cms_patch</strong>({ mode: "page", slug: "home", _rev: ${rev}, dryRun: true })`, tok: 64, gate: ["dry", "pass"] },
        { kind: "del", html: `− /sections/0/props/lede: "${escapeHtml(prevSub.slice(0, 48))}"` },
        { kind: "add", html: `+ /sections/0/props/lede: "${escapeHtml(nextSub)}"` },
        { kind: "tool", html: `▸ <strong>cms_verify</strong>({ scope: "page", slug: "home" }) <span class="dim">→ 100/100</span>`, tok: 44, gate: ["policy", "pass"] },
        { kind: "ok", html: `✓ Applied rev ${rev + 1} · snapshot ${nextSnap}`, gate: ["rb", "pass"] },
      ],
      apply() {
        subNode.textContent = nextSub;
        setGate("apca", "pass");
        flashTarget(subNode);
        rev += 1;
        if (hud) hud.textContent = `6/6 sectors online · rev ${rev} · public site UP`;
      },
      revert() {
        subNode.textContent = prevSub;
        flashTarget(subNode);
      },
    };
  }

  async function execute(promptText: string): Promise<void> {
    const clean = promptText.trim();
    if (!clean || busy) return;
    busy = true;
    if (runBtn) runBtn.disabled = true;
    updateUndoState();
    logEl.innerHTML = "";
    resetGates();
    setTokens(0);

    appendLine("usr", `› ${escapeHtml(clean)}`);
    const plan = buildPlan(clean);

    for (const step of plan.steps) {
      await sleep(step.wait ?? 260);
      appendLine(step.kind, step.html);
      if (step.tok) setTokens(tokTotal + step.tok);
      if (step.gate) setGate(step.gate[0], step.gate[1]);
    }

    if (plan.apply) {
      await sleep(180);
      plan.apply();
      if (plan.revert) {
        undoStack.push({ label: plan.label, revert: plan.revert });
      }
    }

    busy = false;
    if (runBtn) runBtn.disabled = false;
    updateUndoState();
  }

  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!input) return;
    const value = input.value.trim() || input.placeholder;
    input.value = "";
    void execute(value);
  });

  root.querySelectorAll<HTMLButtonElement>("[data-console-pill]").forEach((pill) => {
    pill.addEventListener("click", () => {
      const promptText = pill.textContent?.trim() ?? "";
      if (promptText) void execute(promptText);
    });
  });

  undoBtn?.addEventListener("click", () => {
    if (busy || undoStack.length === 0) return;
    const last = undoStack.pop();
    if (!last) return;
    last.revert();
    rev = Math.max(1, rev - 1);
    appendLine("ok", `↶ Rolled back "${escapeHtml(last.label)}" · rev ${rev} restored`);
    setGate("rb", "pass");
    if (hud) hud.textContent = `6/6 sectors online · rev ${rev} · public site UP`;
    updateUndoState();
  });

  updateUndoState();
}

function bindSectorRack(root: HTMLElement): void {
  if (root.dataset.bound === "1") return;
  root.dataset.bound = "1";

  const cards = [...root.querySelectorAll<HTMLButtonElement>("[data-rack-card]")];
  const onlineCountEl = root.querySelector<HTMLElement>("[data-rack-online]");
  const statusEl = root.querySelector<HTMLElement>("[data-rack-status]");
  const routeEl = root.querySelector<HTMLElement>("[data-rack-endpoint]");
  const restoreAllBtn = root.querySelector<HTMLButtonElement>("[data-rack-restore-all]");
  const faulted = new Set<string>();

  function render(message?: string, activeEndpoint?: string) {
    const total = cards.length;
    const online = total - faulted.size;
    cards.forEach((card) => {
      const slug = card.dataset.slug ?? "";
      const isFaulted = faulted.has(slug);
      card.classList.toggle("is-faulted", isFaulted);
      card.setAttribute("aria-pressed", String(isFaulted));
      const stateBadge = card.querySelector<HTMLElement>("[data-card-state]");
      const actionLabel = card.querySelector<HTMLElement>("[data-card-action]");
      if (stateBadge) stateBadge.textContent = isFaulted ? "ISOLATED" : "ONLINE";
      if (actionLabel) actionLabel.textContent = isFaulted ? "Restore sector" : "Simulate fault";
    });
    if (onlineCountEl) onlineCountEl.textContent = `${online}/${total}`;
    if (statusEl) {
      statusEl.textContent =
        message ??
        (faulted.size > 0
          ? `${faulted.size} sector isolated. All other sectors and public routes keep serving.`
          : "All sectors nominal. Click any sector to simulate fault isolation.");
    }
    if (routeEl && activeEndpoint) {
      routeEl.textContent = activeEndpoint;
    }
    if (restoreAllBtn) {
      restoreAllBtn.hidden = faulted.size === 0;
    }
  }

  cards.forEach((card) => {
    card.addEventListener("click", () => {
      const slug = card.dataset.slug ?? "";
      const name = card.dataset.name ?? slug;
      const endpoint = card.dataset.endpoint ?? `/api/public/sectors/${slug}`;
      if (faulted.has(slug)) {
        faulted.delete(slug);
        render(`${name} restored to ONLINE. Zero impact on public routes.`, endpoint);
      } else {
        faulted.add(slug);
        const remaining = cards.length - faulted.size;
        render(`${name} isolated. ${remaining}/${cards.length} sibling sectors & public site remain UP.`, endpoint);
      }
    });
  });

  restoreAllBtn?.addEventListener("click", () => {
    faulted.clear();
    render("All sectors restored. Public site remained UP throughout.");
  });

  render();
}

function bindToolsRail(root: HTMLElement): void {
  if (root.dataset.bound === "1") return;
  root.dataset.bound = "1";

  const buttons = [...root.querySelectorAll<HTMLButtonElement>("[data-tool-btn]")];
  const activeName = root.querySelector<HTMLElement>("[data-tool-active-name]");
  const activeSummary = root.querySelector<HTMLElement>("[data-tool-active-summary]");
  const activeExample = root.querySelector<HTMLElement>("[data-tool-active-example]");
  if (buttons.length === 0) return;

  function select(index: number) {
    const clamped = ((index % buttons.length) + buttons.length) % buttons.length;
    buttons.forEach((btn, i) => {
      const selected = i === clamped;
      btn.classList.toggle("is-active", selected);
      btn.setAttribute("aria-selected", String(selected));
      btn.tabIndex = selected ? 0 : -1;
    });
    const active = buttons[clamped];
    if (!active) return;
    if (activeName) activeName.textContent = active.dataset.toolName ?? "";
    if (activeSummary) activeSummary.textContent = active.dataset.toolSummary ?? "";
    if (activeExample) activeExample.textContent = active.dataset.toolExample ?? "";
  }

  buttons.forEach((btn, index) => {
    btn.addEventListener("click", () => select(index));
    btn.addEventListener("keydown", (event) => {
      if (event.key === "ArrowRight" || event.key === "ArrowDown") {
        event.preventDefault();
        const next = (index + 1) % buttons.length;
        select(next);
        buttons[next]?.focus();
      } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
        event.preventDefault();
        const prev = (index - 1 + buttons.length) % buttons.length;
        select(prev);
        buttons[prev]?.focus();
      }
    });
  });

  select(0);
}

function bindSchemaPreview(root: HTMLElement): void {
  if (root.dataset.bound === "1") return;
  root.dataset.bound = "1";

  const headInput = root.querySelector<HTMLInputElement>('[data-schema-input="headline"]');
  const badgeInput = root.querySelector<HTMLInputElement>('[data-schema-input="badge"]');
  const btnInput = root.querySelector<HTMLInputElement>('[data-schema-input="button"]');
  const badgeToggle = root.querySelector<HTMLButtonElement>('[data-schema-toggle="badge"]');
  const resetBtn = root.querySelector<HTMLButtonElement>("[data-schema-reset]");
  const countEl = root.querySelector<HTMLElement>("[data-schema-count]");

  const jsonHead = root.querySelector<HTMLElement>('[data-json-val="headline"]');
  const jsonBadge = root.querySelector<HTMLElement>('[data-json-val="badge"]');
  const jsonBtn = root.querySelector<HTMLElement>('[data-json-val="button"]');
  const jsonLines = [...root.querySelectorAll<HTMLElement>("[data-json-line]")];

  const prevHead = root.querySelector<HTMLElement>("[data-schema-preview-headline]");
  const prevBadge = root.querySelector<HTMLElement>("[data-schema-preview-badge]");
  const prevBtn = root.querySelector<HTMLElement>("[data-schema-preview-button]");

  if (!headInput || !badgeInput || !btnInput) return;

  const initial = {
    headline: headInput.value,
    badge: badgeInput.value,
    button: btnInput.value,
  };
  let showBadge = true;

  const highlight = (key: string) => {
    jsonLines.forEach((line) => line.classList.toggle("is-highlighted", line.dataset.jsonLine === key));
  };

  function sync() {
    const h = headInput!.value;
    const b = badgeInput!.value;
    const c = btnInput!.value;
    if (countEl) countEl.textContent = `${h.length}/80`;
    if (jsonHead) jsonHead.textContent = JSON.stringify(h);
    if (jsonBadge) jsonBadge.textContent = JSON.stringify(showBadge ? b : "");
    if (jsonBtn) jsonBtn.textContent = JSON.stringify(c);
    if (prevHead) prevHead.textContent = h || "Untitled headline";
    if (prevBadge) {
      prevBadge.textContent = b;
      prevBadge.hidden = !showBadge || b.trim() === "";
    }
    if (prevBtn) prevBtn.textContent = c || "Action";
  }

  headInput.addEventListener("input", () => { highlight("headline"); sync(); });
  headInput.addEventListener("focus", () => highlight("headline"));
  badgeInput.addEventListener("input", () => { highlight("badge"); sync(); });
  badgeInput.addEventListener("focus", () => highlight("badge"));
  btnInput.addEventListener("input", () => { highlight("button"); sync(); });
  btnInput.addEventListener("focus", () => highlight("button"));

  badgeToggle?.addEventListener("click", () => {
    showBadge = !showBadge;
    badgeToggle.setAttribute("aria-pressed", String(showBadge));
    highlight("badge");
    sync();
  });

  resetBtn?.addEventListener("click", () => {
    headInput.value = initial.headline;
    badgeInput.value = initial.badge;
    btnInput.value = initial.button;
    showBadge = true;
    badgeToggle?.setAttribute("aria-pressed", "true");
    highlight("headline");
    sync();
  });

  highlight("headline");
  sync();
}

export function initSiteInteractions(container: ParentNode = document): void {
  container.querySelectorAll<HTMLElement>("[data-sektor-hero-console]").forEach(bindHeroConsole);
  container.querySelectorAll<HTMLElement>("[data-sektor-rack]").forEach(bindSectorRack);
  container.querySelectorAll<HTMLElement>("[data-sektor-tools-rail]").forEach(bindToolsRail);
  container.querySelectorAll<HTMLElement>("[data-sektor-schema-preview]").forEach(bindSchemaPreview);
}
