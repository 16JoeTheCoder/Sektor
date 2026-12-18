/**
 * The Sentinel + bandit beacon is a real, standalone IIFE: assert its gzip budget, then
 * execute it against a minimal fake DOM and check that everything it posts is accepted
 * by the server's TelemetryPayloadSchema (the same schema `/_sektor/telemetry` uses).
 */
import { gzipSync } from "node:zlib";

import { PASS2_BUDGETS } from "@sektor/core";
import { describe, expect, it } from "vitest";

import { SEKTOR_BEACON_SOURCE } from "../src/sentinel/beacon.js";
import { TelemetryPayloadSchema } from "../src/sentinel/ingest.js";

type Listener = (event: Record<string, unknown>) => void;

function fakeDom() {
	const listeners = new Map<string, Listener[]>();
	const on = (key: string) => (type: string, listener: Listener) => listeners.set(`${key}:${type}`, [...(listeners.get(`${key}:${type}`) ?? []), listener]);
	const fire = (key: string, type: string, event: Record<string, unknown>) => (listeners.get(`${key}:${type}`) ?? []).forEach((listener) => listener(event));
	const section = { id: "calc_home03", dataset: { section: "interactive-calculator" }, closest: () => section };
	const experiment = { dataset: { sektorExp: "exp_1", sektorVariant: "b" }, closest: () => null };
	const cta = { closest: (selector: string) => (selector === "[data-sektor-cta]" ? cta : section) };
	const observers: Array<{ type: string; callback: (list: { getEntries(): unknown[] }) => void }> = [];
	const sent: string[] = [];
	const document = {
		visibilityState: "visible",
		documentElement: { scrollHeight: 1000 },
		querySelectorAll: () => [experiment],
		addEventListener: on("document"),
	};
	const window = { addEventListener: on("window"), scrollY: 0, innerHeight: 400, requestIdleCallback: (fn: () => void) => fn() };
	const navigator = { sendBeacon: (url: string, body: string) => (sent.push(`${url} ${body}`), true) };
	class PerformanceObserver {
		constructor(private readonly callback: (list: { getEntries(): unknown[] }) => void) {}
		observe(options: { type: string }) {
			observers.push({ type: options.type, callback: this.callback });
		}
	}
	const timers: Array<() => void> = [];
	const setTimeout = (fn: () => void) => (timers.push(fn), timers.length);
	const flushTimers = () => {
		while (timers.length > 0) timers.shift()?.();
	};
	const emit = (type: string, entries: unknown[]) => observers.filter((observer) => observer.type === type).forEach((observer) => observer.callback({ getEntries: () => entries }));
	return { document, window, navigator, PerformanceObserver, setTimeout, flushTimers, fire, emit, sent, section, cta };
}

describe("Sentinel beacon", () => {
	it(`is <= ${PASS2_BUDGETS.beaconGzipBytes} bytes gzipped`, () => {
		const bytes = gzipSync(SEKTOR_BEACON_SOURCE).byteLength;
		console.info(`[gate] beacon gzip bytes: ${bytes}`);
		expect(bytes).toBeLessThanOrEqual(PASS2_BUDGETS.beaconGzipBytes);
	});

	it("reports errors, poor vitals and bandit events in server-valid payloads", () => {
		const dom = fakeDom();
		const run = new Function("document", "window", "navigator", "location", "PerformanceObserver", "setTimeout", SEKTOR_BEACON_SOURCE);
		run(dom.document, dom.window, dom.navigator, { pathname: "/pricing" }, dom.PerformanceObserver, dom.setTimeout);
		dom.fire("window", "error", { message: "Hydration failed because the server HTML differed", target: dom.section, error: { stack: "Error\n at hydrate (x.js:1:2)" } });
		dom.fire("document", "click", { target: dom.cta });
		dom.window.scrollY = 400;
		dom.fire("window", "scroll", {});
		dom.flushTimers();
		dom.emit("largest-contentful-paint", [{ startTime: 5200 }]);
		dom.emit("layout-shift", [{ value: 0.02, hadRecentInput: false }]);
		dom.document.visibilityState = "hidden";
		dom.fire("document", "visibilitychange", {});
		expect(dom.sent.length).toBeGreaterThanOrEqual(1);
		const payloads = dom.sent.map((line) => {
			expect(line.startsWith("/_sektor/telemetry ")).toBe(true);
			const parsed = TelemetryPayloadSchema.safeParse(JSON.parse(line.slice("/_sektor/telemetry ".length)));
			expect(parsed.success).toBe(true);
			return parsed.success ? parsed.data : null;
		});
		const events = payloads.flatMap((payload) => payload?.s ?? []);
		const bandit = payloads.flatMap((payload) => payload?.b ?? []);
		expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ k: "hydration_error", i: "calc_home03", y: "interactive-calculator" }), expect.objectContaining({ k: "lcp", v: 5200 })]));
		expect(events.some((event) => event.k === "cls")).toBe(false);
		expect(bandit).toEqual(expect.arrayContaining([{ x: "exp_1", a: "b", e: "i" }, { x: "exp_1", a: "b", e: "c" }, { x: "exp_1", a: "b", e: "s" }]));
		expect(payloads.every((payload) => payload?.r === "/pricing")).toBe(true);
	});
});
