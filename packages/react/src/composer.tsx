import { own } from "@bisque/core";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  localize,
  mergeTheme,
  renderDiagnostics,
  validateAutomation,
  validateDraft,
  validateThemeTokens,
  type Draft,
  type ProposeRequest,
  type ProposeResponse,
} from "@bisque/spec";
import { AutomationCard, type AutomationTurn } from "./automation-view";
import type { ComposerTarget } from "./provider";
import { useBisque } from "./provider";
import type { QueryState } from "./run";
import { t } from "./i18n";
import type { ProposalTurn, ThemeTurn, Turn } from "./composer-turns";
import { ProposalCard } from "./proposal-card";
import { ThemeCard } from "./theme-card";

let keySeq = 0;

/** The protocol takes 20 turns of at most 4000 characters; a long model answer must not fail every later request. */
const recentHistory = (h: { role: "user" | "assistant"; text: string }[]) => h.slice(-20).map((x) => (x.text.length > 4000 ? { ...x, text: `${x.text.slice(0, 3999)}…` } : x));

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
  const slot = slotId ? own(manifest.slots, slotId) : undefined;

  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolls to the newest turn whenever one is added.
  useEffect(() => {
    bodyRef.current?.scrollTo?.({ top: bodyRef.current.scrollHeight });
  }, [turns]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && !document.querySelector(".bq-overlay") && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);

  const openProposal = () => [...turns].reverse().find((x): x is ProposalTurn => x.kind === "proposal" && x.status === "open");

  const update = (key: number, f: (p: ProposalTurn) => ProposalTurn) => setTurns((ts) => ts.map((x) => (x.kind === "proposal" && x.key === key ? f(x) : x)));
  const updateTheme = (key: number, f: (p: ThemeTurn) => ThemeTurn) => setTurns((ts) => ts.map((x) => (x.kind === "theme" && x.key === key ? f(x) : x)));
  const updateAutomation = (key: number, f: (p: AutomationTurn) => AutomationTurn) => setTurns((ts) => ts.map((x) => (x.kind === "automation" && x.key === key ? f(x) : x)));
  const openAutomation = () => [...turns].reverse().find((x): x is AutomationTurn => x.kind === "automation" && x.status === "open");

  // A theme preview never outlives the composer.
  const preview = b.previewTheme;
  useEffect(() => () => preview(null), [preview]);

  /** Host-side checks every proposal passes before the user sees it (P2). */
  const accept = useCallback(
    (r: ProposeResponse, base: Draft | undefined): Turn => {
      if (r.type === "proposal") {
        const v = validateDraft(r.draft, manifest, { role: b.identity().role });
        if (!v.ok || !v.draft) return { kind: "error", text: t(locale, "rejected"), problems: v.problems };
        history.current.push({ role: "assistant", text: `Proposed: ${localize(v.draft.body.title, locale, manifest.defaultLocale)}${r.note ? `. ${r.note}` : ""}` });
        return {
          kind: "proposal",
          key: ++keySeq,
          proposalId: r.proposalId,
          draft: v.draft,
          base,
          status: "open",
          repaired: r.repaired,
          note: r.note,
          adjusted: false,
          diagnosed: false,
        };
      }
      if (r.type === "theme") {
        // Host validation again (P2): the conductor's check is not the authority.
        const v = validateThemeTokens(r.tokens, manifest, { role: b.identity().role });
        if (!v.ok || !b.canTheme) return { kind: "error", text: t(locale, "rejected"), problems: v.problems };
        history.current.push({
          role: "assistant",
          text: `Proposed theme: ${Object.entries(v.tokens)
            .map(([k, x]) => `${k}=${x}`)
            .join(", ")}${r.note ? `. ${r.note}` : ""}`,
        });
        return { kind: "theme", key: ++keySeq, tokens: v.tokens, base: { ...b.theme }, status: "open", repaired: r.repaired, note: r.note, adjusted: false };
      }
      if (r.type === "automation") {
        // Host validation again (P2), with the user's own role.
        const v = validateAutomation(r.automation, manifest, { role: b.identity().role });
        if (!v.ok || !v.automation || !b.canAutomate) return { kind: "error", text: t(locale, "rejected"), problems: v.problems };
        history.current.push({ role: "assistant", text: `Proposed automation: ${localize(v.automation.title, locale, manifest.defaultLocale)}${r.note ? `. ${r.note}` : ""}` });
        return { kind: "automation", key: ++keySeq, automation: v.automation, replaces: target.automation?.id, status: "open", repaired: r.repaired, note: r.note };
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
    },
    [manifest, locale, b, target.automation],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: openProposal reads turns, listed below; update only calls setTurns.
  const send = useCallback(
    async (prompt: string) => {
      const p = prompt.trim();
      if (!p || busy || !b.conductor) return;
      if (!b.hash) return;
      setText("");
      setBusy(true);
      setTurns((ts) => [...ts, { kind: "user", text: p }]);
      const open = openProposal();
      const openAuto = openAutomation();
      const currentAutomation = openAuto?.automation ?? target.automation?.automation;
      const current = currentAutomation && !open ? undefined : (open?.draft ?? target.artifact?.draft);
      // Only declared context keys leave the page (Table 1b); the conductor rejects others.
      const values = Object.fromEntries(
        Object.entries(target.context).filter(([k, v]) => own(manifest.context, k) && (v == null || ["string", "number", "boolean"].includes(typeof v))),
      ) as Record<string, string | number | boolean | null>;
      const shared = await b.sharedValues();
      const req: ProposeRequest = {
        prompt: p,
        context: { page: b.page ?? (typeof location !== "undefined" ? location.pathname : undefined), slot: slotId, locale, values },
        contract: { app: manifest.app, version: manifest.version, hash: b.hash },
        history: recentHistory(history.current),
        current,
        sharedValues: Object.keys(shared).length ? shared : undefined,
        theme: b.canTheme ? b.theme : undefined,
        automations: b.canAutomate || undefined,
        currentAutomation: current ? undefined : currentAutomation,
      };
      history.current.push({ role: "user", text: p });
      try {
        const r = await b.conductor.propose(req);
        if ((r.type === "proposal" || r.type === "theme" || r.type === "automation") && open) update(open.key, (x) => ({ ...x, status: "discarded" }));
        if ((r.type === "proposal" || r.type === "automation") && openAuto) updateAutomation(openAuto.key, (x) => ({ ...x, status: "discarded" }));
        if (r.type === "theme") setTurns((ts) => ts.map((x) => (x.kind === "theme" && x.status === "open" ? { ...x, status: "discarded" } : x)));
        setTurns((ts) => [...ts, accept(r, current)]);
      } catch (e) {
        setTurns((ts) => [...ts, { kind: "error", text: e instanceof Error ? e.message : String(e) }]);
      } finally {
        setBusy(false);
      }
    },
    [busy, b, target, manifest, locale, slotId, accept, turns],
  );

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
  const diagnose = useCallback(
    async (p: ProposalTurn, q: QueryState, renderError: boolean) => {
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
    },
    [b, manifest],
  );

  const apply = async (p: ProposalTurn) => {
    try {
      const saved = await b.apply(p.draft, { artifact: target.artifact, history: recentHistory(history.current) });
      update(p.key, (x) => ({ ...x, status: "applied" }));
      const title = localize(p.draft.body.title, locale, manifest.defaultLocale);
      b.toast(`${t(locale, "added")}: ${title}`, () => b.revert(saved));
      onClose();
    } catch (e) {
      setTurns((ts) => [...ts, { kind: "error", text: e instanceof Error ? e.message : String(e) }]);
    }
  };

  const applyTheme = async (p: ThemeTurn) => {
    const next = mergeTheme(p.base, p.tokens, manifest);
    const r = await b.applyTheme(next);
    if (r && "ok" in r && !r.ok) {
      setTurns((ts) => [...ts, { kind: "error", text: r.message }]);
      return;
    }
    updateTheme(p.key, (x) => ({ ...x, status: "applied" }));
    b.previewTheme(null);
    const before = p.base;
    b.toast(t(locale, "themeApplied"), async () => void (await b.applyTheme(before)));
  };

  const applyAutomation = async (p: AutomationTurn) => {
    const r = await b.applyAutomation(p.automation, { replaces: p.replaces });
    if (r && "ok" in r && !r.ok) {
      setTurns((ts) => [...ts, { kind: "error", text: r.message }]);
      return;
    }
    updateAutomation(p.key, (x) => ({ ...x, status: "applied" }));
    b.toast(`${t(locale, "automationSaved")}: ${localize(p.automation.title, locale, manifest.defaultLocale)}`);
    onClose();
  };

  const heading = target.automation
    ? localize(target.automation.automation.title, locale, manifest.defaultLocale)
    : target.artifact
      ? localize(target.artifact.draft.body.title, locale, manifest.defaultLocale)
      : slot?.label
        ? `${t(locale, "composerTitle")} · ${slot.label}`
        : t(locale, "composerTitle");

  return (
    <aside className="bq-sheet" role="dialog" aria-label={heading}>
      <div className="bq-sheet-head">
        <h2>{heading}</h2>
        <button type="button" className="bq-link" onClick={onClose} aria-label={t(locale, "close")}>
          ×
        </button>
      </div>
      <div className="bq-sheet-body" ref={bodyRef}>
        {!turns.length && slot && slot.starters.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            <span className="bq-muted bq-small">{t(locale, "try")}</span>
            {slot.starters.map((s) => (
              <button type="button" key={s} className="bq-chip" onClick={() => send(s)}>
                {s}
              </button>
            ))}
          </div>
        )}
        {turns.map((x, i) => {
          switch (x.kind) {
            case "user":
              return (
                <div key={`t${i}`} className="bq-msg-user">
                  {x.text}
                </div>
              );
            case "bot":
              return (
                <div key={`t${i}`} className="bq-msg-bot">
                  {x.text}
                </div>
              );
            case "error":
              return (
                <div key={`t${i}`} className="bq-msg-bot bq-error">
                  {x.text}
                  {x.problems && (
                    <ul>
                      {x.problems.slice(0, 5).map((p, j) => (
                        <li key={j}>{p.message}</li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            case "ask":
              return (
                <div key={`t${i}`} className="bq-msg-bot">
                  <p style={{ margin: "0 0 6px" }}>{x.question}</p>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {x.options.map((o) => (
                      <button type="button" key={o} className="bq-chip" onClick={() => send(o)}>
                        {o}
                      </button>
                    ))}
                  </div>
                </div>
              );
            case "limit":
              return (
                <div key={`t${i}`} className="bq-msg-bot">
                  <p style={{ margin: "0 0 6px" }}>
                    <b>{t(locale, "notAvailable")}.</b> {x.message}
                  </p>
                  {x.nearest && (
                    <button type="button" className="bq-chip" onClick={() => send(x.nearest!)}>
                      {t(locale, "nearest")}: {x.nearest}
                    </button>
                  )}
                </div>
              );
            case "theme":
              return (
                <ThemeCard
                  key={`th${x.key}`}
                  p={x}
                  onApply={() => applyTheme(x)}
                  onDiscard={() => {
                    updateTheme(x.key, (y) => ({ ...y, status: "discarded" }));
                    b.previewTheme(null);
                  }}
                  onChange={(tokens) => updateTheme(x.key, (y) => ({ ...y, tokens, adjusted: true }))}
                />
              );
            case "automation":
              return (
                <AutomationCard key={`au${x.key}`} p={x} onApply={() => applyAutomation(x)} onDiscard={() => updateAutomation(x.key, (y) => ({ ...y, status: "discarded" }))} />
              );
            case "proposal":
              return (
                <ProposalCard
                  key={`p${x.key}`}
                  p={x}
                  slotContext={target.context}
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
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send(text);
          }}
        >
          <textarea
            value={text}
            placeholder={t(locale, "ask")}
            aria-label={t(locale, "ask")}
            rows={2}
            maxLength={4000}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send(text);
              }
            }}
          />
          <button className="bq-btn bq-primary" type="submit" disabled={busy || !text.trim() || !b.hash}>
            {t(locale, "send")}
          </button>
        </form>
        <span className="bq-muted bq-small">{t(locale, "runs")}</span>
      </div>
    </aside>
  );
}
