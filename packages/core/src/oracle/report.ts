/**
 * Visual Oracle: the in-page probe (shared by `sektor verify` via Playwright and the
 * Browser Rendering adapter via puppeteer), deterministic launch scoring and the
 * <= 150-token report formatter.
 */
import { estimateTokens } from "../context/brief.js";
import { truncate } from "../util/json.js";
import { PASS2_BUDGETS, type ViewportFindings, type VisualOracleReport } from "../pass2/contracts.js";

export const ORACLE_VIEWPORTS = {
	desktop: { width: 1280, height: 800 },
	mobile: { width: 375, height: 812 },
} as const;

export interface ProbeResult {
	viewportWidth: number;
	overflow: number;
	brokenImages: number;
	clipped: number;
	clippedCta: number;
	crowded: number;
	aria: { noMain: number; headingSkips: number; unlabeled: number; missingAlt: number };
}

/**
 * Self-contained expression evaluated inside the page (no closures, no imports).
 * Returns a `ProbeResult`. Inline links inside running text are exempt from target-size
 * checks (WCAG 2.5.8 inline exception); visually hidden (sr-only) controls are skipped.
 */
export const ORACLE_PROBE_SCRIPT = `(() => {
  // Mobile emulation widens the layout viewport to fit overflowing content; the emulated
  // screen width is the device width the user actually sees.
  const vw = Math.min(window.innerWidth, (window.screen && window.screen.width) || window.innerWidth);
  const doc = document.documentElement;
  const overflow = Math.max(0, Math.round(Math.max(doc.scrollWidth, document.body ? document.body.scrollWidth : 0) - vw));
  const imgs = Array.from(document.images);
  const brokenImages = imgs.filter((img) => img.getAttribute('src') && (!img.complete || img.naturalWidth === 0)).length;
  const missingAlt = imgs.filter((img) => !img.hasAttribute('alt')).length;
  const sel = 'a[href],button,input:not([type=hidden]),select,textarea,[role=button],summary';
  const shown = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) !== 0; };
  const controls = Array.from(document.querySelectorAll(sel)).filter(shown);
  let clipped = 0, clippedCta = 0;
  for (const el of controls) {
    const r = el.getBoundingClientRect();
    if (r.right > vw + 1 || r.left < -1) { clipped++; if (el.matches('[data-sektor-cta],a.rounded-full,button')) clippedCta++; }
  }
  const inline = (el) => el.tagName === 'A' && getComputedStyle(el).display === 'inline' && el.parentElement && /^(P|LI|DD|TD|SPAN|SMALL|FIGCAPTION|BLOCKQUOTE)$/.test(el.parentElement.tagName) && (el.parentElement.textContent || '').trim().length > (el.textContent || '').trim().length;
  const targets = controls.filter((el) => !inline(el));
  const rects = targets.map((el) => el.getBoundingClientRect());
  let crowded = 0;
  rects.forEach((r, i) => {
    let small = r.width < 44 || r.height < 44;
    let near = false;
    rects.forEach((o, j) => {
      if (i === j) return;
      const dx = Math.max(0, Math.max(o.left - r.right, r.left - o.right));
      const dy = Math.max(0, Math.max(o.top - r.bottom, r.top - o.bottom));
      const overlap = dx === 0 && dy === 0;
      if (!overlap && Math.max(dx, dy) < 8 && Math.min(dx, dy) === 0) near = true;
    });
    if (small || near) crowded++;
  });
  const name = (el) => ((el.getAttribute('aria-label') || '') + (el.getAttribute('aria-labelledby') ? 'x' : '') + (el.getAttribute('title') || '') + (el.textContent || '').trim() + Array.from(el.querySelectorAll('img[alt]')).map((img) => img.getAttribute('alt')).join('') + (el.tagName === 'INPUT' ? ((el.labels && el.labels.length) || el.getAttribute('placeholder') ? 'x' : '') : '')).trim();
  const unlabeled = controls.filter((el) => (el.tagName === 'A' || el.tagName === 'BUTTON' || el.getAttribute('role') === 'button' || el.tagName === 'INPUT') && name(el).length === 0).length;
  const levels = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6')).map((h) => Number(h.tagName.slice(1)));
  let headingSkips = levels.length > 0 && levels[0] !== 1 ? 1 : 0;
  for (let i = 1; i < levels.length; i++) if (levels[i] - levels[i - 1] > 1) headingSkips++;
  return { viewportWidth: vw, overflow, brokenImages, clipped, clippedCta, crowded, aria: { noMain: document.querySelector('main,[role=main]') ? 0 : 1, headingSkips, unlabeled, missingAlt } };
})()`;

export interface ViewportProbe extends ProbeResult {
	consoleErrors: number;
}

export interface OracleScoreInput {
	route: string;
	desktop: ViewportProbe;
	mobile: ViewportProbe;
	pixelDiffPct?: number | undefined;
	/** Pixel-diff percentage above which a regression is reported. Default 1%. */
	pixelDiffThresholdPct?: number;
}

const capped = (count: number, each: number, cap: number) => Math.min(cap, count * each);

export function ariaIssueCount(probe: ProbeResult): number {
	return probe.aria.noMain + probe.aria.headingSkips + probe.aria.unlabeled + probe.aria.missingAlt;
}

/** Deterministic 0-100 launch score. Critical: overflow, broken images, console errors. */
export function computeLaunchScore(input: OracleScoreInput): number {
	let penalty = 0;
	for (const probe of [input.desktop, input.mobile]) {
		if (probe.overflow > 0) penalty += 20;
		penalty += capped(probe.brokenImages, 10, 30);
		penalty += capped(probe.consoleErrors, 10, 30);
		penalty += capped(probe.clipped, 5, 20);
	}
	penalty += capped(input.mobile.crowded, 1, 10);
	penalty += capped(Math.max(ariaIssueCount(input.desktop), ariaIssueCount(input.mobile)), 3, 15);
	const threshold = input.pixelDiffThresholdPct ?? 1;
	if (input.pixelDiffPct !== undefined && input.pixelDiffPct > threshold) penalty += Math.min(15, Math.ceil(input.pixelDiffPct));
	return Math.max(0, 100 - penalty);
}

export function hasCriticalDefect(report: Pick<VisualOracleReport, "desktop" | "mobile">): boolean {
	return [report.desktop, report.mobile].some((viewport) => viewport.overflow > 0 || viewport.brokenImages > 0 || viewport.consoleErrors > 0);
}

function findings(probe: ViewportProbe, mobile: boolean): ViewportFindings {
	return {
		overflow: probe.overflow,
		brokenImages: probe.brokenImages,
		consoleErrors: probe.consoleErrors,
		clippedInteractive: probe.clipped,
		crowdedTapTargets: mobile ? probe.crowded : 0,
	};
}

/** Compact failure tags, most severe first. */
export function failureTags(input: OracleScoreInput): string[] {
	const tags: string[] = [];
	for (const probe of [input.mobile, input.desktop]) {
		const at = `@${probe.viewportWidth}px`;
		if (probe.overflow > 0) tags.push(`overflow-x:${probe.overflow}px${at}`);
		if (probe.brokenImages > 0) tags.push(`broken-img:${probe.brokenImages}${at}`);
		if (probe.consoleErrors > 0) tags.push(`console-error:${probe.consoleErrors}${at}`);
		if (probe.clippedCta > 0) tags.push(`cta-clipped${at}`);
		else if (probe.clipped > 0) tags.push(`clipped:${probe.clipped}${at}`);
	}
	if (input.mobile.crowded > 0) tags.push(`tap-crowded:${input.mobile.crowded}@${input.mobile.viewportWidth}px`);
	const aria = input.desktop.aria.unlabeled >= input.mobile.aria.unlabeled ? input.desktop.aria : input.mobile.aria;
	if (aria.noMain > 0) tags.push("aria:no-main");
	if (aria.headingSkips > 0) tags.push(`aria:heading-skip:${aria.headingSkips}`);
	if (aria.unlabeled > 0) tags.push(`aria:unlabeled:${aria.unlabeled}`);
	if (aria.missingAlt > 0) tags.push(`aria:img-alt:${aria.missingAlt}`);
	const threshold = input.pixelDiffThresholdPct ?? 1;
	if (input.pixelDiffPct !== undefined && input.pixelDiffPct > threshold) tags.push(`pixel-diff:${input.pixelDiffPct}%`);
	return tags;
}

export function buildOracleReport(input: OracleScoreInput): VisualOracleReport {
	return {
		route: input.route,
		launchScore: computeLaunchScore(input),
		desktop: findings(input.desktop, false),
		mobile: findings(input.mobile, true),
		ariaIssues: Math.max(ariaIssueCount(input.desktop), ariaIssueCount(input.mobile)),
		...(input.pixelDiffPct !== undefined ? { pixelDiffPct: Math.round(input.pixelDiffPct * 100) / 100 } : {}),
		failures: failureTags(input),
	};
}

/** Enforce the <= 150 estimated-token budget by trimming the tail of `failures` and the route. */
export function formatOracleTokenBudget(report: VisualOracleReport): { report: VisualOracleReport; tokens: number; withinBudget: boolean } {
	const tags = report.failures.map((tag) => truncate(tag, 40));
	const out: VisualOracleReport = { ...report, route: truncate(report.route, 80), failures: tags };
	for (let keep = tags.length - 1; keep >= 0 && estimateTokens(out) > PASS2_BUDGETS.visualOracleTokens; keep--) {
		out.failures = [...tags.slice(0, keep), `+${tags.length - keep} more`];
	}
	const tokens = estimateTokens(out);
	return { report: out, tokens, withinBudget: tokens <= PASS2_BUDGETS.visualOracleTokens };
}
