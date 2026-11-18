/**
 * Bisque's own chrome, scoped under `.bq-*` and driven by the host's theme
 * tokens (`--bq-accent` etc.), so slots and cards look like the host (I4).
 * Hosts can override any class.
 */
export const STYLES = `
.bq-root{display:contents;--bq-accent-d:var(--bq-accent,#2f6fdb);--bq-surface-d:var(--bq-surface,#fff);--bq-ink-d:var(--bq-ink,#1b1f24);--bq-radius-d:var(--bq-radius,8px);--bq-font-d:var(--bq-font,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif);--bq-muted:color-mix(in srgb,var(--bq-ink-d) 58%,transparent);--bq-border:color-mix(in srgb,var(--bq-ink-d) 14%,transparent);--bq-soft:color-mix(in srgb,var(--bq-ink-d) 5%,transparent)}
.bq-root *{box-sizing:border-box}
.bq-slot,.bq-sheet,.bq-dialog,.bq-toasts{font-family:var(--bq-font-d);color:var(--bq-ink-d)}
.bq-slot{display:flex;flex-wrap:wrap;gap:12px;margin:12px 0}
.bq-slot>*{flex:1 1 100%;min-width:0}
.bq-slot>.bq-narrow{flex:1 1 calc(50% - 6px)}
.bq-collapsed .bq-card-head{margin-bottom:0}
@media (max-width:640px){.bq-slot>.bq-narrow{flex-basis:100%}}
.bq-empty{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;padding:12px 14px;border:1px dashed var(--bq-border);border-radius:var(--bq-radius-d);color:var(--bq-muted);font-size:13px}
.bq-card{background:var(--bq-surface-d);border:1px solid var(--bq-border);border-radius:var(--bq-radius-d);padding:12px 14px;min-width:0}
.bq-card-head{display:flex;align-items:center;gap:8px;justify-content:space-between;margin-bottom:8px}
.bq-card-title{font-weight:600;font-size:14px;margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bq-card-foot{margin-top:8px;font-size:12px;color:var(--bq-muted)}
.bq-muted{color:var(--bq-muted)}
.bq-small{font-size:12px}
.bq-btn{font:inherit;font-size:13px;padding:6px 12px;border-radius:calc(var(--bq-radius-d) - 2px);border:1px solid var(--bq-border);background:var(--bq-surface-d);color:var(--bq-ink-d);cursor:pointer}
.bq-btn:hover{background:var(--bq-soft)}
.bq-btn:disabled{opacity:.5;cursor:default}
.bq-primary{background:var(--bq-accent-d);border-color:var(--bq-accent-d);color:#fff}
.bq-primary:hover{background:color-mix(in srgb,var(--bq-accent-d) 88%,#000)}
.bq-link{font:inherit;font-size:13px;background:none;border:0;padding:2px 4px;color:var(--bq-accent-d);cursor:pointer}
.bq-chip{font:inherit;font-size:12px;padding:4px 10px;border-radius:999px;border:1px solid var(--bq-border);background:var(--bq-surface-d);color:var(--bq-ink-d);cursor:pointer}
.bq-chip:hover{border-color:var(--bq-accent-d);color:var(--bq-accent-d)}
.bq-menu{position:relative}
.bq-menu-list{position:absolute;right:0;top:100%;z-index:20;min-width:190px;background:var(--bq-surface-d);border:1px solid var(--bq-border);border-radius:var(--bq-radius-d);box-shadow:0 8px 24px rgba(0,0,0,.12);padding:4px;display:flex;flex-direction:column}
.bq-menu-list button{text-align:left;font:inherit;font-size:13px;background:none;border:0;padding:6px 10px;border-radius:4px;color:var(--bq-ink-d);cursor:pointer}
.bq-menu-list button:hover{background:var(--bq-soft)}
.bq-badge{font-size:11px;padding:1px 6px;border-radius:999px;background:var(--bq-soft);color:var(--bq-muted);white-space:nowrap}
.bq-warn{border-color:#d9a400;background:color-mix(in srgb,#d9a400 8%,var(--bq-surface-d))}
.bq-error{color:#b42318;font-size:13px}
.bq-table{width:100%;border-collapse:collapse;font-size:13px}
.bq-table th{text-align:left;font-weight:600;color:var(--bq-muted);border-bottom:1px solid var(--bq-border);padding:6px 8px;white-space:nowrap}
.bq-table td{border-bottom:1px solid var(--bq-soft);padding:6px 8px;vertical-align:middle}
.bq-table td.bq-num,.bq-table th.bq-num{text-align:right;font-variant-numeric:tabular-nums}
.bq-table input[type=number],.bq-table input[type=text]{font:inherit;width:84px;padding:3px 6px;border:1px solid var(--bq-border);border-radius:4px;background:var(--bq-surface-d);color:var(--bq-ink-d)}
.bq-scroll{overflow:auto;max-width:100%}
.bq-chart{width:100%;max-width:820px;margin-inline:auto;height:auto;display:block;overflow:visible}
.bq-chart text{font-family:var(--bq-font-d);fill:var(--bq-ink-d)}
.bq-chart .bq-axis{fill:var(--bq-muted);font-size:11px}
.bq-clickable{cursor:pointer}
.bq-clickable:hover{opacity:.85}
.bq-kpi{font-size:32px;font-weight:650;font-variant-numeric:tabular-nums;line-height:1.1}
.bq-legend{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:12px;color:var(--bq-muted);margin-top:6px}
.bq-legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:4px;vertical-align:-1px}
.bq-params{display:flex;flex-wrap:wrap;gap:8px 16px;font-size:12px;margin-bottom:8px;color:var(--bq-muted)}
.bq-params input,.bq-params select{font:inherit}
.bq-overlay{position:fixed;inset:0;background:rgba(15,20,25,.35);z-index:1000;display:flex;align-items:center;justify-content:center;padding:16px}
.bq-dialog{background:var(--bq-surface-d);border-radius:calc(var(--bq-radius-d) + 4px);box-shadow:0 20px 50px rgba(0,0,0,.25);padding:18px 20px;width:min(640px,100%);max-height:90vh;overflow:auto}
.bq-dialog-title{font-size:16px;margin:0 0 8px}
.bq-confirm-list{margin:10px 0;overflow-x:auto}
.bq-confirm-list th,.bq-confirm-list td:not(:first-child){white-space:nowrap}
.bq-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:12px;flex-wrap:wrap}
.bq-toasts{position:fixed;bottom:16px;left:50%;transform:translateX(-50%);z-index:1100;display:flex;flex-direction:column;gap:6px;width:min(520px,calc(100% - 32px))}
.bq-toast{display:flex;align-items:center;gap:8px;background:var(--bq-ink-d);color:var(--bq-surface-d);padding:8px 12px;border-radius:var(--bq-radius-d);font-size:13px;box-shadow:0 6px 18px rgba(0,0,0,.2)}
.bq-toast span{flex:1}
.bq-toast .bq-link{color:color-mix(in srgb,var(--bq-surface-d) 85%,var(--bq-accent-d))}
.bq-sheet{position:fixed;top:0;right:0;bottom:0;width:min(560px,100%);animation:bq-in .18s ease-out;background:var(--bq-surface-d);border-left:1px solid var(--bq-border);box-shadow:-12px 0 40px rgba(0,0,0,.12);z-index:900;display:flex;flex-direction:column}
.bq-sheet-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 16px;border-bottom:1px solid var(--bq-border)}
.bq-sheet-head h2{font-size:15px;margin:0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bq-sheet-main{flex:1;min-height:0;position:relative;display:flex;flex-direction:column}
.bq-sheet-body{flex:1;min-height:0;overflow:auto;padding:12px 16px;display:flex;flex-direction:column;gap:12px}
.bq-sheet-foot{border-top:1px solid var(--bq-border);padding:10px 16px;display:flex;flex-direction:column;gap:6px}
.bq-sheet-foot form{display:flex;gap:8px;align-items:flex-end}
.bq-sheet-foot textarea{flex:1;font:inherit;font-size:14px;line-height:1.4;padding:9px 12px;border:1px solid var(--bq-border);border-radius:calc(var(--bq-radius-d) + 4px);resize:none;min-height:40px;max-height:180px;overflow-y:auto;background:var(--bq-surface-d);color:var(--bq-ink-d)}
.bq-sheet-foot textarea:focus{outline:2px solid color-mix(in srgb,var(--bq-accent-d) 45%,transparent);outline-offset:1px;border-color:var(--bq-accent-d)}
.bq-sheet-foot .bq-btn{height:40px;padding:0 16px;border-radius:calc(var(--bq-radius-d) + 4px)}
.bq-msg-user{background:color-mix(in srgb,var(--bq-accent-d) 10%,var(--bq-surface-d));padding:8px 12px;border-radius:calc(var(--bq-radius-d) + 6px) calc(var(--bq-radius-d) + 6px) 4px calc(var(--bq-radius-d) + 6px);max-width:85%;font-size:14px;white-space:pre-wrap;overflow-wrap:anywhere}
.bq-msg-bot{font-size:14px;line-height:1.5;max-width:95%;overflow-wrap:anywhere}
.bq-proposal{border:1px solid var(--bq-border);border-radius:var(--bq-radius-d);overflow:hidden}
.bq-proposal-head{display:flex;justify-content:space-between;gap:8px;align-items:baseline;padding:10px 12px;border-bottom:1px solid var(--bq-soft)}
.bq-proposal-body{padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:13px}
.bq-proposal-body p{margin:0}
.bq-preview{border:1px dashed var(--bq-border);border-radius:var(--bq-radius-d);padding:8px;background:color-mix(in srgb,var(--bq-surface-d) 96%,var(--bq-ink-d));max-height:min(420px,55vh);overflow:auto}
.bq-meta{display:grid;grid-template-columns:auto 1fr;gap:2px 10px;font-size:12px}
.bq-meta dt{color:var(--bq-muted)}
.bq-meta dd{margin:0}
.bq-diff{margin:0;padding-left:16px;font-size:12px}
.bq-adjust{display:grid;grid-template-columns:auto 1fr;gap:6px 10px;align-items:center;font-size:12px;padding:8px;background:var(--bq-soft);border-radius:var(--bq-radius-d)}
.bq-adjust input,.bq-adjust select{font:inherit;font-size:12px}
.bq-discarded{opacity:.55}
.bq-swatch{display:inline-block;width:10px;height:10px;border-radius:2px;vertical-align:middle;margin-right:4px}
.bq-pie{display:flex;flex-wrap:wrap;gap:12px 20px;align-items:center}
.bq-pie svg{flex:0 0 auto;max-width:200px;height:auto}
.bq-pie-legend{list-style:none;margin:0;padding:0;font-size:12px;display:grid;grid-template-columns:auto minmax(0,auto) auto auto;justify-content:start;gap:3px 12px;align-items:center;min-width:0;flex:0 1 auto}
.bq-pie-legend li{display:contents}
.bq-pie-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bq-pie-total{font-size:18px;font-weight:650}
.bq-heat td{min-width:44px;font-size:12px}
.bq-heat-strong{color:var(--bq-surface-d);font-weight:600}
.bq-heat th[scope=row]{font-weight:500;color:var(--bq-ink-d);white-space:nowrap}
.bq-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:12px}
.bq-stat{padding:6px 2px;min-width:0}
.bq-stat .bq-kpi{font-size:26px}
.bq-tone-good{background:color-mix(in srgb,#1e7a46 12%,transparent)}
.bq-tone-bad{background:color-mix(in srgb,#c0392b 12%,transparent);color:#9f2a1e}
.bq-tone-warn{background:color-mix(in srgb,#d9a400 16%,transparent)}
.bq-has-bar{position:relative}
.bq-cellbar{position:absolute;left:0;top:20%;bottom:20%;background:color-mix(in srgb,var(--bq-accent-d) 18%,transparent);border-radius:2px;pointer-events:none}
.bq-cell{position:relative}
.bq-total td{font-weight:650;border-top:1px solid var(--bq-border);border-bottom:0}
.bq-target line{stroke:var(--bq-ink-d);stroke-width:1.5;stroke-dasharray:5 4;opacity:.7}
.bq-progress{display:flex;flex-direction:column;gap:3px;margin-top:6px;max-width:260px}
.bq-progress-track{height:6px;border-radius:3px;background:var(--bq-soft);overflow:hidden}
.bq-progress-fill{height:100%;background:var(--bq-accent-d);border-radius:3px}
.bq-progress-fill.bq-done{background:#1e7a46}
.bq-history{margin-top:10px;border-top:1px solid var(--bq-border);padding-top:8px;font-size:13px}
.bq-history-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:4px}
.bq-history ol{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px;max-height:260px;overflow:auto}
.bq-history li{display:grid;grid-template-columns:1fr auto;gap:2px 10px;align-items:center}
.bq-history li .bq-muted{grid-column:1}
.bq-history li .bq-btn{grid-column:2;grid-row:1 / span 2}
.bq-settings{border-bottom:1px solid var(--bq-border);padding:10px 16px;display:flex;flex-direction:column;gap:8px;font-size:13px;max-height:45vh;overflow:auto;background:var(--bq-soft)}
.bq-settings>.bq-btn,.bq-settings .bq-actions .bq-btn{align-self:flex-start}
.bq-settings-head{display:flex;justify-content:space-between;align-items:center}
.bq-settings-field{display:flex;flex-direction:column;gap:4px}
.bq-settings-field textarea,.bq-term input{font:inherit;font-size:13px;padding:6px 8px;border:1px solid var(--bq-border);border-radius:6px;background:var(--bq-surface-d);color:var(--bq-ink-d);resize:vertical}
.bq-settings-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px}
.bq-settings-list li{display:flex;justify-content:space-between;gap:8px;align-items:center}
.bq-term{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,2fr) auto;gap:6px;align-items:center}
.bq-subscribe{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;margin-top:8px;padding-top:8px;border-top:1px solid var(--bq-border);font-size:13px}
.bq-subscribe label{display:flex;gap:6px;align-items:center}
.bq-subscribe select{font:inherit}
.bq-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px 12px;font-size:13px}
.bq-form-field{display:flex;flex-direction:column;gap:3px}
.bq-form-field input,.bq-form-field select{font:inherit;padding:5px 8px;border:1px solid var(--bq-border);border-radius:6px;background:var(--bq-surface-d);color:var(--bq-ink-d)}
.bq-form .bq-actions{grid-column:1/-1}
.bq-caption{margin:2px 0 8px;font-size:13px;color:var(--bq-muted);white-space:pre-wrap;overflow-wrap:anywhere}
.bq-sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.bq-rename{display:flex;gap:6px;align-items:center;flex:1;min-width:0}
.bq-rename input{font:inherit;font-size:14px;flex:1;min-width:0;padding:3px 6px;border:1px solid var(--bq-border);border-radius:4px;background:var(--bq-surface-d);color:var(--bq-ink-d)}
.bq-head-actions{display:flex;align-items:center;gap:4px;flex-shrink:0;white-space:nowrap}
.bq-close{font-size:20px;line-height:1;padding:0 6px}
.bq-turn{display:flex;flex-direction:column;gap:4px;min-width:0}
.bq-turn-user{align-items:flex-end}
.bq-msg-actions{display:flex;align-items:center;gap:6px;min-height:18px;opacity:.7}
.bq-turn:hover .bq-msg-actions,.bq-msg-actions:focus-within{opacity:1}
.bq-stopped{opacity:.6}
.bq-small{font-size:12px}
.bq-small-btn{font-size:12px;padding:3px 10px;margin-top:6px}
.bq-chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.bq-chip:disabled{opacity:.5;cursor:default}
.bq-welcome{display:flex;flex-direction:column;gap:10px;padding:8px 2px}
.bq-welcome-lede{margin:0;font-size:15px}
.bq-welcome-can{margin:0;padding-left:18px;font-size:13px;color:var(--bq-muted);display:flex;flex-direction:column;gap:3px}
.bq-rich p{margin:0 0 8px}.bq-rich p:last-child{margin-bottom:0}
.bq-rich ul,.bq-rich ol{margin:0 0 8px;padding-left:20px}
.bq-rich code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;background:var(--bq-soft);padding:1px 4px;border-radius:4px}
.bq-feedback{display:inline-flex;align-items:center;gap:2px}
.bq-icon{font:inherit;font-size:13px;line-height:1;background:none;border:1px solid transparent;border-radius:6px;padding:3px 5px;cursor:pointer;filter:grayscale(1);opacity:.7}
.bq-icon:hover:not(:disabled),.bq-icon.bq-on{filter:none;opacity:1;border-color:var(--bq-border)}
.bq-icon:disabled{cursor:default}
.bq-typing{display:flex;align-items:center;gap:8px}
.bq-dots{display:inline-flex;gap:3px}
.bq-dots i{width:6px;height:6px;border-radius:50%;background:var(--bq-muted);animation:bq-dot 1.2s infinite ease-in-out}
.bq-dots i:nth-child(2){animation-delay:.15s}.bq-dots i:nth-child(3){animation-delay:.3s}
.bq-jump{position:absolute;left:50%;transform:translateX(-50%);bottom:12px;font:inherit;font-size:12px;padding:4px 12px;border-radius:999px;border:1px solid var(--bq-border);background:var(--bq-surface-d);color:var(--bq-ink-d);box-shadow:0 4px 14px rgba(0,0,0,.12);cursor:pointer}
.bq-foot-row{display:flex;justify-content:space-between;gap:8px;align-items:baseline}
.bq-error-text{color:#c0392b}
.bq-good{color:#1e7a46}
.bq-bad{color:#c0392b}
.bq-delta{margin-top:2px;font-variant-numeric:tabular-nums}
.bq-templates{display:flex;flex-direction:column;gap:8px;padding:10px;border:1px dashed var(--bq-border);border-radius:var(--bq-radius-d)}
.bq-templates h4{margin:4px 0 0;font-size:13px}
.bq-templates ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.bq-tpl{display:flex;flex-direction:column;gap:4px;padding:8px;background:var(--bq-soft);border-radius:var(--bq-radius-d);min-width:0}
.bq-tpl p{margin:0}
.bq-tpl-head{display:flex;flex-wrap:wrap;gap:4px 10px;align-items:baseline}
.bq-tpl-preview{border-top:1px solid var(--bq-border);padding-top:6px;min-width:0;overflow:auto}
.bq-tpl-publish{display:flex;flex-direction:column;gap:6px;padding:8px;background:var(--bq-soft);border-radius:var(--bq-radius-d)}
.bq-tpl-publish p,.bq-tpl-disclosure p{margin:0}
.bq-tpl-publish label{display:flex;flex-direction:column;gap:2px}
.bq-checks{font-size:12px;margin:6px 0;padding:6px 8px;border-left:3px solid #d9a400;background:color-mix(in srgb,#d9a400 8%,transparent)}
.bq-checks ul{margin:2px 0 0;padding-left:16px}
.bq-row{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center}
.bq-disclosure summary{cursor:pointer;font-size:12px;color:var(--bq-muted)}
.bq-disclosure ul{margin:6px 0 0;padding-left:18px;display:flex;flex-direction:column;gap:2px;max-height:30vh;overflow:auto}
.bq-disclosure p{margin:6px 0 0}
@keyframes bq-dot{0%,80%,100%{transform:translateY(0);opacity:.4}40%{transform:translateY(-3px);opacity:1}}
@keyframes bq-in{from{transform:translateX(16px);opacity:0}to{transform:none;opacity:1}}
.bq-compact .bq-slot{gap:8px;margin:8px 0}
.bq-compact .bq-card{padding:8px 10px}
.bq-compact .bq-table td,.bq-compact .bq-table th{padding:3px 6px}
.bq-large .bq-slot,.bq-large .bq-sheet,.bq-large .bq-dialog,.bq-large .bq-toasts{zoom:1.15}
.bq-calm *,.bq-calm *::before,.bq-calm *::after{animation:none!important;transition:none!important}
.bq-customize{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px;font-size:13px}
.bq-customize li{display:grid;grid-template-columns:auto minmax(0,1fr) auto auto;gap:6px;align-items:center}
.bq-customize-name{font:inherit;padding:3px 6px;border:1px solid var(--bq-border);border-radius:4px;background:var(--bq-surface-d);color:var(--bq-ink-d)}
.bq-display{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:6px 12px;font-size:13px}
.bq-display label{display:flex;flex-direction:column;gap:2px}
.bq-display select{font:inherit}
@media (prefers-reduced-motion:reduce){.bq-sheet,.bq-dots i{animation:none}}
@media (max-width:640px){.bq-sheet{width:100%}}
`;
