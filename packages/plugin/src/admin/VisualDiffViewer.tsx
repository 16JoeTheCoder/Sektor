/**
 * Pass 3 Visual Before/After Diff Viewer (admin bundle only).
 * Supports both Side-by-Side comparison and an interactive Split Slider using
 * isolated `Preview.tsx` mirrors at Desktop (1280px) and Mobile (375px),
 * paired with `formatHumanDiff` plain-English change chips.
 */
import type { HumanDiffCard, Section } from "@sektor/core";
import { useEffect, useRef, useState, type ComponentType, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";

import type { SektorAdminSiteConfig } from "../site-config.js";

export interface VisualDiffViewerProps {
	title: string;
	beforeSections: Section[];
	afterSections: Section[];
	cards: HumanDiffCard[];
	config?: SektorAdminSiteConfig | undefined;
	onClose?: () => void;
}

function previewComponent(module: unknown): ComponentType<Record<string, unknown>> | null {
	if (typeof module === "function") return module as ComponentType<Record<string, unknown>>;
	if (module !== null && typeof module === "object" && typeof (module as { default?: unknown }).default === "function") {
		return (module as { default: ComponentType<Record<string, unknown>> }).default;
	}
	return null;
}

function SectionStack({ sections, config }: { sections: Section[]; config?: SektorAdminSiteConfig | undefined }) {
	if (sections.length === 0) {
		return <p style={{ padding: 24, fontFamily: "system-ui", color: "#475569" }}>No sections in this state.</p>;
	}
	return (
		<div>
			{sections.map((section) => {
				const Preview = config ? previewComponent(config.registry.previews[section.type]) : null;
				const style = { ...(section.styles?.tokens ?? {}) } as CSSProperties;
				if (!Preview) {
					return (
						<div key={section.id} style={{ padding: 16, borderBottom: "1px solid #D8E2F0", fontFamily: "ui-monospace,monospace", fontSize: 12 }}>
							<strong>{section.type}</strong> #{section.id}
							<pre style={{ margin: "6px 0 0", whiteSpace: "pre-wrap" }}>{JSON.stringify(section.props, null, 2)}</pre>
						</div>
					);
				}
				return (
					<div key={section.id} style={style}>
						<Preview {...section.props} />
					</div>
				);
			})}
		</div>
	);
}

function IsolatedMirror({ width, css, children }: { width: number; css: string; children: ReactNode }) {
	const ref = useRef<HTMLIFrameElement>(null);
	const [mount, setMount] = useState<HTMLElement | null>(null);
	useEffect(() => {
		const doc = ref.current?.contentDocument;
		if (!doc) return;
		doc.open();
		doc.write("<!doctype html><html><head><meta charset='utf-8'></head><body style='margin:0'></body></html>");
		doc.close();
		const style = doc.createElement("style");
		style.textContent = css;
		doc.head.appendChild(style);
		setMount(doc.body);
	}, [css]);
	return (
		<>
			<iframe ref={ref} title="Visual diff preview" style={{ width, minHeight: 440, border: 0, display: "block", margin: "0 auto", background: "#fff" }} />
			{mount ? createPortal(children, mount) : null}
		</>
	);
}

export function VisualDiffViewer({ title, beforeSections, afterSections, cards, config, onClose }: VisualDiffViewerProps): ReactNode {
	const [mode, setMode] = useState<"slider" | "side">("slider");
	const [viewport, setViewport] = useState<"desktop" | "mobile">("desktop");
	const [splitPct, setSplitPct] = useState(50);
	const width = viewport === "desktop" ? 1280 : 375;
	const css = config?.previewCss ?? "";

	return (
		<section className="sektor-visual-diff" aria-label="VisualDiffViewer">
			<div className="sektor-head">
				<div>
					<strong>Visual Before / After Diff · {title}</strong>
					<div className="sektor-diff-chips" style={{ marginTop: 6 }}>
						{cards.map((card) => (
							<span key={`${card.sectionId}-${card.kind}`} className="sektor-badge">
								{card.kind.toUpperCase()} · {card.label}
							</span>
						))}
						{cards.length === 0 ? <span className="sektor-muted">No structural section deltas.</span> : null}
					</div>
				</div>
				<div className="sektor-actions">
					<button type="button" aria-pressed={mode === "slider"} onClick={() => setMode("slider")}>Split Slider</button>
					<button type="button" aria-pressed={mode === "side"} onClick={() => setMode("side")}>Side by Side</button>
					<button type="button" aria-pressed={viewport === "desktop"} onClick={() => setViewport("desktop")}>Desktop 1280</button>
					<button type="button" aria-pressed={viewport === "mobile"} onClick={() => setViewport("mobile")}>Mobile 375</button>
					{onClose ? <button type="button" onClick={onClose}>Close ✕</button> : null}
				</div>
			</div>

			{mode === "slider" ? (
				<div>
					<div className="sektor-head" style={{ marginBottom: 8 }}>
						<span className="sektor-badge">BEFORE (Published)</span>
						<label style={{ display: "flex", alignItems: "center", gap: 8, flex: 1, maxWidth: 360 }}>
							<span className="sektor-mono sektor-muted">Split {splitPct}%</span>
							<input
								type="range"
								min={0}
								max={100}
								value={splitPct}
								aria-label="Before and after split position"
								onChange={(event) => setSplitPct(Number(event.target.value))}
								style={{ flex: 1 }}
							/>
						</label>
						<span className="sektor-badge ok">AFTER (Proposed)</span>
					</div>
					<div className="sektor-diff-split" style={{ height: 480 }}>
						<div className="sektor-diff-layer" aria-label="Before state">
							<IsolatedMirror width={width} css={css}>
								<SectionStack sections={beforeSections} config={config} />
							</IsolatedMirror>
						</div>
						<div
							className="sektor-diff-layer"
							aria-label="After state"
							style={{ clipPath: `inset(0 0 0 ${splitPct}%)` }}
						>
							<IsolatedMirror width={width} css={css}>
								<SectionStack sections={afterSections} config={config} />
							</IsolatedMirror>
						</div>
						<div
							aria-hidden="true"
							style={{
								position: "absolute",
								top: 0,
								bottom: 0,
								left: `${splitPct}%`,
								width: 2,
								background: "#0047FF",
								pointerEvents: "none",
								zIndex: 4,
							}}
						/>
					</div>
				</div>
			) : (
				<div className="sektor-diff-side">
					<div className="sektor-diff-pane">
						<div style={{ padding: "6px 10px", borderBottom: "1px solid #D8E2F0", background: "#F8FAFC" }}>
							<strong className="sektor-mono">BEFORE · Published</strong>
						</div>
						<IsolatedMirror width={width} css={css}>
							<SectionStack sections={beforeSections} config={config} />
						</IsolatedMirror>
					</div>
					<div className="sektor-diff-pane">
						<div style={{ padding: "6px 10px", borderBottom: "1px solid #D8E2F0", background: "#EFF6FF", color: "#0B43C6" }}>
							<strong className="sektor-mono">AFTER · Proposed</strong>
						</div>
						<IsolatedMirror width={width} css={css}>
							<SectionStack sections={afterSections} config={config} />
						</IsolatedMirror>
					</div>
				</div>
			)}
		</section>
	);
}
