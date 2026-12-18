import type { Props } from "./schema";

export default function PricingPreview({ heading, intro, plans, note }: Props) {
	const grid = `${plans.length > 1 ? "md:grid-cols-2" : ""} ${plans.length > 2 ? "lg:max-w-6xl lg:grid-cols-3" : ""}`;
	return (
		<section className="bg-bg text-fg">
			<div className="mx-auto max-w-6xl px-6 py-20 md:py-28">
				<header className="mx-auto max-w-2xl text-center">
					<h2 className="font-display text-4xl leading-tight tracking-tight text-balance">{heading}</h2>
					{intro ? <p className="mt-4 text-lg leading-relaxed text-muted">{intro}</p> : null}
				</header>
				<div className={`mx-auto mt-12 grid max-w-4xl gap-5 ${grid}`}>
					{plans.map((plan, index) => (
						<article key={index} className={`flex flex-col rounded-card p-8 ${plan.highlighted ? "bg-accent text-accent-fg" : "bg-surface"}`}>
							<h3 className="text-lg font-semibold">{plan.name}</h3>
							<p className="mt-4 flex items-baseline gap-1">
								<span className="font-display text-5xl tracking-tight">
									{plan.currency}
									{plan.price}
								</span>
								<span className={`text-sm ${plan.highlighted ? "text-accent-fg" : "text-muted"}`}>/ {plan.period}</span>
							</p>
							<p className={`mt-3 leading-relaxed ${plan.highlighted ? "text-accent-fg" : "text-muted"}`}>{plan.description}</p>
							<ul className="mt-6 grid gap-2 text-sm">
								{plan.features.map((feature) => (
									<li key={feature} className="flex gap-2">
										<span aria-hidden="true">✓</span>
										{feature}
									</li>
								))}
							</ul>
							<a
								href={plan.cta.href}
								className={`mt-8 inline-flex min-h-11 items-center justify-center rounded-full px-6 font-semibold ${plan.highlighted ? "bg-bg text-fg" : "bg-accent text-accent-fg"}`}
							>
								{plan.cta.label}
							</a>
						</article>
					))}
				</div>
				{note ? <p className="mt-8 text-center text-sm text-muted">{note}</p> : null}
			</div>
		</section>
	);
}
