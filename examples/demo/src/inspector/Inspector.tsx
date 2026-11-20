import { useEffect, useMemo, useRef, useState } from "react";
import type { ProposeRequest } from "@bisque/spec";
import { useBisque } from "@bisque/react";
import { inspector, useInspectorEvents, type InspectorEvent } from "./bus";
import { scanCustody, type CustodyReport } from "./custody";
import { time, ms, clip, custodyLabel, Detail, Json } from "./Detail";
import "./inspector.css";

type Filter = "all" | "conductor" | "intent" | "artifact";

const OPEN_KEY = "bisque.demo.inspector.open";
const readOpen = () => {
  try {
    return localStorage.getItem(OPEN_KEY) === "1";
  } catch {
    return false;
  }
};

/**
 * The dev inspector: a drawer listing everything Bisque did in this tab, with
 * the exact bytes that crossed to the conductor, the host's own re-check of
 * every proposal, and a live custody scan of each request.
 */
export function Inspector({ getRecords }: { getRecords: () => object }) {
  const { manifest } = useBisque();
  const events = useInspectorEvents();
  const [open, setOpen] = useState(readOpen);
  const [tall, setTall] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelected] = useState<number | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(OPEN_KEY, open ? "1" : "0");
    } catch {
      /* private mode: the drawer just starts closed next time */
    }
  }, [open]);

  // Each request is scanned once, against the host data as it was when it was first seen.
  const scanned = useRef(new Map<number, CustodyReport>());
  const custody = useMemo(() => {
    for (const e of events)
      if (e.kind === "conductor" && e.request !== undefined && !scanned.current.has(e.id)) scanned.current.set(e.id, scanCustody(e.request, getRecords(), manifest));
    return scanned.current;
  }, [events, getRecords, manifest]);
  const leaks = events.reduce((n, e) => n + (custody.get(e.id)?.leaked.length ?? 0), 0);

  const shown = events.filter((e) => filter === "all" || e.kind === filter || (filter === "conductor" && e.kind === "token"));
  const current = events.find((e) => e.id === selected) ?? shown.at(-1);

  return (
    <>
      {!open && (
        <button type="button" className={`insp-launcher${leaks ? " bad" : ""}`} onClick={() => setOpen(true)} aria-expanded={false}>
          <span className="insp-dot" aria-hidden />
          Inspector · {events.length}
          <span className="insp-launcher-custody">{custodyLabel(leaks)}</span>
        </button>
      )}
      {open && (
        <section className={`insp${tall ? " tall" : ""}`} aria-label="Bisque inspector">
          <header className="insp-head">
            <strong>Inspector</strong>
            <div className="insp-filters" role="tablist">
              {(["all", "conductor", "intent", "artifact"] as Filter[]).map((f) => (
                <button type="button" key={f} role="tab" aria-selected={filter === f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>
                  {f === "all" ? "All" : f === "conductor" ? "Conductor" : f === "intent" ? "Intents" : "Artifacts"}
                </button>
              ))}
            </div>
            <span className="insp-spacer" />
            <span className={leaks ? "insp-err" : "insp-ok"}>{custodyLabel(leaks)}</span>
            <button
              type="button"
              className="insp-btn"
              onClick={() => {
                inspector.clear();
                setSelected(null);
              }}
            >
              Clear
            </button>
            <button type="button" className="insp-btn" onClick={() => setTall((t) => !t)} aria-label={tall ? "Shrink" : "Expand"}>
              {tall ? "▾" : "▴"}
            </button>
            <button type="button" className="insp-btn" onClick={() => setOpen(false)} aria-label="Close inspector">
              ×
            </button>
          </header>
          <div className="insp-body">
            <ol className="insp-list">
              {shown.length === 0 && <li className="insp-empty">Nothing yet. Requests to the conductor, intents and artifact saves show up here as they happen.</li>}
              {[...shown].reverse().map((e) => (
                <li key={e.id}>
                  <button type="button" className={e.id === current?.id ? "sel" : ""} onClick={() => setSelected(e.id)}>
                    <span className="insp-time">{time(e.at)}</span>
                    <Badge e={e} />
                    <span className="insp-summary">{summary(e)}</span>
                    <Status e={e} custody={custody.get(e.id)} />
                  </button>
                </li>
              ))}
            </ol>
            <div className="insp-detail">
              {current ? <Detail key={current.id} e={current} custody={custody.get(current.id)} /> : <p className="insp-empty">Select an event.</p>}
            </div>
          </div>
        </section>
      )}
    </>
  );
}

function Badge({ e }: { e: InspectorEvent }) {
  const label = e.kind === "conductor" ? (e.path.includes("diagnostics") ? "diag" : e.path.split("/").pop()) : e.kind;
  return <span className={`insp-badge ${e.kind}`}>{label}</span>;
}

function Status({ e, custody }: { e: InspectorEvent; custody?: CustodyReport }) {
  const pending = (e.kind === "conductor" || e.kind === "token") && e.status === null && !e.error;
  const failed =
    ("error" in e && e.error) || ((e.kind === "conductor" || e.kind === "token") && e.status !== null && e.status >= 400) || (e.kind === "intent" && e.status === "failed");
  return (
    <span className="insp-status">
      {custody?.leaked.length ? (
        <span className="insp-warn" title="record values in this request">
          ⚠
        </span>
      ) : null}
      {pending || (e.kind === "intent" && e.status === "running") ? (
        <span className="insp-spin" role="status" aria-label="pending" />
      ) : failed ? (
        <span className="insp-err">✗</span>
      ) : (
        <span className="insp-ok">✓</span>
      )}
      <span className="insp-ms">{ms(e.ms)}</span>
    </span>
  );
}

function summary(e: InspectorEvent): string {
  switch (e.kind) {
    case "token":
      return e.claims ? `session token → ${e.claims.sub} (${e.claims.role})` : "session token";
    case "conductor": {
      const res = e.response as { type?: string } | undefined;
      if (e.path.endsWith("/propose")) return `“${clip((e.request as ProposeRequest | undefined)?.prompt ?? "", 40)}”${res?.type ? ` → ${res.type}` : ""}`;
      if (e.path.includes("diagnostics")) return `rows ${(e.request as { rows?: string })?.rows ?? "?"}${res?.type ? ` → ${res.type}` : ""}`;
      return `${e.method} ${e.path}`;
    }
    case "intent":
      return `${e.intent}${e.artifactId ? ` · ${e.artifactId}` : ""}`;
    case "artifact":
      return `${e.op} ${e.title ? `“${clip(e.title, 32)}”` : e.artifactId}${e.rev ? ` · rev ${e.rev}` : ""}`;
    case "feedback":
      return `${e.rating === "up" ? "👍" : "👎"} ${e.reply} · “${clip(e.prompt, 32)}”`;
  }
}

export { Json };
