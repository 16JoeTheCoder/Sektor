/** Scoped admin styles (prefixed `sektor-`), shipped only in the `/_emdash/admin` bundle. */
export const ADMIN_CSS = `
.sektor-composer,.sektor-health{--sk-bg:#F8FAFC;--sk-surface:#FFFFFF;--sk-border:#D8E2F0;--sk-ink:#0B1220;--sk-muted:#475569;--sk-accent:#0B43C6;--sk-accent-fg:#FFFFFF;--sk-blue:#0047FF;--sk-cyan:#0369A1;color:var(--sk-ink)}
.sektor-composer{display:grid;grid-template-columns:minmax(300px,380px) 1fr;gap:16px;font:14px/1.45 system-ui,-apple-system,sans-serif}
.sektor-panel,.sektor-stage{border:1px solid var(--sk-border);background:var(--sk-surface);border-radius:4px;padding:12px;min-width:0}
.sektor-head{display:flex;gap:8px;align-items:center;justify-content:space-between;flex-wrap:wrap;margin-bottom:10px}
.sektor-composer button,.sektor-health button{font:inherit;border:1px solid var(--sk-border);background:var(--sk-surface);color:var(--sk-ink);border-radius:3px;padding:5px 10px;cursor:pointer;transition:border-color .15s,background-color .15s}
.sektor-composer button:hover:not(:disabled),.sektor-health button:hover:not(:disabled){border-color:var(--sk-ink)}
.sektor-composer button:disabled,.sektor-health button:disabled{opacity:.48;cursor:not-allowed}
.sektor-composer button[aria-pressed="true"],.sektor-composer button[aria-selected="true"],.sektor-health button[aria-selected="true"],.sektor-health button[aria-pressed="true"]:not(.sektor-preset-card),.sektor-mc-tabs button[aria-selected="true"],.sektor-btn-primary{background:var(--sk-accent);border-color:var(--sk-accent);color:var(--sk-accent-fg);font-weight:600}
.sektor-btn-primary:hover:not(:disabled){background:#0835A0;border-color:#0835A0}
.sektor-composer button:focus-visible,.sektor-composer input:focus-visible,.sektor-composer select:focus-visible,.sektor-composer textarea:focus-visible,.sektor-health button:focus-visible,.sektor-health input:focus-visible{outline:2px solid var(--sk-blue);outline-offset:2px}
.sektor-cards,.sektor-drawer{list-style:none;margin:0 0 12px;padding:0;display:grid;gap:6px}
.sektor-cards li{display:flex;gap:6px;align-items:center;border:1px solid var(--sk-border);border-radius:3px;padding:6px;background:var(--sk-bg)}
.sektor-cards li.active{border-color:var(--sk-blue);background:var(--sk-surface)}
.sektor-card-main{flex:1;text-align:start;border:0!important;background:transparent!important;padding:2px 4px!important}
.sektor-card-actions{display:flex;gap:4px}
.sektor-drawer button{width:100%;text-align:start}
.sektor-muted{color:var(--sk-muted);font-size:12px}
.sektor-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums}
.sektor-error{color:#991B1B;font-size:13px}
.sektor-row{display:grid;grid-template-columns:120px 1fr;gap:8px;align-items:start;margin:6px 0}
.sektor-row label{font-size:12px;color:var(--sk-muted);padding-top:6px;overflow-wrap:anywhere}
.sektor-row-control{display:flex;gap:6px;align-items:flex-start}
.sektor-row-control input:not([type=checkbox]),.sektor-row-control textarea,.sektor-row-control select,.sektor-mission input{flex:1;min-width:0;font:inherit;padding:5px 8px;border-radius:3px;border:1px solid var(--sk-border);background:var(--sk-surface);color:var(--sk-ink)}
.sektor-row-control input[aria-invalid="true"]{border-color:#991B1B}
.sektor-bind{flex:0 0 auto!important;max-width:130px}
.sektor-fieldset{border:1px dashed var(--sk-border);border-radius:3px;margin:8px 0;padding:6px 10px}
.sektor-array-item{border-bottom:1px solid var(--sk-border);padding-bottom:6px}
.sektor-array-actions{display:flex;gap:4px;justify-content:flex-end}
.sektor-tabs,.sektor-mc-tabs,.sektor-filter-bar{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px}
.sektor-badge{display:inline-flex;align-items:center;gap:4px;font-size:11px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;border-radius:2px;padding:2px 7px;border:1px solid var(--sk-border);background:var(--sk-bg);color:var(--sk-ink)}
.sektor-badge.ok{color:#0369A1;border-color:#7DD3FC;background:#F0F9FF}
.sektor-badge.bad{color:#991B1B;border-color:#FCA5A5;background:#FEF2F2}
.sektor-presence-pill{display:inline-flex;align-items:center;gap:5px;font-size:11px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;padding:2px 7px;border-radius:2px;border:1px solid #93C5FD;background:#EFF6FF;color:#0B43C6}
.sektor-presence-dot{width:6px;height:6px;border-radius:999px;background:#0047FF;display:inline-block}
.sektor-stage-scroll{overflow:auto;background:var(--sk-bg);border:1px solid var(--sk-border);border-radius:3px;padding:12px}
.sektor-frame{display:block;margin:0 auto;min-height:520px;border:1px solid var(--sk-border);border-radius:2px;background:#fff;transition:width .2s ease}
@media (prefers-reduced-motion: reduce){.sektor-frame{transition:none}}
@media (max-width: 900px){.sektor-composer{grid-template-columns:1fr}}
.sektor-health{font:14px/1.5 system-ui,-apple-system,sans-serif;display:grid;gap:18px;max-width:1180px;background:var(--sk-bg);padding:16px;border:1px solid var(--sk-border);border-radius:4px}
.sektor-health table{width:100%;border-collapse:collapse;font-size:13px}
.sektor-health th,.sektor-health td{text-align:start;padding:7px 9px;border-bottom:1px solid var(--sk-border);vertical-align:top}
.sektor-health th{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--sk-muted);font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.sektor-health section{border:1px solid var(--sk-border);background:var(--sk-surface);border-radius:4px;padding:16px}
.sektor-health h2{font-size:15px;font-weight:700;letter-spacing:-.01em;margin:0 0 12px}
.sektor-health code{font-size:12px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.sektor-actions{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.sektor-badge.sev-critical{color:#991B1B;border-color:#FCA5A5}.sektor-badge.sev-high{color:#9A3412;border-color:#FDBA74}.sektor-badge.sev-medium{color:#0369A1;border-color:#7DD3FC}.sektor-badge.sev-low{color:#475569}
.sektor-pre{max-height:240px;overflow:auto;font-size:11px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--sk-bg);border:1px solid var(--sk-border);padding:10px;border-radius:3px;margin:6px 0;white-space:pre-wrap}
.sektor-card{border:1px solid var(--sk-border);border-radius:3px;padding:12px;margin-top:10px;background:var(--sk-surface)}
.sektor-inbox-card{border:1px solid var(--sk-border);border-radius:3px;padding:14px;background:var(--sk-surface);display:grid;gap:10px}
.sektor-inbox-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap}
.sektor-diff-chips{display:flex;flex-wrap:wrap;gap:6px}
.sektor-diff-split{position:relative;overflow:hidden;border:1px solid var(--sk-border);border-radius:3px;background:#fff;min-height:460px}
.sektor-diff-layer{position:absolute;inset:0;overflow:auto;background:#fff}
.sektor-diff-side{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.sektor-diff-pane{border:1px solid var(--sk-border);border-radius:3px;background:#fff;overflow:auto;min-height:420px}
.sektor-preset-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;margin-bottom:14px}
.sektor-preset-card{border:1px solid var(--sk-border);border-radius:3px;padding:12px;text-align:start;background:var(--sk-surface);display:grid;gap:6px}
.sektor-health button.sektor-preset-card[aria-pressed="true"]{border-color:var(--sk-blue);box-shadow:inset 0 0 0 1px var(--sk-blue);background:#F8FAFF;color:var(--sk-ink)}
.sektor-swatches{display:flex;gap:4px}
.sektor-swatch{width:18px;height:18px;border-radius:2px;border:1px solid rgba(11,18,32,.18)}
.sektor-token-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px}
.sektor-clip{display:inline-block;max-width:420px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:bottom}
`;
