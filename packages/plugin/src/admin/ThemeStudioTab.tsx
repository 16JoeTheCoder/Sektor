/**
 * Pass 3 Theme Studio tab (admin bundle only).
 * 4 APCA-verified @theme presets, custom `--token-*` overrides, live APCA Lc Contrast Gauge
 * blocking invalid saves, and instant mini section preview.
 */
import {
	THEME_PRESETS,
	validateThemePreset,
	type ThemePreset,
	type TokenMap,
} from "@sektor/core";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";

import type { ActiveThemeState } from "../theme/service.js";
import { callSektor, getSektor } from "./api.js";

const EDITABLE_COLOR_TOKENS: ReadonlyArray<readonly [string, string]> = [
	["--token-bg", "Canvas Background"],
	["--token-surface", "Card Surface"],
	["--token-border", "Hairline Border"],
	["--token-fg", "Primary Ink"],
	["--token-muted", "Secondary Slate Ink"],
	["--token-accent", "Primary Accent Fill"],
	["--token-accent-fg", "Accent Label Ink"],
];

export function ThemeStudioTab(): ReactNode {
	const [serverState, setServerState] = useState<ActiveThemeState | null>(null);
	const [presetId, setPresetId] = useState<string>("architectural-vellum");
	const [tokens, setTokens] = useState<TokenMap>({ ...THEME_PRESETS[0]!.tokens });
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(() => {
		setError(null);
		getSektor<{ ok: true; state: ActiveThemeState }>("theme")
			.then((res) => {
				setServerState(res.state);
				setPresetId(res.state.presetId);
				setTokens({ ...res.state.tokens });
			})
			.catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
	}, []);

	useEffect(load, [load]);

	const validation = useMemo(() => validateThemePreset(tokens), [tokens]);

	const selectPreset = (preset: ThemePreset) => {
		setPresetId(preset.id);
		setTokens({ ...preset.tokens });
		setNotice(null);
	};

	const setToken = (name: string, value: string) => {
		setPresetId("custom");
		setTokens((prev) => ({ ...prev, [name]: value }));
	};

	const save = () => {
		if (!validation.ok) return;
		setBusy(true);
		setNotice(null);
		callSektor<{ ok: boolean; code?: string; message?: string; state?: ActiveThemeState }>("theme_update", {
			presetId,
			tokens,
		})
			.then((res) => {
				if (!res.ok) {
					setNotice(`✕ ${res.code ?? "REJECTED"}: ${res.message ?? "APCA check failed"}`);
				} else {
					setNotice(`✓ Theme "${presetId}" persisted to D1 and live SSR overrides updated.`);
					if (res.state) setServerState(res.state);
				}
			})
			.catch((reason: unknown) => setNotice(`✕ ${reason instanceof Error ? reason.message : String(reason)}`))
			.finally(() => setBusy(false));
	};

	if (error) return <p role="alert" className="sektor-error">ThemeStudio failed to load: {error}</p>;

	return (
		<div className="sektor-theme-studio" data-sektor-view="ThemeStudio" style={{ display: "grid", gap: 16 }}>
			<section>
				<div className="sektor-head">
					<div>
						<h2>Curated @theme Presets</h2>
						<span className="sektor-muted">Every preset is mathematically verified against APCA-W3 contrast thresholds.</span>
					</div>
					<span className={`sektor-badge ${validation.ok ? "ok" : "bad"}`}>
						APCA {validation.ok ? `PASS · min body Lc ${validation.minBodyLc}` : `BLOCKED · ${validation.issues.length} issue(s)`}
					</span>
				</div>

				<div className="sektor-preset-grid">
					{THEME_PRESETS.map((preset) => (
						<button
							key={preset.id}
							type="button"
							className="sektor-preset-card"
							aria-pressed={presetId === preset.id}
							onClick={() => selectPreset(preset)}
						>
							<div className="sektor-head" style={{ marginBottom: 2 }}>
								<strong>{preset.name}</strong>
								<span className="sektor-badge">{preset.mode.toUpperCase()}</span>
							</div>
							<span className="sektor-muted">{preset.tagline}</span>
							<div className="sektor-swatches" aria-hidden="true">
								{(["--token-bg", "--token-surface", "--token-fg", "--token-muted", "--token-accent"] as const).map((k) => (
									<span key={k} className="sektor-swatch" style={{ background: preset.tokens[k] }} />
								))}
							</div>
						</button>
					))}
				</div>

				<div className="sektor-token-grid">
					{EDITABLE_COLOR_TOKENS.map(([name, label]) => {
						const val = tokens[name] ?? "#FFFFFF";
						const hex = /^#[0-9a-f]{6}$/i.test(val) ? val : "#0B43C6";
						return (
							<label key={name} style={{ display: "grid", gap: 4 }}>
								<span className="sektor-muted">
									{label} <code>{name}</code>
								</span>
								<div style={{ display: "flex", gap: 6, alignItems: "center" }}>
									<input
										type="color"
										value={hex}
										aria-label={`${label} color picker`}
										onChange={(event) => setToken(name, event.target.value.toUpperCase())}
										style={{ width: 36, height: 32, padding: 2 }}
									/>
									<input
										type="text"
										value={val}
										className="sektor-mono"
										onChange={(event) => setToken(name, event.target.value)}
									/>
								</div>
							</label>
						);
					})}
				</div>

				<div className="sektor-actions" style={{ marginTop: 14 }}>
					<button type="button" className="sektor-btn-primary" disabled={!validation.ok || busy} onClick={save}>
						{busy ? "Saving…" : "Save & Inject Live SSR Theme"}
					</button>
					{serverState?.updatedAt ? (
						<span className="sektor-muted sektor-mono">
							Active: {serverState.presetId} · updated {serverState.updatedAt.slice(0, 16).replace("T", " ")}
						</span>
					) : null}
				</div>
				{notice ? <p role="status" className="sektor-mono" style={{ marginTop: 8 }}>{notice}</p> : null}
			</section>

			<section>
				<h2>Live APCA Lc Contrast Gauge</h2>
				<table>
					<thead>
						<tr>
							<th>Pair</th>
							<th>Tokens</th>
							<th>Measured Lc</th>
							<th>Required</th>
							<th>Status</th>
						</tr>
					</thead>
					<tbody>
						{validation.readings.map((reading) => (
							<tr key={reading.label}>
								<td>{reading.label}</td>
								<td><code>{reading.fgToken}</code> on <code>{reading.bgToken}</code></td>
								<td className="sektor-mono">Lc {reading.absLc}</td>
								<td className="sektor-mono">≥ {reading.required} ({reading.role})</td>
								<td>
									<span className={`sektor-badge ${reading.pass ? "ok" : "bad"}`}>
										{reading.pass ? "PASS" : "FAIL"}
									</span>
								</td>
							</tr>
						))}
					</tbody>
				</table>
				{validation.issues.length > 0 ? (
					<ul className="sektor-error" style={{ marginTop: 10 }}>
						{validation.issues.map((issue, idx) => (
							<li key={idx}>{issue.message}</li>
						))}
					</ul>
				) : null}
			</section>

			<section>
				<h2>Instant Mini Section Preview</h2>
				<div
					style={{
						background: tokens["--token-bg"],
						color: tokens["--token-fg"],
						border: `1px solid ${tokens["--token-border"] ?? "#D8E2F0"}`,
						borderRadius: tokens["--token-radius"] ?? "4px",
						padding: 20,
					}}
				>
					<div
						style={{
							background: tokens["--token-surface"],
							border: `1px solid ${tokens["--token-border"] ?? "#D8E2F0"}`,
							borderRadius: tokens["--token-radius"] ?? "4px",
							padding: 18,
							display: "grid",
							gap: 10,
						}}
					>
						<span className="sektor-mono" style={{ fontSize: 11, color: tokens["--token-muted"] }}>
							[01 / PREVIEW SURFACE · {presetId.toUpperCase()}]
						</span>
						<h3 style={{ margin: 0, fontSize: 20, letterSpacing: "-0.02em" }}>
							Architectural precision with mathematically guaranteed legibility.
						</h3>
						<p style={{ margin: 0, color: tokens["--token-muted"] }}>
							Body typography and surface borders update live before committing to D1 or injecting SSR tokens.
						</p>
						<div>
							<span
								style={{
									display: "inline-block",
									background: tokens["--token-accent"],
									color: tokens["--token-accent-fg"],
									padding: "8px 14px",
									borderRadius: tokens["--token-radius"] ?? "4px",
									fontWeight: 600,
									fontSize: 13,
								}}
							>
								Primary Blueprint CTA →
							</span>
						</div>
					</div>
				</div>
			</section>
		</div>
	);
}
