import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MatchResolution } from "@bisque/ir";
import { pickMatch } from "@bisque/ir";
import {
  adjustables, applyAdjustment, describeDraft, diffDrafts, localize, renderDiagnostics, validateDraft,
  type Draft, type ProposeRequest, type ProposeResponse,
} from "@bisque/spec";
import { ArtifactBody } from "./artifact-view";
import type { ComposerTarget } from "./provider";
import { useBisque } from "./provider";
import type { QueryState } from "./run";
import { t } from "./i18n";

type Turn =
  | { kind: "user"; text: string }
  | { kind: "bot"; text: string }
  | { kind: "error"; text: string; problems?: { path: string; message: string }[] }
  | { kind: "ask"; question: string; options: string[] }
  | { kind: "limit"; message: string; nearest?: string }
  | { kind: "proposal"; key: number; proposalId: string; draft: Draft; base?: Draft; status: "open" | "applied" | "discarded"; repaired: boolean; note?: string; adjusted: boolean; diagnosed: boolean };

let keySeq = 0;

/**
 * The composer (Fig. 8): a side sheet in the host's DOM. It sends the
 * prompt, page context and contract hash to the conductor, validates every
 * proposal with the host's own validator, previews it on the user's data in
 * this browser, sends bucketed diagnostics once, and saves only on Apply.
 */
export function Composer({ target, onClose }: { target: ComposerTarget; onClose: () => void }) {
  const b = useBisque();
  const { manifest, locale } = b;
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState(target.prompt ?? "");
  const [busy, setBusy] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const autoSent = useRef(false);
  const diagnosed = useRef(new Set<number>());
  const history = useRef<{ role: "user" | "assistant"; text: string }[]>(target.artifact?.history ?? []);

  const slotId = target.slot ?? target.artifact?.draft.placement.slot;
  const slot = slotId ? manifest.slots[slotId] : undefined;

  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolls to the newest turn whenever one is added.
  useEffect(() => {
    bodyRef.current?.scrollTo?.({ top: bodyRef.current.scrollHeight });
  }, [turns]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && !document.querySelector(".bq-overlay") && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);

  const openProposal = () => [...turns].reverse().find((x): x is Extract<Turn, { kind: "proposal" }> => x.kind === "proposal" && x.status === "open");

  const update = (key: number, f: (p: Extract<Turn, { kind: "proposal" }>) => Extract<Turn, { kind: "proposal" }>) =>
    setTurns((ts) => ts.map((x) => (x.kind === "proposal" && x.key === key ? f(x) : x)));

  /** Host-side checks every proposal passes before the user sees it (P2). */
  const accept = useCallback((r: ProposeResponse, base: Draft | undefined): Turn => {
    if (r.type === "proposal") {
      const v = validateDraft(r.draft, manifest, { role: b.identity().role });
      if (!v.ok || !v.draft) return { kind: "error", text: t(locale, "rejected"), problems: v.problems };
      history.current.push({ role: "assistant", text: `Proposed: ${localize(v.draft.body.title, locale, manifest.defaultLocale)}${r.note ? `. ${r.note}` : ""}` });
      return { kind: "proposal", key: ++keySeq, proposalId: r.proposalId, draft: v.draft, base, status: "open", repaired: r.repaired, note: r.note, adjusted: false, diagnosed: false };
    }
    if (r.type === "ask") {
      history.current.push({ role: "assistant", text: r.question });
      return { kind: "ask", question: r.question, options: r.options };
    }
    if (r.type === "limit") {
      history.current.push({ role: "assistant", text: r.message });
      return { kind: "limit", message: r.message, nearest: r.nearest };
    }
    if (r.type === "answer") {
      history.current.push({ role: "assistant", text: r.text });
      return { kind: "bot", text: r.text };
    }
    return { kind: "error", text: r.message, problems: r.problems };
  }, [manifest, locale, b]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: openProposal reads turns, listed below; update only calls setTurns.
  const send = useCallback(async (prompt: string) => {
    const p = prompt.trim();
    if (!p || busy || !b.conductor) return;
    if (!b.hash) return;
    setText("");
    setBusy(true);
    setTurns((ts) => [...ts, { kind: "user", text: p }]);
    const open = openProposal();
    const current = open?.draft ?? target.artifact?.draft;
    // Only declared context keys leave the page (Table 1b); the conductor rejects others.
    const values = Object.fromEntries(
      Object.entries(target.context).filter(([k, v]) => manifest.context[k] && (v == null || ["string", "number", "boolean"].includes(typeof v))),
    ) as Record<string, string | number | boolean | null>;
    const shared = await b.sharedValues();
    const req: ProposeRequest = {
      prompt: p,
      context: { page: b.page ?? (typeof location !== "undefined" ? location.pathname : undefined), slot: slotId, locale, values },
      contract: { app: manifest.app, version: manifest.version, hash: b.hash },
      history: history.current.slice(-20),
      current,
      sharedValues: Object.keys(shared).length ? shared : undefined,
    };
    history.current.push({ role: "user", text: p });
    try {
      const r = await b.conductor.propose(req);
      if (r.type === "proposal" && open) update(open.key, (x) => ({ ...x, status: "discarded" }));
      setTurns((ts) => [...ts, accept(r, current)]);
    } catch (e) {
      setTurns((ts) => [...ts, { kind: "error", text: e instanceof Error ? e.message : String(e) }]);
    } finally {
      setBusy(false);
    }
  }, [busy, b, target, manifest, locale, slotId, accept, turns]);

  useEffect(() => {
    if (target.prompt && !autoSent.current && b.hash) {
      autoSent.current = true;
      void send(target.prompt);
    }
  }, [target.prompt, b.hash, send]);

  /**
   * The one diagnostics round (issue I1): shape only, bucketed. If the
   * conductor answers with a repaired proposal, it replaces this one.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: update only calls setTurns.
  const diagnose = useCallback(async (p: Extract<Turn, { kind: "proposal" }>, q: QueryState, renderError: boolean) => {
    if (p.diagnosed || diagnosed.current.has(p.key) || !b.conductor || !q.result) return;
    diagnosed.current.add(p.key);
    update(p.key, (x) => ({ ...x, diagnosed: true }));
    const d = renderDiagnostics(p.proposalId, p.draft.body, q.result, { valid: q.validation.ok, renderError });
    try {
      const r = await b.conductor.diagnostics(p.proposalId, d);
      if (r.type === "proposal") {
        const v = validateDraft(r.draft, manifest, { role: b.identity().role });
        if (v.ok && v.draft) update(p.key, (x) => ({ ...x, draft: v.draft!, proposalId: r.proposalId, repaired: true, note: r.note ?? x.note, diagnosed: true }));
      }
    } catch {
      // Diagnostics are best effort; the proposal stands as it is.
    }
  }, [b, manifest]);

  const apply = async (p: Extract<Turn, { kind: "proposal" }>) => {
    try {
      const saved = await b.apply(p.draft, { artifact: target.artifact, history: history.current.slice(-20) });
      update(p.key, (x) => ({ ...x, status: "applied" }));
      const title = localize(p.draft.body.title, locale, manifest.defaultLocale);
      b.toast(`${t(locale, "added")}: ${title}`, () => b.revert(saved));
      onClose();
    } catch (e) {
      setTurns((ts) => [...ts, { kind: "error", text: e instanceof Error ? e.message : String(e) }]);
    }
  };

  const heading = target.artifact
    ? localize(target.artifact.draft.body.title, locale, manifest.defaultLocale)
    : slot?.label ? `${t(locale, "composerTitle")} · ${slot.label}` : t(locale, "composerTitle");

  return (
    <aside className="bq-sheet" role="dialog" aria-label={heading}>
      <div className="bq-sheet-head">
        <h2>{heading}</h2>
        <button type="button" className="bq-link" onClick={onClose} aria-label={t(locale, "close")}>×</button>
      </div>
      <div className="bq-sheet-body" ref={bodyRef}>
        {!turns.length && slot && slot.starters.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            <span className="bq-muted bq-small">{t(locale, "try")}</span>
            {slot.starters.map((s) => <button type="button" key={s} className="bq-chip" onClick={() => send(s)}>{s}</button>)}
          </div>
        )}
        {turns.map((x, i) => {
          switch (x.kind) {
            case "user": return <div key={`t${i}`} className="bq-msg-user">{x.text}</div>;
            case "bot": return <div key={`t${i}`} className="bq-msg-bot">{x.text}</div>;
            case "error":
              return (
                <div key={`t${i}`} className="bq-msg-bot bq-error">
                  {x.text}
                  {x.problems && <ul>{x.problems.slice(0, 5).map((p, j) => <li key={j}>{p.message}</li>)}</ul>}
                </div>
              );
            case "ask":
              return (
                <div key={`t${i}`} className="bq-msg-bot">
                  <p style={{ margin: "0 0 6px" }}>{x.question}</p>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>{x.options.map((o) => <button type="button" key={o} className="bq-chip" onClick={() => send(o)}>{o}</button>)}</div>
                </div>
              );
            case "limit":
              return (
                <div key={`t${i}`} className="bq-msg-bot">
                  <p style={{ margin: "0 0 6px" }}><b>{t(locale, "notAvailable")}.</b> {x.message}</p>
                  {x.nearest && <button type="button" className="bq-chip" onClick={() => send(x.nearest!)}>{t(locale, "nearest")}: {x.nearest}</button>}
                </div>
              );
            case "proposal":
              return (
                <ProposalCard key={`p${x.key}`} p={x} slotContext={target.context}
                  onApply={() => apply(x)}
                  onDiscard={() => update(x.key, (y) => ({ ...y, status: "discarded" }))}
                  onChange={(draft) => update(x.key, (y) => ({ ...y, draft, adjusted: true }))}
                  onQuery={(q, err) => diagnose(x, q, err)}
                />
              );
          }
        })}
        {busy && <div className="bq-msg-bot bq-muted">{t(locale, "thinking")}</div>}
      </div>
      <div className="bq-sheet-foot">
        <form onSubmit={(e) => { e.preventDefault(); void send(text); }}>
          <textarea
            value={text} placeholder={t(locale, "ask")} aria-label={t(locale, "ask")} rows={2} maxLength={4000}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(text); } }}
          />
          <button className="bq-btn bq-primary" type="submit" disabled={busy || !text.trim() || !b.hash}>{t(locale, "send")}</button>
        </form>
        <span className="bq-muted bq-small">{t(locale, "runs")}</span>
      </div>
    </aside>
  );
}

function ProposalCard({ p, slotContext, onApply, onDiscard, onChange, onQuery }: {
  p: Extract<Turn, { kind: "proposal" }>;
  slotContext: Record<string, unknown>;
  onApply: () => void;
  onDiscard: () => void;
  onChange: (d: Draft) => void;
  onQuery: (q: QueryState, renderError: boolean) => void;
}) {
  const b = useBisque();
  const { manifest, locale } = b;
  const [adjusting, setAdjusting] = useState(false);
  const [resolution, setResolution] = useState<MatchResolution[]>([]);
  const renderError = useRef(false);
  const d = useMemo(() => describeDraft(p.draft, manifest, { locale, context: slotContext }), [p.draft, manifest, locale, slotContext]);
  const diff = useMemo(() => (p.base ? diffDrafts(p.base, p.draft, manifest, { locale }) : []), [p.base, p.draft, manifest, locale]);
  const controls = useMemo(() => adjustables(p.draft, manifest), [p.draft, manifest]);
  const open = p.status === "open";
  const valid = validateDraft(p.draft, manifest, { role: b.identity().role }).ok;

  const pick = (r: MatchResolution, value: string) => onChange({ ...p.draft, body: { ...p.draft.body, data: pickMatch(p.draft.body.data, r.field, r.literal, value) } as Draft["body"] });

  return (
    <div className={`bq-proposal${open ? "" : " bq-discarded"}`}>
      <div className="bq-proposal-head">
        <b>{d.title}</b>
        <span className="bq-muted bq-small">{p.status === "applied" ? `${t(locale, "added")} ✓` : p.repaired || p.adjusted ? t(locale, "adjusted") : ""}</span>
      </div>
      <div className="bq-proposal-body">
        {d.lines.map((l, i) => <p key={i}>{l}</p>)}
        {p.note && <p className="bq-muted">{p.note}</p>}
        {diff.length > 0 && <ul className="bq-diff">{diff.map((l) => <li key={l}>{l}</li>)}</ul>}
        {resolution.filter((r) => r.status === "ambiguous").map((r) => (
          <div key={`${r.field}|${r.literal}`}>
            <span className="bq-small">{t(locale, "which")} “{r.literal}”: </span>
            {r.values.map((v) => <button type="button" key={v} className="bq-chip" disabled={!open} onClick={() => pick(r, v)}>{v}</button>)}
          </div>
        ))}
        {resolution.filter((r) => r.status === "unmatched").map((r) => <p key={`${r.field}|${r.literal}`} className="bq-error">{t(locale, "noMatch")} “{r.literal}”.</p>)}
        {open && (
          <div className="bq-preview">
            <div className="bq-muted bq-small" style={{ marginBottom: 6 }}>{t(locale, "livePreview")}</div>
            <ArtifactBody
              draft={p.draft} artifactId={null} context={slotContext}
              onRenderError={() => (renderError.current = true)}
              onQuery={(q) => { setResolution(q.result?.resolution ?? []); onQuery(q, renderError.current); }}
            />
          </div>
        )}
        <dl className="bq-meta">
          <dt>{t(locale, "reads")}</dt><dd>{d.reads.join(", ")}</dd>
          <dt>{t(locale, "changes")}</dt><dd>{d.changes.length ? d.changes.join("; ") : t(locale, "nothing")}</dd>
          <dt>{t(locale, "placed")}</dt><dd>{d.placed} · {t(locale, "forYou")}</dd>
        </dl>
        {open && adjusting && (
          <div className="bq-adjust">
            {controls.map((c) => (
              // biome-ignore lint/a11y/noLabelWithoutControl: the control is inside, one of the two branches below.
              <label key={c.id} style={{ display: "contents" }}>
                <span>{c.label}</span>
                {c.type === "number" ? (
                  <input type="number" min={c.min} max={c.max} step={c.step ?? 1} value={c.value} onChange={(e) => e.target.value && onChange(applyAdjustment(p.draft, c.id, Number(e.target.value)))} />
                ) : (
                  <select value={c.value} onChange={(e) => onChange(applyAdjustment(p.draft, c.id, e.target.value))}>
                    {c.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                )}
              </label>
            ))}
          </div>
        )}
        {open && (
          <div className="bq-actions" style={{ marginTop: 4 }}>
            <button type="button" className="bq-btn" onClick={onDiscard}>{t(locale, "discard")}</button>
            <button type="button" className="bq-btn" onClick={() => setAdjusting((a) => !a)} aria-expanded={adjusting}>{t(locale, "adjust")}</button>
            <button type="button" className="bq-btn bq-primary" onClick={onApply} disabled={!valid}>{t(locale, "apply")}</button>
          </div>
        )}
      </div>
    </div>
  );
}

