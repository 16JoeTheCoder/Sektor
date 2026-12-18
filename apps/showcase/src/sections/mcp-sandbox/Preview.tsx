import type { z } from "zod";

import type { schema } from "./schema";

type Props = z.infer<typeof schema>;

export default function McpSandboxPreview(props: Props) {
	return (
		<section style={{ padding: "32px 24px", background: "var(--token-bg, #F8FAFC)", border: "1px solid var(--token-border, #D8E2F0)" }}>
			<p style={{ fontFamily: "ui-monospace, monospace", fontSize: 11, color: "var(--token-accent, #0B43C6)", margin: 0 }}>
				[{props.index} / {props.kicker}]
			</p>
			<h2 style={{ fontSize: 24, margin: "8px 0" }}>{props.heading}</h2>
			<p style={{ fontSize: 14, color: "var(--token-muted, #475569)", margin: 0 }}>{props.lead}</p>
		</section>
	);
}
