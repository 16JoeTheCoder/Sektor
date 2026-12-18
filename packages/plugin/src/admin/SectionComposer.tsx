/**
 * `sektor:section-composer` — EmDash field widget (json field) for structured sections.
 * Left: ordered section cards + add drawer + Zod-generated inspector + token inspector.
 * Right: isolated Preview.tsx stage (iframe) with viewport toggle, APCA badge and live
 * policy score. Changes flow through EmDash's `onChange`, so the host form owns draft
 * state and `_rev` concurrency on save.
 */
import {
	apcaContrast,
	createId,
	parseColor,
	resolveTokenValue,
	roundLc,
	SectionSchema,
	validateTokenOverrides,
	type AnySectionDefinition,
	type PresenceLease,
	type Section,
	type TokenMap,
} from "@sektor/core";
import { z } from "zod";
import { useEffect, useMemo, useRef, useState, type ComponentType, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";

import type { SektorAdminSiteConfig } from "../site-config.js";
import { callSektor, getSektor } from "./api.js";
import { SchemaField, TokenInspector, type JsonSchemaNode } from "./inspector.js";
import { ADMIN_CSS } from "./styles.js";

export interface FieldWidgetProps {
	value: unknown;
	onChange(value: unknown): void;
	label?: string;
	id?: string;
	required?: boolean;
	minimal?: boolean;
}

const VIEWPORTS = { desktop: 1280, tablet: 768, mobile: 375 } as const;
type Viewport = keyof typeof VIEWPORTS;

const SectionsSchema = z.array(SectionSchema);

function readValue(value: unknown): { sections: Section[]; error: string | null } {
	if (value === null || value === undefined || value === "") return { sections: [], error: null };
	let raw: unknown = value;
	if (typeof value === "string") {
		try {
			raw = JSON.parse(value);
		} catch (error) {
			return { sections: [], error: `Stored value is not JSON: ${error instanceof Error ? error.message : String(error)}` };
		}
	}
	const parsed = SectionsSchema.safeParse(raw);
	if (!parsed.success) return { sections: [], error: parsed.error.issues.map((issue) => issue.message).join("; ") };
	return { sections: parsed.data, error: null };
}

function previewComponent(module: unknown): ComponentType<Record<string, unknown>> | null {
	if (typeof module === "function") return module as ComponentType<Record<string, unknown>>;
	if (module !== null && typeof module === "object" && typeof (module as { default?: unknown }).default === "function") {
		return (module as { default: ComponentType<Record<string, unknown>> }).default;
	}
	return null;
}

function tokenStyle(section: Section): CSSProperties {
	return { ...(section.styles?.tokens ?? {}) } as CSSProperties;
}

function IsolatedFrame({ width, css, children }: { width: number; css: string; children: ReactNode }) {
	const frame = useRef<HTMLIFrameElement>(null);
	const [mount, setMount] = useState<HTMLElement | null>(null);
	useEffect(() => {
		const doc = frame.current?.contentDocument;
		if (!doc) return;
		doc.open();
		doc.write("<!doctype html><html><head><meta charset='utf-8'></head><body></body></html>");
		doc.close();
		const style = doc.createElement("style");
		style.textContent = css;
		doc.head.appendChild(style);
		setMount(doc.body);
	}, [css]);
	return (
		<>
			<iframe ref={frame} title="Sektor section preview" className="sektor-frame" style={{ width }} />
			{mount ? createPortal(children, mount) : null}
		</>
	);
}

function ApcaBadge({ section, themeTokens, definition }: { section: Section | undefined; themeTokens: TokenMap; definition: AnySectionDefinition | undefined }) {
	if (!section || !definition) return null;
	const effective: TokenMap = { ...themeTokens, ...(section.styles?.tokens ?? {}) };
	const fg = resolveTokenValue(effective["--token-fg"] ?? "", effective);
	const bg = resolveTokenValue(effective["--token-bg"] ?? "", effective);
	const violations = validateTokenOverrides(section.styles, themeTokens, definition.allowedTokens);
	const lc = fg && bg && parseColor(fg) && parseColor(bg) ? roundLc(apcaContrast(fg, bg)) : null;
	const ok = violations.length === 0 && (lc === null || Math.abs(lc) >= 60);
	return (
		<span className={`sektor-badge ${ok ? "ok" : "bad"}`} title={violations.map((v) => v.message).join("\n")}>
			APCA {lc === null ? "n/a" : `Lc ${Math.abs(lc)}`} {ok ? "✓" : `⚠ ${violations.length}`}
		</span>
	);
}

export function createSectionComposer(config: SektorAdminSiteConfig): ComponentType<FieldWidgetProps> {
	const definitions = [...config.registry.definitions.values()].sort((a, b) => a.type.localeCompare(b.type));
	const schemaCache = new Map<string, JsonSchemaNode>();
	const jsonSchema = (definition: AnySectionDefinition): JsonSchemaNode => {
		let cached = schemaCache.get(definition.type);
		if (!cached) {
			cached = z.toJSONSchema(definition.schema, { unrepresentable: "any" }) as JsonSchemaNode;
			schemaCache.set(definition.type, cached);
		}
		return cached;
	};

	return function SectionComposer({ value, onChange, label }: FieldWidgetProps) {
		const { sections, error } = useMemo(() => readValue(value), [value]);
		const [selectedId, setSelectedId] = useState<string | null>(sections[0]?.id ?? null);
		const [drawer, setDrawer] = useState(false);
		const [viewport, setViewport] = useState<Viewport>("desktop");
		const [tab, setTab] = useState<"props" | "tokens">("props");
		const [score, setScore] = useState<{ score: number; errors: number; message?: string } | null>(null);
		const [leases, setLeases] = useState<PresenceLease[]>([]);
		const selected = sections.find((section) => section.id === selectedId) ?? sections[0];
		const definition = selected ? config.registry.definitions.get(selected.type) : undefined;

		useEffect(() => {
			let active = true;
			const poll = () => {
				if (typeof document !== "undefined" && document.hidden) return;
				getSektor<{ ok: boolean; leases?: PresenceLease[] }>("presence")
					.then((res) => {
						if (active && Array.isArray(res.leases)) setLeases(res.leases);
					})
					.catch(() => undefined);
			};
			poll();
			const timer = setInterval(poll, 5000);
			const onVisibility = () => {
				if (typeof document !== "undefined" && !document.hidden) poll();
			};
			if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
			return () => {
				active = false;
				clearInterval(timer);
				if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
			};
		}, []);

		const leaseBySection = useMemo(() => {
			const map = new Map<string, PresenceLease>();
			for (const lease of leases) {
				if (!map.has(lease.sectionId)) map.set(lease.sectionId, lease);
			}
			return map;
		}, [leases]);

		const pageWideLease = leaseBySection.get("*");

		const commit = (next: Section[]) => onChange(next);
		const update = (id: string, patch: (section: Section) => Section) =>
			commit(
				sections.map((section) =>
					section.id === id ? { ...patch(section), meta: { source: "human", updatedAt: new Date().toISOString() } } : section,
				),
			);

		useEffect(() => {
			const timer = setTimeout(() => {
				callSektor<{ ok: boolean; score: number; errors: Array<{ check: string; message: string }> }>("admin_score", {
					collection: "pages",
					document: {
						slug: "composer-draft",
						title: "Composer draft preview",
						seo: { title: "Composer draft preview", description: "Live composer policy preview covering section-level checks only." },
						sections,
					},
				})
					.then((result) => {
						const relevant = result.errors.filter((entry) => entry.check !== "seo");
						setScore({ score: result.score, errors: relevant.length, ...(relevant[0] ? { message: relevant[0].message } : {}) });
					})
					.catch((reason: unknown) => setScore({ score: 0, errors: -1, message: reason instanceof Error ? reason.message : String(reason) }));
			}, 600);
			return () => clearTimeout(timer);
		}, [sections]);

		const addSection = (definitionToAdd: AnySectionDefinition) => {
			const section: Section = {
				id: createId(definitionToAdd.type.replace(/-/g, "").slice(0, 8)),
				type: definitionToAdd.type,
				version: definitionToAdd.version,
				props: structuredClone(definitionToAdd.defaults),
				meta: { source: "human", updatedAt: new Date().toISOString() },
			};
			commit([...sections, section]);
			setSelectedId(section.id);
			setDrawer(false);
		};
		const move = (index: number, delta: number) => {
			const target = index + delta;
			if (target < 0 || target >= sections.length) return;
			const next = [...sections];
			const [item] = next.splice(index, 1);
			if (item) next.splice(target, 0, item);
			commit(next);
		};

		const Preview = selected ? previewComponent(config.registry.previews[selected.type]) : null;

		return (
			<div className="sektor-composer">
				<style>{ADMIN_CSS}</style>
				<div className="sektor-panel">
					<header className="sektor-head">
						<strong>{label ?? "Sections"}</strong>
						<button type="button" onClick={() => setDrawer(!drawer)} aria-expanded={drawer}>
							+ Add section
						</button>
					</header>
					{error ? <p className="sektor-error">{error}</p> : null}
					{drawer ? (
						<ul className="sektor-drawer">
							{definitions.map((entry) => (
								<li key={entry.type}>
									<button type="button" onClick={() => addSection(entry)}>
										<strong>{entry.type}</strong> <span className="sektor-muted">v{entry.version}</span>
										<br />
										<span className="sektor-muted">{entry.summary}</span>
									</button>
								</li>
							))}
						</ul>
					) : null}
					<ol className="sektor-cards">
						{sections.map((section, index) => {
							const activeLease = leaseBySection.get(section.id) ?? pageWideLease;
							return (
								<li key={section.id} className={section.id === selected?.id ? "active" : ""}>
									<button type="button" className="sektor-card-main" onClick={() => setSelectedId(section.id)}>
										<strong>{section.type}</strong> <span className="sektor-muted">#{section.id}</span>
										{activeLease ? (
											<span className="sektor-presence-pill" style={{ marginLeft: 6 }} title={`/${activeLease.slug} lease expires ${activeLease.expiresAt}`}>
												<span className="sektor-presence-dot" aria-hidden="true" />
												{activeLease.principal} ({activeLease.slug})
											</span>
										) : null}
									</button>
								<span className="sektor-card-actions">
									<button type="button" aria-label="Move up" onClick={() => move(index, -1)}>
										↑
									</button>
									<button type="button" aria-label="Move down" onClick={() => move(index, 1)}>
										↓
									</button>
									<button
										type="button"
										aria-label="Duplicate"
										onClick={() => {
											const copy = { ...structuredClone(section), id: createId(section.type.replace(/-/g, "").slice(0, 8)) };
											const next = [...sections];
											next.splice(index + 1, 0, copy);
											commit(next);
										}}
									>
										⧉
									</button>
									<button type="button" aria-label="Delete" onClick={() => commit(sections.filter((entry) => entry.id !== section.id))}>
										✕
									</button>
								</span>
								</li>
							);
						})}
					</ol>
					{selected && definition ? (
						<section className="sektor-inspector">
							<div className="sektor-tabs" role="tablist">
								<button type="button" role="tab" aria-selected={tab === "props"} onClick={() => setTab("props")}>
									Properties
								</button>
								<button type="button" role="tab" aria-selected={tab === "tokens"} onClick={() => setTab("tokens")}>
									@theme tokens
								</button>
							</div>
							{tab === "props" ? (
								Object.entries(jsonSchema(definition).properties ?? {}).map(([key, child]) => (
									<SchemaField
										key={`${selected.id}:${key}`}
										name={key}
										pointer={`/${key}`}
										schema={child}
										value={selected.props[key]}
										factKeys={config.factKeys}
										bindings={selected.dataBindings ?? {}}
										onBind={(pointer, ref) =>
											update(selected.id, (section) => {
												const bindings = { ...(section.dataBindings ?? {}) };
												if (ref === null) delete bindings[pointer];
												else bindings[pointer] = ref;
												return { ...section, dataBindings: bindings };
											})
										}
										onChange={(next) =>
											update(selected.id, (section) => {
												const props = { ...section.props };
												if (next === undefined) delete props[key];
												else props[key] = next;
												return { ...section, props };
											})
										}
									/>
								))
							) : (
								<TokenInspector
									allowedTokens={definition.allowedTokens}
									themeTokens={config.themeTokens}
									value={selected.styles?.tokens ?? {}}
									onChange={(tokens) => update(selected.id, (section) => ({ ...section, styles: { ...(section.styles ?? {}), tokens } }))}
								/>
							)}
						</section>
					) : selected ? (
						<p className="sektor-error">Section type “{selected.type}” is not registered in this site.</p>
					) : null}
				</div>
				<div className="sektor-stage">
					<header className="sektor-head">
						<span className="sektor-viewports" role="group" aria-label="Preview viewport">
							{(Object.keys(VIEWPORTS) as Viewport[]).map((key) => (
								<button key={key} type="button" aria-pressed={viewport === key} onClick={() => setViewport(key)}>
									{key} {VIEWPORTS[key]}
								</button>
							))}
						</span>
						<ApcaBadge section={selected} themeTokens={config.themeTokens} definition={definition} />
						<span className={`sektor-badge ${score && score.errors === 0 ? "ok" : "bad"}`} title={score?.message ?? ""}>
							Policy {score ? (score.errors < 0 ? "offline" : `${score.score}/100`) : "…"}
						</span>
					</header>
					<div className="sektor-stage-scroll">
						<IsolatedFrame width={VIEWPORTS[viewport]} css={config.previewCss ?? ""}>
							{selected && Preview ? (
								<div style={tokenStyle(selected)}>
									<Preview {...selected.props} />
								</div>
							) : (
								<p style={{ fontFamily: "system-ui", padding: 24 }}>{selected ? "No Preview.tsx mirror for this section." : "Add a section to start."}</p>
							)}
						</IsolatedFrame>
					</div>
				</div>
			</div>
		);
	};
}
