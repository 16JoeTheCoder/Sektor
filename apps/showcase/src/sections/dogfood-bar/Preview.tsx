import type { z } from "zod";

import type { schema } from "./schema";

type Props = z.infer<typeof schema>;

export default function DogfoodBarPreview(props: Props) {
	return (
		<section style={{ padding: "20px 24px", background: "var(--token-bg, #F8FAFC)", border: "1px solid var(--token-border, #D8E2F0)" }}>
			<p style={{ fontFamily: "ui-monospace, monospace", fontSize: 11, color: "var(--token-accent, #0B43C6)", margin: 0 }}>{props.label}</p>
			<p style={{ fontSize: 14, color: "var(--token-muted, #475569)", margin: "6px 0" }}>{props.description}</p>
			<span style={{ display: "inline-block", border: "1px solid var(--token-border, #D8E2F0)", padding: "6px 12px", fontSize: 12 }}>
				{props.buttonLabel}
			</span>
		</section>
	);
}
