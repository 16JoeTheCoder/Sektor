import { useId, useState } from "react";

import { computeSavings, formatTokens, formatUsd, type SavingsInput } from "./savings";

/** React 19 island (hydrated `client:visible`). Keep dependency-free: budget 12 KB gz. */
export default function SavingsCalculator(initial: SavingsInput) {
	const id = useId();
	const [pages, setPages] = useState(initial.pagesPerMonth);
	const [edits, setEdits] = useState(initial.editsPerPage);
	const result = computeSavings({ ...initial, pagesPerMonth: pages, editsPerPage: edits });
	return (
		<div className="grid gap-6 rounded-card bg-bg p-6 md:grid-cols-2">
			<div className="grid gap-5">
				<label className="grid gap-2 text-sm font-medium" htmlFor={`${id}-pages`}>
					Pages edited per month: <output className="font-display text-2xl">{pages}</output>
					<input id={`${id}-pages`} type="range" min={1} max={1000} value={pages} onChange={(e) => setPages(Number(e.target.value))} className="h-11 w-full accent-[var(--token-accent)]" />
				</label>
				<label className="grid gap-2 text-sm font-medium" htmlFor={`${id}-edits`}>
					Agent edits per page: <output className="font-display text-2xl">{edits}</output>
					<input id={`${id}-edits`} type="range" min={1} max={50} value={edits} onChange={(e) => setEdits(Number(e.target.value))} className="h-11 w-full accent-[var(--token-accent)]" />
				</label>
			</div>
			<dl className="grid content-center gap-3" aria-live="polite">
				<div>
					<dt className="text-sm text-muted">Tokens saved / month</dt>
					<dd className="font-display text-4xl text-accent">{formatTokens(result.savedTokens)}</dd>
				</div>
				<div>
					<dt className="text-sm text-muted">Spend saved / month</dt>
					<dd className="font-display text-3xl">{formatUsd(result.savedUsd)}</dd>
				</div>
				<div>
					<dt className="text-sm text-muted">Context reduction</dt>
					<dd className="text-lg font-semibold">{result.ratio.toFixed(1)}× smaller payloads</dd>
				</div>
			</dl>
		</div>
	);
}
