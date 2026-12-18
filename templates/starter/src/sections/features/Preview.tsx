import type { Props } from "./schema";

const GRID = { "2": "md:grid-cols-2", "3": "md:grid-cols-3", "4": "md:grid-cols-2 lg:grid-cols-4" } as const;

export default function FeaturesPreview({ eyebrow, heading, intro, columns, surface, items }: Props) {
	const raised = surface === "raised";
	return (
		<section className="bg-bg text-fg">
			<div className="mx-auto max-w-6xl px-6 py-20 md:py-28">
				<header className="max-w-2xl">
					{eyebrow ? <p className="mb-4 text-sm font-semibold tracking-[0.18em] text-accent uppercase">{eyebrow}</p> : null}
					<h2 className="font-display text-4xl leading-tight tracking-tight text-balance">{heading}</h2>
					{intro ? <p className="mt-4 text-lg leading-relaxed text-muted">{intro}</p> : null}
				</header>
				<ul className={`mt-12 grid gap-4 ${GRID[columns]}`}>
					{items.map((item, index) => (
						<li key={index} className={`rounded-card p-6 ${raised ? "bg-surface" : "border border-border"}`}>
							{item.icon ? (
								<span aria-hidden="true" className="mb-4 inline-grid size-10 place-items-center rounded-full bg-bg text-lg text-accent">
									{item.icon}
								</span>
							) : null}
							<h3 className="text-lg font-semibold">{item.title}</h3>
							<p className="mt-2 leading-relaxed text-muted">{item.description}</p>
						</li>
					))}
				</ul>
			</div>
		</section>
	);
}
