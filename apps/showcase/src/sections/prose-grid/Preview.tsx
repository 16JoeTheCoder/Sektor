import type { z } from "zod";

import type { schema } from "./schema";

type Props = z.infer<typeof schema>;

export default function ProseGridPreview(props: Props) {
	return (
		<section style={{ padding: "28px 24px", background: "var(--token-surface, #FFFFFF)", border: "1px solid var(--token-border, #D8E2F0)" }}>
			<p style={{ fontFamily: "ui-monospace, monospace", fontSize: 11, color: "var(--token-accent, #0B43C6)", margin: 0 }}>
				[{props.index} / {props.kicker}]
			</p>
			<h2 style={{ fontSize: 24, margin: "8px 0" }}>{props.heading}</h2>
			<p style={{ fontSize: 14, color: "var(--token-muted, #475569)", margin: "0 0 14px" }}>{props.lead}</p>
			<div style={{ display: "grid", gap: 10 }}>
				{props.blocks.map((block) => (
					<div key={block.tag} style={{ border: "1px solid var(--token-border, #D8E2F0)", padding: 12 }}>
						<strong style={{ fontSize: 13 }}>{block.tag} · {block.title}</strong>
						<p style={{ fontSize: 13, margin: "4px 0 0", color: "var(--token-muted, #475569)" }}>{block.body}</p>
					</div>
				))}
			</div>
		</section>
	);
}
