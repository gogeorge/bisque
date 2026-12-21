/**
 * Bisque's own chrome, scoped under `.bq-*` and driven by the host's theme
 * tokens (`--bq-accent` etc.), so slots and cards look like the host (I4).
 * Hosts can override any class.
 */
export const STYLES = `
.bq-root{display:contents;--bq-accent-d:var(--bq-accent,#2f6fdb);--bq-surface-d:var(--bq-surface,#fff);--bq-ink-d:var(--bq-ink,#1b1f24);--bq-radius-d:var(--bq-radius,8px);--bq-font-d:var(--bq-font,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif);--bq-muted:color-mix(in srgb,var(--bq-ink-d) 58%,transparent);--bq-border:color-mix(in srgb,var(--bq-ink-d) 14%,transparent);--bq-soft:color-mix(in srgb,var(--bq-ink-d) 5%,transparent)}
.bq-root *{box-sizing:border-box}
.bq-slot,.bq-sheet,.bq-dialog,.bq-toasts{font-family:var(--bq-font-d);color:var(--bq-ink-d)}
.bq-slot{display:flex;flex-direction:column;gap:12px;margin:12px 0}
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
.bq-turbo-host{min-height:24px}
.bq-code{max-height:320px;overflow:auto;margin:0;padding:8px;font:12px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--bq-soft);border-radius:var(--bq-radius-d);white-space:pre}
.bq-toggle{display:inline-flex;align-items:center;gap:2px;font-size:12px;font-weight:600;color:var(--bq-accent-d)}
.bq-table{width:100%;border-collapse:collapse;font-size:13px}
.bq-table th{text-align:left;font-weight:600;color:var(--bq-muted);border-bottom:1px solid var(--bq-border);padding:6px 8px;white-space:nowrap}
.bq-table td{border-bottom:1px solid var(--bq-soft);padding:6px 8px;vertical-align:middle}
.bq-table td.bq-num,.bq-table th.bq-num{text-align:right;font-variant-numeric:tabular-nums}
.bq-table input[type=number],.bq-table input[type=text]{font:inherit;width:84px;padding:3px 6px;border:1px solid var(--bq-border);border-radius:4px;background:var(--bq-surface-d);color:var(--bq-ink-d)}
.bq-scroll{overflow:auto;max-width:100%}
.bq-chart{width:100%;height:auto;display:block;overflow:visible}
.bq-chart text{font-family:var(--bq-font-d);fill:var(--bq-ink-d)}
.bq-chart .bq-axis{fill:var(--bq-muted);font-size:11px}
.bq-clickable{cursor:pointer}
.bq-clickable:hover{opacity:.85}
.bq-kpi{font-size:32px;font-weight:650;font-variant-numeric:tabular-nums;line-height:1.1}
.bq-legend{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:12px;color:var(--bq-muted);margin-top:6px}
.bq-legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:4px;vertical-align:-1px}
.bq-params{display:flex;flex-wrap:wrap;gap:8px 16px;font-size:12px;margin-bottom:8px;color:var(--bq-muted)}
.bq-params input,.bq-params select{font:inherit}
.bq-params input[type=number]{width:9em}
.bq-tone-bad{--bq-tone:var(--bq-bad,#c0392b)}
.bq-tone-warn{--bq-tone:var(--bq-warn,#b7791f)}
.bq-tone-good{--bq-tone:var(--bq-good,#2f855a)}
.bq-kpi.bq-tone-bad,.bq-kpi.bq-tone-warn,.bq-kpi.bq-tone-good,.bq-metric[data-tone] .bq-kpi{color:var(--bq-tone)}
tr.bq-tone-bad td,tr.bq-tone-warn td,tr.bq-tone-good td{background:color-mix(in srgb,var(--bq-tone) 10%,transparent)}
tr.bq-tone-bad td:first-child,tr.bq-tone-warn td:first-child,tr.bq-tone-good td:first-child{box-shadow:inset 3px 0 0 var(--bq-tone)}
.bq-board{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:12px}
.bq-board>.bq-block{grid-column:span 6;min-width:0;border:1px solid var(--bq-border);border-radius:var(--bq-radius-d);padding:10px 12px}
.bq-board>.bq-w-half{grid-column:span 3}
.bq-board>.bq-w-third{grid-column:span 2}
@media (max-width:720px){.bq-board>.bq-w-half,.bq-board>.bq-w-third{grid-column:span 6}}
.bq-block-title{font-size:13px;font-weight:600;margin:0 0 6px}
.bq-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px}
.bq-metric{padding:8px 10px;border-radius:calc(var(--bq-radius-d) - 2px);background:var(--bq-soft)}
.bq-metric .bq-kpi{font-size:22px}
.bq-gaps{grid-column:span 6;font-size:12px;border:1px dashed var(--bq-border);border-radius:var(--bq-radius-d);padding:8px 12px;color:var(--bq-muted)}
.bq-gaps ul{margin:4px 0 0;padding-left:18px}
.bq-overlay{position:fixed;inset:0;background:rgba(15,20,25,.35);z-index:1000;display:flex;align-items:center;justify-content:center;padding:16px}
.bq-dialog{background:var(--bq-surface-d);border-radius:calc(var(--bq-radius-d) + 4px);box-shadow:0 20px 50px rgba(0,0,0,.25);padding:18px 20px;width:min(640px,100%);max-height:90vh;overflow:auto}
.bq-dialog-title{font-size:16px;margin:0 0 8px}
.bq-confirm-list{margin:10px 0}
.bq-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:12px;flex-wrap:wrap}
.bq-toasts{position:fixed;bottom:16px;left:50%;transform:translateX(-50%);z-index:1100;display:flex;flex-direction:column;gap:6px;width:min(520px,calc(100% - 32px))}
.bq-toast{display:flex;align-items:center;gap:8px;background:var(--bq-ink-d);color:var(--bq-surface-d);padding:8px 12px;border-radius:var(--bq-radius-d);font-size:13px;box-shadow:0 6px 18px rgba(0,0,0,.2)}
.bq-toast span{flex:1}
.bq-toast .bq-link{color:color-mix(in srgb,var(--bq-surface-d) 85%,var(--bq-accent-d))}
.bq-sheet{position:fixed;top:0;right:0;bottom:0;width:min(560px,100%);background:var(--bq-surface-d);border-left:1px solid var(--bq-border);box-shadow:-12px 0 40px rgba(0,0,0,.12);z-index:900;display:flex;flex-direction:column}
.bq-sheet-head{display:flex;align-items:center;justify-content:space-between;padding:12px 16px;border-bottom:1px solid var(--bq-border)}
.bq-sheet-head h2{font-size:15px;margin:0}
.bq-sheet-body{flex:1;overflow:auto;padding:12px 16px;display:flex;flex-direction:column;gap:12px}
.bq-sheet-foot{border-top:1px solid var(--bq-border);padding:10px 16px;display:flex;flex-direction:column;gap:6px}
.bq-sheet-foot form{display:flex;gap:8px}
.bq-sheet-foot textarea{flex:1;font:inherit;font-size:14px;padding:8px 10px;border:1px solid var(--bq-border);border-radius:var(--bq-radius-d);resize:none;min-height:44px;background:var(--bq-surface-d);color:var(--bq-ink-d)}
.bq-msg-user{align-self:flex-end;background:var(--bq-soft);padding:8px 12px;border-radius:var(--bq-radius-d);max-width:85%;font-size:14px;white-space:pre-wrap}
.bq-msg-bot{font-size:14px;max-width:95%}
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
@media (max-width:640px){.bq-sheet{width:100%}}
.bq-tabs{display:flex;gap:4px;border-bottom:1px solid var(--bq-border);margin:0 0 10px;flex-wrap:wrap}
.bq-tab{font:inherit;font-size:13px;background:none;border:0;border-bottom:2px solid transparent;padding:6px 10px;cursor:pointer;color:var(--bq-muted)}
.bq-tab-on{color:var(--bq-ink-d);border-bottom-color:var(--bq-accent-d)}
.bq-chip{display:inline-flex;align-items:center;gap:4px;font-size:12px;background:var(--bq-soft);border-radius:999px;padding:2px 4px 2px 10px}
.bq-range{display:inline-flex;align-items:center;gap:4px;border:0;padding:0;margin:0}
.bq-range legend{float:left;margin-right:6px;padding:0}
.bq-gauge-value{text-align:center;margin-top:-28px}
.bq-input{font:inherit;font-size:14px;width:100%;box-sizing:border-box;padding:8px 10px;border-radius:calc(var(--bq-radius-d) - 2px);border:1px solid var(--bq-border);background:var(--bq-surface-d);color:var(--bq-ink-d)}
.bq-plan{margin:8px 0;padding-left:20px}.bq-plan>li{margin:6px 0}.bq-plan ul{margin:2px 0 0;padding-left:16px}
.bq-addon-dialog{width:min(760px,100%);max-height:80vh;display:flex;flex-direction:column}
.bq-addon-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex:none}
.bq-addon-body{overflow:auto;min-height:0;contain:paint}
.bq-palette-overlay{align-items:flex-start;padding-top:12vh}
.bq-palette{width:min(520px,100%);padding:10px}
.bq-palette-list{list-style:none;margin:8px 0 0;padding:0;max-height:50vh;overflow:auto}
.bq-palette-item{all:unset;box-sizing:border-box;display:flex;justify-content:space-between;gap:12px;width:100%;padding:8px 10px;border-radius:calc(var(--bq-radius-d) - 2px);cursor:pointer}
.bq-palette-item.bq-active{background:color-mix(in srgb,var(--bq-accent-d,#2463eb) 12%,transparent)}
.bq-editor{font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;width:100%;box-sizing:border-box;min-height:260px;padding:10px;border-radius:calc(var(--bq-radius-d) - 2px);border:1px solid var(--bq-border);background:var(--bq-surface-d);color:var(--bq-ink-d);tab-size:2;resize:vertical}
@media print{.bq-menu,.bq-params button,[data-bisque-export]{display:none!important}.bq-card{break-inside:avoid}}
`;
