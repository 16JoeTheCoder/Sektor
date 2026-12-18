/** Scoped admin styles (prefixed `sektor-`), shipped only in the admin bundle. */
export const ADMIN_CSS = `
.sektor-composer{display:grid;grid-template-columns:minmax(300px,380px) 1fr;gap:16px;font:14px/1.45 system-ui,sans-serif;color:inherit}
.sektor-panel,.sektor-stage{border:1px solid color-mix(in srgb,currentColor 18%,transparent);border-radius:10px;padding:12px;min-width:0}
.sektor-head{display:flex;gap:8px;align-items:center;justify-content:space-between;flex-wrap:wrap;margin-bottom:10px}
.sektor-composer button{font:inherit;border:1px solid color-mix(in srgb,currentColor 25%,transparent);background:transparent;color:inherit;border-radius:6px;padding:4px 8px;cursor:pointer}
.sektor-composer button[aria-pressed="true"],.sektor-composer button[aria-selected="true"]{background:color-mix(in srgb,currentColor 14%,transparent)}
.sektor-composer button:focus-visible,.sektor-composer input:focus-visible,.sektor-composer select:focus-visible,.sektor-composer textarea:focus-visible{outline:2px solid #2563eb;outline-offset:2px}
.sektor-cards,.sektor-drawer{list-style:none;margin:0 0 12px;padding:0;display:grid;gap:6px}
.sektor-cards li{display:flex;gap:6px;align-items:center;border:1px solid color-mix(in srgb,currentColor 15%,transparent);border-radius:8px;padding:6px}
.sektor-cards li.active{border-color:#2563eb}
.sektor-card-main{flex:1;text-align:start;border:0!important}
.sektor-card-actions{display:flex;gap:4px}
.sektor-drawer button{width:100%;text-align:start}
.sektor-muted{opacity:.7;font-size:12px}
.sektor-error{color:#b91c1c}
.sektor-row{display:grid;grid-template-columns:120px 1fr;gap:8px;align-items:start;margin:6px 0}
.sektor-row label{font-size:12px;opacity:.85;padding-top:6px;overflow-wrap:anywhere}
.sektor-row-control{display:flex;gap:6px;align-items:flex-start}
.sektor-row-control input:not([type=checkbox]),.sektor-row-control textarea,.sektor-row-control select{flex:1;min-width:0;font:inherit;padding:5px 7px;border-radius:6px;border:1px solid color-mix(in srgb,currentColor 25%,transparent);background:transparent;color:inherit}
.sektor-row-control input[aria-invalid="true"]{border-color:#b91c1c}
.sektor-bind{flex:0 0 auto!important;max-width:130px}
.sektor-fieldset{border:1px dashed color-mix(in srgb,currentColor 20%,transparent);border-radius:8px;margin:8px 0;padding:6px 10px}
.sektor-array-item{border-bottom:1px solid color-mix(in srgb,currentColor 10%,transparent);padding-bottom:6px}
.sektor-array-actions{display:flex;gap:4px;justify-content:flex-end}
.sektor-tabs{display:flex;gap:6px;margin-bottom:8px}
.sektor-badge{font-size:12px;border-radius:999px;padding:2px 10px;border:1px solid currentColor}
.sektor-badge.ok{color:#15803d}.sektor-badge.bad{color:#b45309}
.sektor-stage-scroll{overflow:auto;background:color-mix(in srgb,currentColor 6%,transparent);border-radius:8px;padding:12px}
.sektor-frame{display:block;margin:0 auto;min-height:520px;border:0;border-radius:6px;background:#fff;transition:width .2s ease}
@media (prefers-reduced-motion: reduce){.sektor-frame{transition:none}}
@media (max-width: 900px){.sektor-composer{grid-template-columns:1fr}}
.sektor-health{font:14px/1.5 system-ui,sans-serif;display:grid;gap:20px;max-width:1100px}
.sektor-health table{width:100%;border-collapse:collapse;font-size:13px}
.sektor-health th,.sektor-health td{text-align:start;padding:6px 8px;border-bottom:1px solid color-mix(in srgb,currentColor 12%,transparent);vertical-align:top}
.sektor-health section{border:1px solid color-mix(in srgb,currentColor 15%,transparent);border-radius:10px;padding:14px}
.sektor-health h2{font-size:16px;margin:0 0 10px}
.sektor-health button{font:inherit;border:1px solid color-mix(in srgb,currentColor 25%,transparent);background:transparent;color:inherit;border-radius:6px;padding:4px 10px;cursor:pointer}
.sektor-health code{font-size:12px}
.sektor-mc-tabs{display:flex;flex-wrap:wrap;gap:6px}
.sektor-mc-tabs button[aria-selected="true"]{background:color-mix(in srgb,currentColor 14%,transparent);font-weight:600}
.sektor-actions{display:flex;flex-wrap:wrap;gap:4px;align-items:center}
.sektor-badge.sev-critical{color:#b91c1c}.sektor-badge.sev-high{color:#c2410c}.sektor-badge.sev-medium{color:#a16207}.sektor-badge.sev-low{color:#4d7c0f}
.sektor-pre{max-height:220px;overflow:auto;font-size:11px;margin:4px 0;white-space:pre-wrap}
.sektor-card{border-top:1px solid color-mix(in srgb,currentColor 12%,transparent);padding-top:8px;margin-top:8px}
.sektor-clip{display:inline-block;max-width:420px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:bottom}
.sektor-mission input{font:inherit;padding:3px 6px;border-radius:6px;border:1px solid color-mix(in srgb,currentColor 25%,transparent);background:transparent;color:inherit}
`;
