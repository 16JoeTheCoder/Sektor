import type { z } from "zod";

import { BENCHMARK_DATA } from "../../lib/benchmark-data";
import type { schema } from "./schema";

type Props = z.infer<typeof schema>;

export default function BenchmarkProofPreview(props: Props) {
	return (
		<section style={{ padding: "32px 24px", background: "var(--token-surface, #FFFFFF)", border: "1px solid var(--token-border, #D8E2F0)" }}>
			<p style={{ fontFamily: "ui-monospace, monospace", fontSize: 11, color: "var(--token-accent, #0B43C6)", margin: 0 }}>
				[{props.index} / {props.kicker}]
			</p>
			<h2 style={{ fontSize: 24, margin: "8px 0" }}>{props.heading}</h2>
			<p style={{ fontSize: 14, color: "var(--token-muted, #475569)", margin: "0 0 12px" }}>{props.lead}</p>
			<p style={{ fontFamily: "ui-monospace, monospace", fontSize: 12 }}>
				Cold start: {BENCHMARK_DATA.baseline.coldStartInputTokens} → {BENCHMARK_DATA.sektor.coldStartInputTokens} (−{BENCHMARK_DATA.coldStartReductionPct}%) ·
				Session: {BENCHMARK_DATA.baseline.totalSessionTokens} → {BENCHMARK_DATA.sektor.totalSessionTokens} (−{BENCHMARK_DATA.totalSessionReductionPct}%)
			</p>
		</section>
	);
}
