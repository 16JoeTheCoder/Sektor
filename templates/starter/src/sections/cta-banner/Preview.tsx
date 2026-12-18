import type { Props } from "./schema";

export default function CtaBannerPreview({ heading, body, cta, tone }: Props) {
	const night = tone === "night";
	return (
		<section className="bg-bg px-6 py-16">
			<div
				className={`mx-auto flex max-w-6xl flex-col items-start gap-6 rounded-card px-8 py-12 md:flex-row md:items-center md:justify-between md:px-12 ${night ? "bg-night text-white" : "bg-accent text-accent-fg"}`}
			>
				<div className="max-w-2xl">
					<h2 className="font-display text-3xl leading-tight tracking-tight text-balance md:text-4xl">{heading}</h2>
					{body ? <p className="mt-3 text-lg leading-relaxed opacity-90">{body}</p> : null}
				</div>
				<a href={cta.href} className={`inline-flex min-h-11 shrink-0 items-center rounded-full px-6 font-semibold ${night ? "bg-lime text-night" : "bg-bg text-fg"}`}>
					{cta.label} <span aria-hidden="true" className="ms-2">→</span>
				</a>
			</div>
		</section>
	);
}
