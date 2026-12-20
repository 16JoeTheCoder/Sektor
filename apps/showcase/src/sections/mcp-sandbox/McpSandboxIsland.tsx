/**
 * Interactive 5-Tool MCP Flight Simulator (`apps/showcase`).
 * Hydrates step token accounting directly from `apps/benchmark/results/latest.json`
 * (zero hardcoded numbers) and dynamically loads `./sandbox-engine` (`@sektor/core`).
 */
import type { Section } from "@sektor/core";
import { AnimatePresence, domAnimation, LazyMotion, m } from "motion/react";
import { useEffect, useState } from "react";

import type { BenchmarkLatest } from "../../lib/benchmark-data";
import type { DemoHeroProps, MemoryMode, PatchMode, StepEvaluation } from "./sandbox-engine";

export interface McpSandboxIslandProps {
	benchmark: BenchmarkLatest;
	l0CapsuleTokens: number;
}

const INITIAL_SECTIONS: Section[] = [
	{
		id: "hero_sim01",
		type: "demo-hero",
		version: 1,
		props: {
			headline: "Ship autonomous CMS edits with mathematical guardrails.",
			subheadline: "Every mutation validates Zod schemas, APCA contrast, and optimistic concurrency before publish.",
			ctaLabel: "Read Benchmarks",
			ctaHref: "/benchmarks",
			priceNote: "Core engine: $0/mo on Workers Free",
		},
		dataBindings: { "/priceNote": "facts.free_tier_price" },
		meta: { source: "human", updatedAt: "2026-12-18T00:00:00.000Z" },
	},
];

const STEP_META = [
	{ id: 0, tool: "sektor__site_brief", label: "01 Brief" },
	{ id: 1, tool: "sektor__cms_read", label: "02 Read" },
	{ id: 2, tool: "sektor__cms_patch", label: "03 Patch" },
	{ id: 3, tool: "sektor__cms_verify", label: "04 Verify" },
	{ id: 4, tool: "sektor__cms_memory", label: "05 Memory" },
] as const;

type EngineModule = typeof import("./sandbox-engine");

export default function McpSandboxIsland({ benchmark, l0CapsuleTokens }: McpSandboxIslandProps) {
	const [engine, setEngine] = useState<EngineModule | null>(null);
	const [engineError, setEngineError] = useState<string | null>(null);
	const [step, setStep] = useState(0);
	const [hasInteracted, setHasInteracted] = useState(false);
	const [patchMode, setPatchMode] = useState<PatchMode>("valid");
	const [memoryMode, setMemoryMode] = useState<MemoryMode>("fact_cascade");
	const [sections, setSections] = useState<Section[]>(INITIAL_SECTIONS);
	const [liveRev, setLiveRev] = useState("ent_sim01@4");
	const [factPrice, setFactPrice] = useState("$0/mo");
	const [shadowBanner, setShadowBanner] = useState<string | null>(null);

	const briefResponseTokens = benchmark.steps[0]?.sektor.calls[0]?.responseTokens ?? 427;

	useEffect(() => {
		let cancelled = false;
		import("./sandbox-engine")
			.then((mod) => {
				if (!cancelled) {
					setEngine(mod);
					setEngineError(null);
				}
			})
			.catch((err: unknown) => {
				if (!cancelled) {
					setEngineError(err instanceof Error ? err.message : "Failed to load @sektor/core sandbox engine.");
				}
			});
		return () => {
			cancelled = true;
		};
	}, []);

	const initialEval: StepEvaluation = {
		status: "OK · 200",
		statusTone: "ok",
		request: { tool: "sektor__site_brief", arguments: { forceRefresh: false } },
		response: {
			ok: true,
			l0CapsuleTokens,
			l0CapsuleBudget: "<= 420 tokens",
			mcpEnvelopeTokensO200k: briefResponseTokens,
			routes: ["/", "/dashboard", "/about", "/benchmarks", "/docs"],
			catalog: ["showcase-hero@v2", "benchmark-proof@v1", "mcp-sandbox@v1", "architecture-lanes@v1"],
			facts: { sektor_version: "0.4.0", free_tier_price: factPrice, core_mcp_tools: 5 },
			alerts: [],
		},
		humanDiff: [],
	};

	const enginePendingForStep = step > 0 && !engine;

	const runStep: StepEvaluation = engine
		? engine.evaluateSandboxStep({
				step,
				patchMode,
				memoryMode,
				sections,
				initialSections: INITIAL_SECTIONS,
				liveRev,
				factPrice,
				l0CapsuleTokens,
				briefTokens: briefResponseTokens,
			})
		: initialEval;

	// Hydrate exact cumulative tokens directly from apps/benchmark/results/latest.json
	const measuredSteps = benchmark.steps.slice(0, step + 1);
	const cumulativeSektor = measuredSteps.reduce((sum, s) => sum + s.sektor.inputTokens + s.sektor.outputTokens, 0);
	const cumulativeCrud = measuredSteps.reduce((sum, s) => sum + s.baseline.inputTokens + s.baseline.outputTokens, 0);
	const savedPct = cumulativeCrud > 0 ? Math.round(((cumulativeCrud - cumulativeSektor) / cumulativeCrud) * 1000) / 10 : 0;

	const applyLiveMutation = async () => {
		setHasInteracted(true);
		const mod = engine ?? (await import("./sandbox-engine"));
		if (!engine) setEngine(mod);
		if (step === 2 && patchMode === "valid") {
			const next = mod.applyDemoPatch(sections, [
				{ op: "replace", path: "/0/props/headline", value: "Ship verified agent edits in minimal tokens — zero brand drift." },
			]);
			setSections(next);
			setLiveRev("ent_sim01@5");
			setShadowBanner("Applied valid RFC 6902 delta → _rev advanced to ent_sim01@5.");
		} else if (step === 2 && patchMode === "dry_run") {
			setShadowBanner("Shadow dry-run executed cleanly — 0 bytes written to live D1 state.");
		} else if (step === 4 && memoryMode === "fact_cascade") {
			setFactPrice("$0/mo Forever (Workers Free)");
			setSections((prev) =>
				mod.applyDemoPatch(prev, [
					{ op: "replace", path: "/0/props/priceNote", value: "Core engine: $0/mo Forever (Workers Free)" },
				]),
			);
			setShadowBanner("Fact cascade updated `facts.free_tier_price` across bound sections.");
		} else if (step === 4 && memoryMode === "rollback") {
			setSections(INITIAL_SECTIONS);
			setLiveRev("ent_sim01@4");
			setFactPrice("$0/mo");
			setShadowBanner("Causal flight_rollback restored initial live baseline state.");
		}
	};

	const heroProps = sections[0]!.props as DemoHeroProps;

	return (
		<LazyMotion features={domAnimation}>
			<div className="space-y-6">
				<div className="draft-frame flex min-w-0 flex-col justify-between gap-3 p-4 lg:flex-row lg:items-center">
					<div className="flex flex-wrap gap-2.5" role="tablist" aria-label="5-Tool MCP workflow steps">
						{STEP_META.map((item) => (
							<button
								key={item.id}
								type="button"
								role="tab"
								aria-selected={step === item.id}
								onClick={() => {
									setHasInteracted(true);
									setStep(item.id);
									setShadowBanner(null);
								}}
								className={`relative inline-flex min-h-11 items-center whitespace-nowrap rounded-xs border px-3 font-mono text-xs font-semibold transition-colors ${
									step === item.id
										? "border-accent bg-accent text-accent-fg"
										: "border-border bg-bg text-fg hover:border-fg"
								}`}
							>
								{item.label}
							</button>
						))}
					</div>

					<div className="flex flex-wrap items-center gap-3 border-t border-border pt-3 font-mono text-xs lg:border-t-0 lg:pt-0">
						<span className="whitespace-nowrap text-[11px] text-muted">
							STEP 1–{step + 1} SESSION (o200k_base):
						</span>
						<span className="whitespace-nowrap">
							<span className="text-muted">SEKTOR: </span>
							<strong className="tabular-nums text-accent">{cumulativeSektor.toLocaleString()} tok</strong>
						</span>
						<span className="whitespace-nowrap">
							<span className="text-muted">CRUD: </span>
							<span className="tabular-nums text-muted line-through">{cumulativeCrud.toLocaleString()} tok</span>
						</span>
						<span className="whitespace-nowrap rounded-xs border border-[#BFDBFE] bg-[#EFF6FF] px-2 py-0.5 font-bold tabular-nums text-accent">
							−{savedPct}%
						</span>
					</div>
				</div>

				{step === 2 ? (
					<div className="draft-frame flex min-w-0 flex-wrap items-center justify-between gap-3 p-4">
						<div className="flex flex-wrap items-center gap-2.5" role="group" aria-label="Patch guard modes">
							{(
								[
									["valid", "Valid Delta Patch"],
									["dry_run", "Shadow Dry-Run"],
									["stale_rev", "Inject Stale _rev (CONFLICT)"],
									["low_contrast", "Inject Low-Contrast (APCA Lc)"],
								] as const
							).map(([mode, label]) => (
								<button
									key={mode}
									type="button"
									aria-pressed={patchMode === mode}
									onClick={() => {
										setHasInteracted(true);
										setPatchMode(mode);
									}}
									className={`inline-flex min-h-11 items-center rounded-xs border px-3 font-mono text-xs font-semibold transition-colors ${
										patchMode === mode
											? "border-accent bg-[#EFF6FF] text-accent"
											: "border-border bg-surface text-fg hover:border-fg"
									}`}
								>
									{label}
								</button>
							))}
						</div>
						{(patchMode === "valid" || patchMode === "dry_run") ? (
							<button type="button" onClick={() => void applyLiveMutation()} className="draft-btn-primary font-mono text-xs">
								{patchMode === "valid" ? "Apply Patch to Preview →" : "Run Shadow Dry-Run"}
							</button>
						) : null}
					</div>
				) : null}

				{step === 4 ? (
					<div className="draft-frame flex min-w-0 flex-wrap items-center justify-between gap-3 p-4">
						<div className="flex flex-wrap gap-2.5" role="group" aria-label="Memory actions">
							<button
								type="button"
								aria-pressed={memoryMode === "fact_cascade"}
								onClick={() => {
									setHasInteracted(true);
									setMemoryMode("fact_cascade");
								}}
								className={`inline-flex min-h-11 items-center rounded-xs border px-3 font-mono text-xs font-semibold ${
									memoryMode === "fact_cascade" ? "border-accent bg-[#EFF6FF] text-accent" : "border-border bg-surface text-fg"
								}`}
							>
								update_fact Cascade
							</button>
							<button
								type="button"
								aria-pressed={memoryMode === "rollback"}
								onClick={() => {
									setHasInteracted(true);
									setMemoryMode("rollback");
								}}
								className={`inline-flex min-h-11 items-center rounded-xs border px-3 font-mono text-xs font-semibold ${
									memoryMode === "rollback" ? "border-accent bg-[#EFF6FF] text-accent" : "border-border bg-surface text-fg"
								}`}
							>
								Causal flight_rollback
							</button>
						</div>
						<button type="button" onClick={() => void applyLiveMutation()} className="draft-btn-primary font-mono text-xs">
							{memoryMode === "fact_cascade" ? "Execute Fact Cascade →" : "Restore Live Baseline ↺"}
						</button>
					</div>
				) : null}

				<div className="grid gap-6 lg:grid-cols-12">
					<div className="draft-frame min-w-0 p-5 lg:col-span-7">
						<div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
							<code className="font-mono text-xs font-bold text-fg">{STEP_META[step]!.tool}</code>
							<span
								className={`rounded-xs border px-2 py-0.5 font-mono text-[11px] font-semibold ${
									runStep.statusTone === "ok"
										? "border-[#7DD3FC] bg-[#F0F9FF] text-telemetry"
										: "border-[#0B1220] bg-[#F1F5F9] text-fg"
								}`}
							>
								{runStep.status}
							</span>
						</div>

						<AnimatePresence mode="wait" initial={false}>
							<m.div
								key={`${step}-${patchMode}-${memoryMode}-${enginePendingForStep ? "pending" : "ready"}`}
								initial={hasInteracted ? { opacity: 0, y: 6 } : false}
								animate={{ opacity: 1, y: 0 }}
								exit={{ opacity: 0, y: -4 }}
								transition={{ duration: 0.16 }}
								className="mt-4 space-y-3"
							>
								{enginePendingForStep ? (
									<div
										role="status"
										className="rounded-xs border border-[#24324D] bg-[#0B1220] p-4 font-mono text-xs text-[#E2E8F0]"
									>
										{engineError ? (
											<p>Unable to initialize @sektor/core sandbox engine: {engineError}</p>
										) : (
											<p>Initializing @sektor/core policy &amp; APCA engine for {STEP_META[step]!.tool}…</p>
										)}
									</div>
								) : (
									<>
										<div>
											<p className="font-mono text-[11px] font-semibold text-muted">JSON-RPC REQUEST FRAME</p>
											<pre className="mt-1.5 max-h-44 overflow-auto rounded-xs border border-[#24324D] bg-[#0B1220] p-3.5 font-mono text-[11px] leading-relaxed text-[#E2E8F0]">
												{JSON.stringify(runStep.request, null, 2)}
											</pre>
										</div>
										<div>
											<p className="font-mono text-[11px] font-semibold text-muted">LIVE @SEKTOR/CORE RESPONSE</p>
											<pre className="mt-1.5 max-h-56 overflow-auto rounded-xs border border-[#24324D] bg-[#0B1220] p-3.5 font-mono text-[11px] leading-relaxed text-[#F8FAFC]">
												{JSON.stringify(runStep.response, null, 2)}
											</pre>
										</div>
									</>
								)}
							</m.div>
						</AnimatePresence>
					</div>

					<div className="draft-frame flex min-w-0 flex-col justify-between p-5 lg:col-span-5">
						<div>
							<div className="flex items-center justify-between border-b border-border pb-3 font-mono text-[11px]">
								<span className="text-muted">LIVE MINI PAGE PREVIEW</span>
								<span className="text-accent">_rev: {liveRev}</span>
							</div>

							{shadowBanner ? (
								<p role="status" className="mt-3 rounded-xs border border-[#BFDBFE] bg-[#EFF6FF] px-3 py-2 font-mono text-[11px] text-accent">
									{shadowBanner}
								</p>
							) : null}

							<div
								className="mt-4 rounded-xs border border-border p-5 transition-colors"
								style={{
									background: step === 2 && patchMode === "low_contrast" ? "#F8FAFC" : "#FFFFFF",
									color: step === 2 && patchMode === "low_contrast" ? "#CBD5E1" : "#0B1220",
								}}
							>
								<span className="font-mono text-[10px] uppercase tracking-wider text-accent">
									SECTION // DEMO-HERO #hero_sim01
								</span>
								<h3 className="mt-2 font-display text-xl font-bold leading-snug tracking-tight">
									{heroProps.headline}
								</h3>
								<p className="mt-2 text-sm leading-relaxed" style={{ color: step === 2 && patchMode === "low_contrast" ? "#CBD5E1" : "#475569" }}>
									{heroProps.subheadline}
								</p>
								<div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
									<span className="rounded-xs bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg">
										{heroProps.ctaLabel}
									</span>
									<span className="font-mono text-[11px] text-telemetry">{heroProps.priceNote}</span>
								</div>
							</div>
						</div>

						{runStep.humanDiff.length > 0 ? (
							<div className="mt-4 border-t border-border pt-3">
								<p className="font-mono text-[11px] text-muted">FORMAT_HUMAN_DIFF() OUTPUT</p>
								<ul className="mt-1.5 space-y-1 font-mono text-xs text-fg">
									{runStep.humanDiff.map((card) => (
										<li key={`${card.sectionId}-${card.kind}`} className="rounded-xs border border-border bg-bg px-2.5 py-1.5">
											<strong className="text-accent">[{card.kind.toUpperCase()}]</strong> {card.label}
										</li>
									))}
								</ul>
							</div>
						) : null}
					</div>
				</div>
			</div>
		</LazyMotion>
	);
}
