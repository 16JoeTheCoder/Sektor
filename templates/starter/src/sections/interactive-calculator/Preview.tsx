import type { Props } from "./schema";
import SavingsCalculator from "./SavingsCalculator";
import { computeSavings, formatTokens } from "./savings";

export default function InteractiveCalculatorPreview({ heading, intro, ...inputs }: Props) {
	const scenarios = [0.25, 1, 4].map((scale) => {
		const pagesPerMonth = Math.max(1, Math.round(inputs.pagesPerMonth * scale));
		return { pagesPerMonth, result: computeSavings({ ...inputs, pagesPerMonth }) };
	});
	return (
		<section className="bg-surface text-fg">
			<div className="mx-auto max-w-6xl px-6 py-20 md:py-28">
				<header className="max-w-2xl">
					<h2 className="font-display text-4xl leading-tight tracking-tight text-balance">{heading}</h2>
					{intro ? <p className="mt-4 text-lg leading-relaxed text-muted">{intro}</p> : null}
				</header>
				<div className="mt-10">
					<SavingsCalculator {...inputs} />
				</div>
				<table className="mt-10 w-full text-left text-sm">
					<thead>
						<tr className="border-b border-border text-muted">
							<th className="py-2 font-medium">Pages / month</th>
							<th className="py-2 font-medium">Saved per month</th>
						</tr>
					</thead>
					<tbody>
						{scenarios.map(({ pagesPerMonth, result }) => (
							<tr key={pagesPerMonth} className="border-b border-border">
								<td className="py-2">{pagesPerMonth}</td>
								<td className="py-2 font-semibold">{formatTokens(result.savedTokens)}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</section>
	);
}
