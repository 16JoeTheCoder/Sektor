import type { Props } from "./schema";

/** React 19 admin mirror of Component.astro (same classes, same token usage). */
export default function HeroPreview({ eyebrow, headline, subheadline, primaryCta, secondaryCta, image, align }: Props) {
	const centered = align === "center";
	return (
		<section className={`bg-bg text-fg ${centered ? "text-center" : ""}`}>
			<div className={`mx-auto grid max-w-6xl gap-12 px-6 py-24 md:py-32 ${image && !centered ? "md:grid-cols-[1.2fr_1fr] md:items-center" : ""}`}>
				<div className={centered ? "mx-auto max-w-3xl" : ""}>
					{eyebrow ? <p className="mb-5 text-sm font-semibold tracking-[0.18em] text-accent uppercase">{eyebrow}</p> : null}
					<h1 className="font-display text-5xl leading-[1.04] tracking-tight text-balance md:text-[length:var(--token-text-3xl)]">{headline}</h1>
					{subheadline ? (
						<p className={`mt-6 max-w-2xl text-lg leading-relaxed text-muted text-pretty ${centered ? "mx-auto" : ""}`}>{subheadline}</p>
					) : null}
					<div className={`mt-10 flex flex-wrap gap-3 ${centered ? "justify-center" : ""}`}>
						<a href={primaryCta.href} className="inline-flex min-h-11 items-center rounded-full bg-accent px-6 font-semibold text-accent-fg">
							{primaryCta.label}
						</a>
						{secondaryCta ? (
							<a href={secondaryCta.href} className="inline-flex min-h-11 items-center rounded-full border border-border px-6 font-semibold text-fg">
								{secondaryCta.label}
							</a>
						) : null}
					</div>
				</div>
				{image ? <img src={image.src} alt={image.alt} className="aspect-[4/3] w-full rounded-card border border-border object-cover" /> : null}
			</div>
		</section>
	);
}
