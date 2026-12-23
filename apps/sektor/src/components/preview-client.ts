import { PREVIEW_PARAM, resolveSections, type FactValue, type InspectResultMessage, type PreviewMessage, type PreviewReadyMessage, type PreviewUpdateMessage, type SectionInstance, type SectionSelectMessage, type TargetPickedMessage } from "@sektor/core";
import { renderMarkdown } from "./markdown";
import { isRecord } from "./props";
import { initSiteInteractions } from "./site-interactions";
import { themeVars } from "./theme-vars";

/** Changed leaves between two resolved values, or null when the shape itself changed. */
function changedLeaves(before: unknown, after: unknown, path = ""): { path: string; before: unknown; after: unknown }[] | null {
  if (Object.is(before, after)) return [];
  if (Array.isArray(before) && Array.isArray(after)) {
    if (before.length !== after.length) return null;
    return merge(before.map((value, i) => changedLeaves(value, after[i], `${path}/${i}`)));
  }
  if (isRecord(before) && isRecord(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    return merge([...keys].map((key) => changedLeaves(before[key], after[key], `${path}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`)));
  }
  if (typeof before === "object" && before !== null) return null;
  if (typeof after === "object" && after !== null) return null;
  return [{ path, before, after }];
}
function merge<T>(parts: (T[] | null)[]): T[] | null {
  const out: T[] = [];
  for (const part of parts) {
    if (!part) return null;
    out.push(...part);
  }
  return out;
}

const isUpdate = (data: unknown): data is PreviewUpdateMessage =>
  isRecord(data) && data.type === "SEKTOR_PREVIEW_UPDATE" && typeof data.slug === "string" && Array.isArray(data.sections) && isRecord(data.facts);

const scalar = (value: unknown): string | null => (typeof value === "string" || typeof value === "number" ? String(value) : null);

export function startPreview(): void {
  const host = document.querySelector<HTMLElement>("sektor-preview");
  const main = document.querySelector<HTMLElement>("main[data-sections]");
  const slug = host?.dataset.slug;
  if (!host || !main || !slug || window.parent === window) return;

  let shown: SectionInstance[] | null = null;
  let latest: PreviewUpdateMessage | null = null;
  let selected: string | null = null;
  let timer = 0;
  let request: AbortController | null = null;

  const section = (id: string) => main.querySelector<HTMLElement>(`:scope > [data-section-id="${CSS.escape(id)}"]`);
  const post = (message: SectionSelectMessage | PreviewReadyMessage | TargetPickedMessage | InspectResultMessage) => window.parent.postMessage(message, location.origin);
  let targeting = false;
  let hovered: HTMLElement | null = null;
  let consoleErrors = 0;
  window.addEventListener("error", () => { consoleErrors += 1; });
  const smooth = (): ScrollBehavior => (matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");

  /** Click-to-target: outline what is under the pointer, report the nearest field or section on click. */
  function setTargeting(on: boolean): void {
    targeting = on;
    document.documentElement.toggleAttribute("data-targeting", on);
    hovered?.removeAttribute("data-target-hover");
    hovered = null;
  }
  const pickable = (element: Element | null) => element?.closest<HTMLElement>("[data-f], [data-md], [data-section-id]") ?? null;
  document.addEventListener("pointerover", (event) => {
    if (!targeting) return;
    const next = pickable(event.target instanceof Element ? event.target : null);
    if (next === hovered) return;
    hovered?.removeAttribute("data-target-hover");
    hovered = next;
    hovered?.setAttribute("data-target-hover", "");
  });

  function inspect(requestId: string): void {
    const view = { width: innerWidth, height: innerHeight, scrollY: Math.round(scrollY), scrollHeight: document.documentElement.scrollHeight };
    const visibleSections = [...main!.querySelectorAll<HTMLElement>(":scope > [data-section-id]")].filter((node) => {
      const box = node.getBoundingClientRect();
      return box.bottom > 0 && box.top < innerHeight;
    }).map((node) => node.dataset.sectionId ?? "");
    const brokenImages = [...document.images].filter((img) => img.complete && img.naturalWidth === 0).length;
    post({ type: "SEKTOR_INSPECT_RESULT", requestId, slug: slug!, viewport: view, visibleSections, overflowX: Math.max(0, document.documentElement.scrollWidth - innerWidth), brokenImages, consoleErrors });
  }

  function scrollToSection(id: string, highlight: boolean): void {
    const target = section(id);
    if (!target) return;
    target.scrollIntoView({ block: "start", behavior: smooth() });
    if (!highlight) return;
    target.removeAttribute("data-agent-focus");
    void target.offsetWidth;
    target.setAttribute("data-agent-focus", "");
    window.setTimeout(() => target.removeAttribute("data-agent-focus"), 2400);
  }

  function select(id: string | null, scroll: boolean): void {
    selected = id;
    for (const element of main!.querySelectorAll("[data-selected]")) element.removeAttribute("data-selected");
    const target = id ? section(id) : null;
    if (!target) return;
    target.setAttribute("data-selected", "");
    if (scroll) target.scrollIntoView({ block: "start", behavior: smooth() });
  }

  /** Applies text-only edits directly. Returns false when the markup itself has to change. */
  function patchText(next: SectionInstance[], previous: SectionInstance[]): boolean {
    if (next.length !== previous.length) return false;
    const edits: (() => void)[] = [];
    for (const [i, after] of next.entries()) {
      const before = previous[i];
      if (!before || before.id !== after.id || before.type !== after.type) return false;
      const leaves = changedLeaves(before.props, after.props);
      if (!leaves) return false;
      if (leaves.length === 0) continue;
      const root = section(after.id);
      if (!root) return false;
      for (const leaf of leaves) {
        const from = scalar(leaf.before);
        const to = scalar(leaf.after);
        if (from === null || to === null || from === "" || to === "") return false;
        const pointer = CSS.escape(leaf.path);
        const prose = root.querySelector<HTMLElement>(`[data-md="${pointer}"]`);
        if (prose) {
          edits.push(() => { prose.innerHTML = renderMarkdown(to, Number(prose.dataset.mdLevel) || 2); });
          continue;
        }
        const targets = root.querySelectorAll<HTMLElement>(`[data-f="${pointer}"]`);
        if (targets.length === 0) return false;
        edits.push(() => {
          for (const target of targets) {
            if (target instanceof HTMLInputElement) {
              target.value = to;
              target.dispatchEvent(new Event("input", { bubbles: true }));
            } else {
              target.textContent = to;
            }
          }
        });
      }
    }
    for (const edit of edits) edit();
    return true;
  }

  /** Swaps in server-rendered sections, reusing every node whose markup did not change. */
  function applyMarkup(html: string): void {
    const incoming = new DOMParser().parseFromString(html, "text/html");
    const nodes = [...incoming.querySelectorAll<HTMLElement>("[data-section-id]")];
    const current = new Map([...main!.querySelectorAll<HTMLElement>(":scope > [data-section-id]")].map((node) => [node.dataset.sectionId ?? "", node]));
    const next = nodes.map((node) => {
      const existing = current.get(node.dataset.sectionId ?? "");
      if (!existing) return document.adoptNode(node);
      const wasSelected = existing.hasAttribute("data-selected");
      existing.removeAttribute("data-selected");
      const same = existing.isEqualNode(node);
      if (wasSelected) existing.setAttribute("data-selected", "");
      return same ? existing : document.adoptNode(node);
    });
    for (const [i, node] of next.entries()) {
      const at = main!.children[i];
      if (at === node) continue;
      const stale = at instanceof HTMLElement && !next.includes(at) ? at : null;
      if (stale) stale.replaceWith(node);
      else main!.insertBefore(node, at ?? null);
    }
    while (main!.children.length > next.length) main!.lastElementChild?.remove();
    initSiteInteractions(main!);
    select(selected, false);
  }

  async function renderRemote(): Promise<void> {
    const message = latest;
    if (!message) return;
    request?.abort();
    const controller = new AbortController();
    request = controller;
    try {
      const response = await fetch(`/preview/${encodeURIComponent(slug!)}`, {
        method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sections: message.sections, facts: message.facts }),
      });
      if (!response.ok) return;
      const html = await response.text();
      if (controller.signal.aborted) return;
      applyMarkup(html);
      shown = resolveSections(message.sections, message.facts);
      if (latest && latest !== message) update(latest, false);
    } catch {
      // Aborted or offline. The next update retries.
    }
  }

  function update(message: PreviewUpdateMessage, allowScroll: boolean): void {
    latest = message;
    if (message.theme) for (const [name, value] of Object.entries(themeVars(message.theme))) document.documentElement.style.setProperty(name, value);
    const resolved = resolveSections(message.sections, message.facts as Record<string, FactValue>);
    if (shown && patchText(resolved, shown)) shown = resolved;
    else {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void renderRemote(), shown ? 90 : 0);
    }
    if (message.selectedId !== undefined && message.selectedId !== selected) select(message.selectedId, allowScroll);
  }

  window.addEventListener("message", (event: MessageEvent<unknown>) => {
    if (event.origin !== location.origin || event.source !== window.parent) return;
    if (isUpdate(event.data)) { if (event.data.slug === slug) update(event.data, latest !== null); return; }
    const data = event.data as PreviewMessage;
    if (!isRecord(data)) return;
    if (data.type === "SEKTOR_TARGET_MODE") setTargeting(data.on === true);
    else if (data.type === "SEKTOR_INSPECT_REQUEST" && typeof data.requestId === "string") inspect(data.requestId);
    else if (data.type === "SEKTOR_SCROLL_TO_SECTION" && typeof data.sectionId === "string") scrollToSection(data.sectionId, data.highlight !== false);
  });

  document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest("a, button, summary")) event.preventDefault();
    const id = target.closest<HTMLElement>("[data-section-id]")?.dataset.sectionId;
    if (targeting) {
      event.preventDefault();
      event.stopPropagation();
      const picked = pickable(target);
      const field = picked?.dataset.f ?? picked?.dataset.md ?? null;
      const tag = picked ? picked.tagName.toLowerCase() : target.tagName.toLowerCase();
      post({ type: "SEKTOR_TARGET_PICKED", slug, sectionId: id ?? null, fieldPath: field, selector: id ? `[data-section-id="${id}"]${field ? ` [data-f="${field}"]` : ""}` : tag, text: (picked?.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 160) });
      setTargeting(false);
      return;
    }
    if (!id) return;
    select(id, false);
    post({ type: "SEKTOR_SECTION_SELECT", slug, sectionId: id });
  }, true);

  document.documentElement.dataset.preview = PREVIEW_PARAM;
  post({ type: "SEKTOR_PREVIEW_READY", slug });
}
