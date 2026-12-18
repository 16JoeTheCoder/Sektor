import type { z } from "zod";

import type { schema } from "./schema";

type Props = z.infer<typeof schema>;

export default function ShowcaseHeroPreview(props: Props) {
	return (
		<section style={{ padding: "40px 24px", background: "var(--token-bg, #F8FAFC)", color: "var(--token-fg, #0B1220)", fontFamily: "var(--token-font-body, system-ui)" }}>
			<p style={{ fontFamily: "ui-monospace, monospace", fontSize: 12, color: "var(--token-accent, #0B43C6)", margin: "0 0 12px" }}>{props.kicker}</p>
			<h1 style={{ fontSize: 36, lineHeight: 1.08, letterSpacing: "-0.03em", margin: "0 0 14px", maxWidth: 680 }}>{props.headline}</h1>
			<p style={{ fontSize: 16, color: "var(--token-muted, #475569)", margin: "0 0 20px", maxWidth: 620 }}>{props.subheadline}</p>
			<div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 20 }}>
				<span style={{ padding: "10px 16px", background: "var(--token-accent, #0B43C6)", color: "var(--token-accent-fg, #FFFFFF)", borderRadius: 4, fontSize: 14, fontWeight: 600 }}>
					{props.primaryCta.label}
				</span>
				<span style={{ padding: "10px 16px", border: "1px solid var(--token-border, #D8E2F0)", background: "var(--token-surface, #FFFFFF)", borderRadius: 4, fontSize: 14, fontWeight: 600 }}>
					{props.secondaryCta.label}
				</span>
			</div>
			<div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 8 }}>
				{props.kpis.map((kpi) => (
					<div key={kpi.code} style={{ border: "1px solid var(--token-border, #D8E2F0)", background: "var(--token-surface, #FFFFFF)", padding: 10, borderRadius: 4 }}>
						<div style={{ fontFamily: "ui-monospace, monospace", fontSize: 10, color: "var(--token-muted, #475569)" }}>{kpi.code} · {kpi.label}</div>
						<div style={{ fontFamily: "ui-monospace, monospace", fontSize: 16, fontWeight: 700, marginTop: 2 }}>{kpi.value}</div>
					</div>
				))}
			</div>
		</section>
	);
}
