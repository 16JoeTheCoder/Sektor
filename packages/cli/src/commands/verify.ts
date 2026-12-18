/**
 * `sektor verify [--url <http://...>] [--routes /,/pricing] [--baseline <dir>] [--update-baseline] [--threshold <0..100>] [--json]`
 * Playwright Visual Oracle: headless Chromium at desktop (1280x800) and mobile (375x812)
 * per route. Audits horizontal overflow, broken images, uncaught page errors /
 * console.error, clipped/off-screen controls, mobile tap targets (< 44x44 or < 8px apart),
 * ARIA basics, and optional pixel diff against PNG baselines. Each route's report is
 * formatted to <= 150 estimated tokens. Exit 0 = every route scores >= threshold with zero
 * critical defects (overflow / broken images / console errors); 1 otherwise.
 * Without --url, the built site is served on an ephemeral port and always torn down.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import {
	ORACLE_PROBE_SCRIPT,
	ORACLE_VIEWPORTS,
	PASS2_BUDGETS,
	buildOracleReport,
	errorMessage,
	formatOracleTokenBudget,
	hasCriticalDefect,
	type ProbeResult,
	type ViewportProbe,
	type VisualOracleReport,
} from "@sektor/core";
import { chromium, type Browser } from "playwright-core";

import { startPreview, type PreviewServer } from "../lib/preview.js";

export interface VerifyOptions {
	root: string;
	url?: string;
	routes?: string[];
	baseline?: string;
	updateBaseline?: boolean;
	threshold?: number;
}

export interface VerifyReport {
	ok: boolean;
	url: string;
	server: PreviewServer["kind"] | "external";
	threshold: number;
	routes: VisualOracleReport[];
	tokens: number[];
	errors: string[];
}

/** Pixel mismatch (% of pixels whose max channel delta > 16) computed inside Chromium (no image deps). */
const PIXEL_DIFF_SCRIPT = `async ([a, b]) => {
  const load = (src) => new Promise((ok, fail) => { const img = new Image(); img.onload = () => ok(img); img.onerror = fail; img.src = src; });
  const [x, y] = await Promise.all([load(a), load(b)]);
  if (x.width !== y.width || x.height !== y.height) return 100;
  const draw = (img) => { const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0); return g.getImageData(0, 0, img.width, img.height).data; };
  const p = draw(x), q = draw(y);
  let diff = 0;
  for (let i = 0; i < p.length; i += 4) if (Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2])) > 16) diff++;
  return Math.round((diff / (p.length / 4)) * 10000) / 100;
}`;

const WAIT_FOR_IMAGES = `Promise.all(Array.from(document.images).map((img) => img.complete ? null : new Promise((r) => { img.addEventListener('load', r, { once: true }); img.addEventListener('error', r, { once: true }); setTimeout(r, 5000); })))`;

function baselineName(route: string, width: number): string {
	const slug = route === "/" ? "index" : route.replace(/^\/+|\/+$/g, "").replace(/[^a-z0-9-]+/gi, "_");
	return `${slug}@${width}.png`;
}

async function auditViewport(browser: Browser, url: string, viewport: { width: number; height: number }, mobile: boolean, screenshotPath: string | null): Promise<{ probe: ViewportProbe; screenshot: Buffer | null }> {
	const context = await browser.newContext({ viewport, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile, reducedMotion: "reduce" });
	const page = await context.newPage();
	let consoleErrors = 0;
	page.on("console", (message) => {
		if (message.type() === "error") consoleErrors++;
	});
	page.on("pageerror", () => {
		consoleErrors++;
	});
	try {
		await page.goto(url, { waitUntil: "load", timeout: 30_000 });
		await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => undefined);
		await page.evaluate(WAIT_FOR_IMAGES);
		const result = (await page.evaluate(ORACLE_PROBE_SCRIPT)) as ProbeResult;
		const screenshot = screenshotPath !== null ? await page.screenshot({ fullPage: false, animations: "disabled" }) : null;
		return { probe: { ...result, consoleErrors }, screenshot };
	} finally {
		await context.close();
	}
}

async function pixelDiff(browser: Browser, current: Buffer, baseline: Buffer): Promise<number> {
	const page = await browser.newPage();
	try {
		const fn = new Function(`return ${PIXEL_DIFF_SCRIPT}`)() as (args: string[]) => Promise<number>;
		return await page.evaluate(fn, [`data:image/png;base64,${current.toString("base64")}`, `data:image/png;base64,${baseline.toString("base64")}`]);
	} finally {
		await page.close();
	}
}

export async function runVerify(options: VerifyOptions): Promise<VerifyReport> {
	const root = resolve(options.root);
	const threshold = options.threshold ?? 85;
	const routes = options.routes && options.routes.length > 0 ? options.routes : ["/"];
	const report: VerifyReport = { ok: false, url: options.url ?? "", server: options.url ? "external" : "wrangler", threshold, routes: [], tokens: [], errors: [] };
	let server: PreviewServer | undefined;
	let browser: Browser | undefined;
	try {
		if (!options.url) {
			server = await startPreview(root);
			report.url = server.url;
			report.server = server.kind;
		}
		browser = await chromium.launch({ headless: true });
		const baselineDir = options.baseline ? resolve(root, options.baseline) : null;
		if (baselineDir && options.updateBaseline) mkdirSync(baselineDir, { recursive: true });
		for (const route of routes) {
			const target = new URL(route, report.url).toString();
			const views: Record<"desktop" | "mobile", ViewportProbe> = {} as Record<"desktop" | "mobile", ViewportProbe>;
			const diffs: number[] = [];
			for (const [name, viewport] of Object.entries(ORACLE_VIEWPORTS) as Array<["desktop" | "mobile", { width: number; height: number }]>) {
				const file = baselineDir ? join(baselineDir, baselineName(route, viewport.width)) : null;
				const { probe, screenshot } = await auditViewport(browser, target, viewport, name === "mobile", file);
				views[name] = probe;
				if (file && screenshot) {
					if (options.updateBaseline || !existsSync(file)) writeFileSync(file, screenshot);
					else diffs.push(await pixelDiff(browser, screenshot, readFileSync(file)));
				}
			}
			const oracle = buildOracleReport({ route, desktop: views.desktop, mobile: views.mobile, ...(diffs.length > 0 ? { pixelDiffPct: Math.max(...diffs) } : {}) });
			const formatted = formatOracleTokenBudget(oracle);
			report.routes.push(formatted.report);
			report.tokens.push(formatted.tokens);
			if (!formatted.withinBudget) report.errors.push(`${route}: oracle report is ${formatted.tokens} tokens (budget ${PASS2_BUDGETS.visualOracleTokens})`);
			if (hasCriticalDefect(formatted.report)) report.errors.push(`${route}: critical defects ${formatted.report.failures.join(", ")}`);
			if (formatted.report.launchScore < threshold) report.errors.push(`${route}: launchScore ${formatted.report.launchScore} < ${threshold}`);
		}
	} catch (error) {
		report.errors.push(errorMessage(error));
	} finally {
		await browser?.close().catch(() => undefined);
		await server?.stop();
	}
	report.ok = report.errors.length === 0 && report.routes.length === routes.length;
	return report;
}

export function formatVerifyReport(report: VerifyReport): string {
	const lines = [`sektor verify ${report.url} (threshold ${report.threshold})`];
	report.routes.forEach((route, index) => {
		lines.push(`${route.launchScore >= report.threshold && !hasCriticalDefect(route) ? "✓" : "✕"} ${route.route} score ${route.launchScore} · ${report.tokens[index] ?? "?"} tokens${route.failures.length ? ` · ${route.failures.join(", ")}` : ""}`);
	});
	for (const error of report.errors) lines.push(`error: ${error}`);
	lines.push(report.ok ? "sektor verify: PASS" : "sektor verify: FAIL");
	return lines.join("\n");
}
