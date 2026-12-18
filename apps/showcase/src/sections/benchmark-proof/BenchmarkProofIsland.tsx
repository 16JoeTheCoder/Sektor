/**
 * Interactive o200k_base benchmark inspector + Live Agency Token & Cost Projection Slider.
 * Scoped `motion/react` via `LazyMotion` + `domAnimation` to stay well under 45 KB gzipped.
 */
import { domAnimation, LazyMotion, m } from "motion/react";
import { useState } from "react";

import type { BenchmarkLatest } from "../../lib/benchmark-data";

export interface BenchmarkProofIslandProps {
	data: BenchmarkLatest;
}

export default function BenchmarkProofIsland({ data }: BenchmarkProofIslandProps) {
	const [activeStep, setActiveStep] = useState(0);
	const [sessionsPerMonth, setSessionsPerMonth] = useState(250);
	const [pricePerMillion, setPricePerMillion] = useState(3.0);

	const step = data.steps[activeStep] ?? data.steps[0]!;
	const tokensSavedPerSession = data.baseline.totalSessionTokens - data.sektor.totalSessionTokens;
	const monthlyTokensSaved = tokensSavedPerSession * sessionsPerMonth;
	const monthlyUsdSaved = (monthlyTokensSaved / 1_000_000) * pricePerMillion;
	const annualUsdSaved = monthlyUsdSaved * 12;

	const comparisons = [
		{
			label: "tools/list schema per turn",
			baseline: data.toolSchemaTokensPerTurn.baseline,
			sektor: data.toolSchemaTokensPerTurn.sektor,
			unit: "tok",
		},
		{
			label: "Cold-start orient + first edit",
			baseline: data.baseline.coldStartInputTokens,
			sektor: data.sektor.coldStartInputTokens,
			unit: "tok",
		},
		{
			label: "Full 5-step session total",
			baseline: data.baseline.totalSessionTokens,
			sektor: data.sektor.totalSessionTokens,
			unit: "tok",
		},
		{
			label: "Total MCP round trips",
			baseline: data.baseline.totalRoundTrips,
			sektor: data.sektor.totalRoundTrips,
			unit: "trips",
		},
	];

	return (
		<LazyMotion features={domAnimation}>
			<div className="grid gap-6 lg:grid-cols-12">
				{/* Left: Architectural comparison bars */}
				<div className="draft-frame min-w-0 p-5 sm:p-6 lg:col-span-7">
					<div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-4">
						<div>
							<p className="font-mono text-xs text-muted">TOKENIZER // {data.tokenizer.toUpperCase()}</p>
							<h3 className="mt-1 font-display text-lg font-bold text-fg">
								26-Tool Naive CRUD vs. Sektor 5-Tool Gateway
							</h3>
						</div>
						<span className="rounded-xs border border-[#BFDBFE] bg-[#EFF6FF] px-2.5 py-1 font-mono text-xs font-semibold text-accent">
							−{data.totalSessionReductionPct}% SESSION TOKENS
						</span>
					</div>

					<div className="mt-5 space-y-5">
						{comparisons.map((row) => {
							const ratio = Math.max(8, Math.round((row.sektor / row.baseline) * 100));
							const deltaPct = Math.round(((row.baseline - row.sektor) / row.baseline) * 1000) / 10;
							return (
								<div key={row.label} className="space-y-1.5">
									<div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
										<span className="font-medium text-fg">{row.label}</span>
										<span className="font-mono text-xs tabular-nums text-muted">
											<span className="line-through">{row.baseline.toLocaleString()}</span>{" "}
											<strong className="text-accent">{row.sektor.toLocaleString()} {row.unit}</strong>{" "}
											<span className="text-telemetry">(−{deltaPct}%)</span>
										</span>
									</div>
									<div className="space-y-1">
										<div className="h-2 w-full overflow-hidden rounded-xs bg-[#E2E8F0]">
											<div className="h-full w-full bg-[#94A3B8]" />
										</div>
										<div className="h-2.5 w-full overflow-hidden rounded-xs bg-[#EFF6FF]">
											<m.div
												className="h-full bg-accent"
												initial={{ width: `${ratio}%` }}
												whileInView={{ width: `${ratio}%` }}
												viewport={{ once: true }}
												transition={{ duration: 0.45, ease: "easeOut" }}
											/>
										</div>
									</div>
								</div>
							);
						})}
					</div>

					<div className="mt-6 grid grid-cols-2 gap-3 border-t border-border pt-4 font-mono text-xs">
						<div className="rounded-xs border border-border bg-bg p-3">
							<span className="text-muted">PRE-PUBLISH DEFECTS CAUGHT</span>
							<p className="mt-1 text-base font-bold tabular-nums text-accent">
								{data.sektor.defectsCaughtBeforePublish}/2{" "}
								<span className="text-xs font-normal text-muted">vs. {data.baseline.defectsCaughtBeforePublish}/2 CRUD</span>
							</p>
						</div>
						<div className="rounded-xs border border-border bg-bg p-3">
							<span className="text-muted">INJECTED DEFECTS SHIPPED</span>
							<p className="mt-1 text-base font-bold tabular-nums text-fg">
								{data.sektor.injectedDefectsShipped}/2{" "}
								<span className="text-xs font-normal text-muted">vs. {data.baseline.injectedDefectsShipped}/2 CRUD</span>
							</p>
						</div>
					</div>
				</div>

				{/* Right: Step 1-5 Inspector + Agency Projection Slider */}
				<div className="min-w-0 space-y-6 lg:col-span-5">
					<div className="draft-frame min-w-0 p-5">
						<p className="font-mono text-xs text-muted">STEP-BY-STEP TRACE (1–5)</p>
						<div className="mt-3 flex flex-wrap gap-2.5" role="tablist" aria-label="Benchmark workflow steps">
							{data.steps.map((entry, idx) => (
								<button
									key={entry.step}
									type="button"
									role="tab"
									aria-selected={activeStep === idx}
									onClick={() => setActiveStep(idx)}
									className={`inline-flex min-h-11 min-w-11 items-center justify-center rounded-xs border px-3 font-mono text-xs font-semibold transition-colors ${
										activeStep === idx
											? "border-accent bg-accent text-accent-fg"
											: "border-border bg-bg text-fg hover:border-fg"
									}`}
								>
									0{entry.step}
								</button>
							))}
						</div>

						<div className="mt-4 space-y-2 border-t border-border pt-4">
							<h4 className="font-display text-sm font-bold text-fg">
								Step {step.step}: {step.title}
							</h4>
							<div className="grid grid-cols-2 gap-2 font-mono text-xs">
								<div className="rounded-xs border border-border bg-bg p-2.5">
									<span className="text-muted">CRUD BASELINE</span>
									<p className="mt-1 font-bold tabular-nums text-fg">
										{(step.baseline.inputTokens + step.baseline.outputTokens).toLocaleString()} tok
									</p>
									<span className="text-muted">{step.baseline.roundTrips} round trips</span>
								</div>
								<div className="rounded-xs border border-[#BFDBFE] bg-[#EFF6FF] p-2.5">
									<span className="text-accent">SEKTOR 5-TOOL</span>
									<p className="mt-1 font-bold tabular-nums text-accent">
										{(step.sektor.inputTokens + step.sektor.outputTokens).toLocaleString()} tok
									</p>
									<span className="text-telemetry">{step.sektor.roundTrips} round trips</span>
								</div>
							</div>
							<p className="font-mono text-[11px] text-muted">
								Sektor calls: {step.sektor.calls.map((c) => c.tool).join(" → ")}
							</p>
						</div>
					</div>

					{/* Agency Token & Cost Projection Slider */}
					<div className="draft-frame p-5">
						<div className="flex items-center justify-between">
							<p className="font-mono text-xs text-muted">AGENCY TOKEN & COST PROJECTION</p>
							<span className="font-mono text-[11px] text-accent">LIVE FORMULA</span>
						</div>

						<div className="mt-4 space-y-4">
							<label className="block">
								<div className="flex justify-between font-mono text-xs">
									<span className="text-muted">Agent sessions / month</span>
									<strong className="tabular-nums text-fg">{sessionsPerMonth.toLocaleString()}</strong>
								</div>
								<input
									type="range"
									min={10}
									max={1000}
									step={10}
									value={sessionsPerMonth}
									onChange={(e) => setSessionsPerMonth(Number(e.target.value))}
									className="mt-1 min-h-11 w-full cursor-pointer accent-[#0B43C6]"
								/>
							</label>

							<label className="block">
								<div className="flex justify-between font-mono text-xs">
									<span className="text-muted">Model input $/1M tokens</span>
									<strong className="tabular-nums text-fg">${pricePerMillion.toFixed(2)}</strong>
								</div>
								<input
									type="range"
									min={0.5}
									max={15}
									step={0.5}
									value={pricePerMillion}
									onChange={(e) => setPricePerMillion(Number(e.target.value))}
									className="mt-1 min-h-11 w-full cursor-pointer accent-[#0B43C6]"
								/>
							</label>
						</div>

						<div className="mt-4 grid grid-cols-2 gap-3 border-t border-border pt-4 font-mono text-xs">
							<div>
								<span className="text-muted">TOKENS SAVED / MO</span>
								<p className="mt-1 text-base font-bold tabular-nums text-fg">
									{(monthlyTokensSaved / 1_000_000).toFixed(2)}M
								</p>
							</div>
							<div>
								<span className="text-muted">EST. ANNUAL SAVINGS</span>
								<p className="mt-1 text-base font-bold tabular-nums text-accent">
									${annualUsdSaved.toLocaleString(undefined, { maximumFractionDigits: 0 })}/yr
								</p>
							</div>
						</div>
					</div>
				</div>
			</div>
		</LazyMotion>
	);
}
