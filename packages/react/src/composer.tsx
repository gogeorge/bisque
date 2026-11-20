import { pickSharedValues } from "@bisque/contract";
import { own } from "@bisque/core";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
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
import { useBisque, usePreference } from "./provider";
import type { QueryState } from "./run";
import { t } from "./i18n";
import type { ProposalTurn, ThemeTurn, Turn } from "./composer-turns";
import { ProposalCard } from "./proposal-card";
import { ThemeCard } from "./theme-card";
import { RichText } from "./rich-text";
import { ComposerSettings } from "./composer-settings";
import { Disclosure, describeRequest, type SentSummary } from "./composer-disclosure";

let keySeq = 0;

/** The protocol takes 20 turns of at most 4000 characters; a long model answer must not fail every later request. */
const recentHistory = (h: { role: "user" | "assistant"; text: string }[]) => h.slice(-20).map((x) => (x.text.length > 4000 ? { ...x, text: `${x.text.slice(0, 3999)}…` } : x));

/** Unsent text survives closing the sheet, per slot or artifact, in this tab only. */
const draftKey = (app: string, where: string) => `bisque.composer.${app}.${where}`;
const readDraft = (k: string) => {
  try {
    return globalThis.sessionStorage?.getItem(k) ?? "";
  } catch {
    return "";
  }
};
const writeDraft = (k: string, v: string) => {
  try {
    if (v) globalThis.sessionStorage?.setItem(k, v);
    else globalThis.sessionStorage?.removeItem(k);
  } catch {
    // Storage blocked: the draft lives until the sheet closes.
  }
};

const MAX_PROMPT = 4000;
const NEAR_BOTTOM_PX = 80;

/**
 * The composer (Fig. 8): a side sheet in the host's DOM. It sends the
 * prompt, page context and contract hash to the conductor, validates every
 * proposal with the host's own validator, previews it on the user's data in
 * this browser, sends bucketed diagnostics once, and saves only on Apply.
 */
export function Composer({ target, onClose }: { target: ComposerTarget; onClose: () => void }) {
  const b = useBisque();
  const { manifest, locale } = b;
  const where = target.artifact?.id ?? target.automation?.id ?? target.slot ?? "page";
  const storeKey = draftKey(manifest.app, where);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setTextState] = useState(() => target.prompt ?? readDraft(storeKey));
  const setText = (v: string) => {
    setTextState(v);
    writeDraft(storeKey, v);
  };
  const [busy, setBusy] = useState(false);
  const [startedAt, setStartedAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [retryAt, setRetryAt] = useState(0);
  const [atBottom, setAtBottom] = useState(true);
  const [recall, setRecall] = useState<number | null>(null);
  const [sent, setSent] = useState<SentSummary | null>(null);
  const [rated, setRated] = useState<Record<string, "up" | "down">>({});
  const [copied, setCopied] = useState<number | null>(null);
  const [assistant, setAssistant] = usePreference("assistant");
  const [settings, setSettings] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const autoSent = useRef(false);
  const diagnosed = useRef(new Set<number>());
  const history = useRef<{ role: "user" | "assistant"; text: string }[]>(target.artifact?.history ?? []);

  const slotId = target.slot ?? target.artifact?.draft.placement.slot;
  const slot = slotId ? own(manifest.slots, slotId) : undefined;

  const scrollToEnd = () => bodyRef.current?.scrollTo?.({ top: bodyRef.current.scrollHeight });
  // Follows new turns only while the user is at the end, so reading back is never interrupted.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs whenever a turn is added or the indicator appears.
  useEffect(() => {
    if (atBottom) scrollToEnd();
  }, [turns, busy]);
  const onScroll = () => {
    const el = bodyRef.current;
    if (el) setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX);
  };

  // The box grows with what is typed, up to a few lines.
  // biome-ignore lint/correctness/useExhaustiveDependencies: measures again whenever the text changes.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [text]);

  // A clock for the elapsed time while waiting, and for a rate limit's countdown.
  useEffect(() => {
    if (!busy && retryAt <= Date.now()) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [busy, retryAt]);
  // A request still running when the sheet closes is abandoned.
  useEffect(() => () => abort.current?.abort(), []);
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
      if (retryAt > Date.now()) return;
      setText("");
      setRecall(null);
      setBusy(true);
      setStartedAt(Date.now());
      setNow(Date.now());
      setAtBottom(true);
      setTurns((ts) => [...ts, { kind: "user", text: p, historyAt: history.current.length }]);
      const open = openProposal();
      const openAuto = openAutomation();
      const currentAutomation = openAuto?.automation ?? target.automation?.automation;
      const current = currentAutomation && !open ? undefined : (open?.draft ?? target.artifact?.draft);
      // Only declared context keys leave the page (Table 1b); the conductor rejects others.
      const values = Object.fromEntries(
        Object.entries(target.context).filter(([k, v]) => own(manifest.context, k) && (v == null || ["string", "number", "boolean"].includes(typeof v))),
      ) as Record<string, string | number | boolean | null>;
      // At most 200 names per field, the ones the user mentioned first: big tenants have thousands.
      const shared = pickSharedValues(await b.sharedValues(), p);
      const req: ProposeRequest = {
        prompt: p,
        context: { page: b.page ?? (typeof location !== "undefined" ? location.pathname : undefined), slot: slotId, locale, values },
        contract: { app: manifest.app, version: manifest.version, hash: b.hash },
        history: recentHistory(history.current),
        current,
        sharedValues: Object.keys(shared).length ? shared : undefined,
        theme: b.canTheme ? b.theme : undefined,
        instructions: assistant.instructions.trim() || undefined,
        glossary: Object.keys(b.glossary).length ? b.glossary : undefined,
        automations: b.canAutomate || undefined,
        currentAutomation: current ? undefined : currentAutomation,
      };
      setSent(describeRequest(req));
      history.current.push({ role: "user", text: p });
      const ctl = new AbortController();
      abort.current = ctl;
      try {
        const r = await b.conductor.propose(req, { signal: ctl.signal });
        if (ctl.signal.aborted) return;
        if (r.type === "error") {
          // The prompt failed, so the conversation the model sees does not keep it; Retry sends it again.
          history.current.pop();
          const until = r.retryAfterSeconds ? Date.now() + r.retryAfterSeconds * 1000 : 0;
          if (until) setRetryAt(until);
          setTurns((ts) => [...ts, { kind: "error", text: r.message, problems: r.problems, retry: p, ...(until ? { retryAt: until } : {}) }]);
          return;
        }
        if ((r.type === "proposal" || r.type === "theme" || r.type === "automation") && open) update(open.key, (x) => ({ ...x, status: "discarded" }));
        if ((r.type === "proposal" || r.type === "automation") && openAuto) updateAutomation(openAuto.key, (x) => ({ ...x, status: "discarded" }));
        if (r.type === "theme") setTurns((ts) => ts.map((x) => (x.kind === "theme" && x.status === "open" ? { ...x, status: "discarded" } : x)));
        setTurns((ts) => [...ts, accept(r, current)]);
      } catch (e) {
        if (ctl.signal.aborted) return;
        history.current.pop();
        setTurns((ts) => [...ts, { kind: "error", text: e instanceof Error ? e.message : String(e), retry: p }]);
      } finally {
        if (abort.current === ctl) abort.current = null;
        setBusy(false);
        inputRef.current?.focus();
      }
    },
    [busy, b, target, manifest, locale, slotId, accept, turns, retryAt, assistant.instructions],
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

  /** Stop: the request is abandoned and the prompt goes back into the box, unsent. */
  const stop = () => {
    const ctl = abort.current;
    if (!ctl) return;
    ctl.abort();
    abort.current = null;
    history.current.pop();
    setBusy(false);
    setTurns((ts) => {
      const last = ts.at(-1);
      if (last?.kind === "user") {
        setText(last.text);
        return [...ts.slice(0, -1), { ...last, stopped: true }];
      }
      return ts;
    });
    inputRef.current?.focus();
  };

  /** Edit the last prompt: it and everything after it leave the conversation, and the text returns to the box. */
  const edit = (i: number) => {
    const u = turns[i];
    if (u?.kind !== "user" || busy) return;
    history.current = history.current.slice(0, u.historyAt);
    for (const x of turns.slice(i)) if (x.kind === "theme" && x.status === "open") b.previewTheme(null);
    setTurns(turns.slice(0, i));
    setText(u.text);
    inputRef.current?.focus();
  };

  const savePrompt = (p: string) => void setAssistant((a) => ({ ...a, prompts: a.prompts.includes(p) ? a.prompts : [p.slice(0, 400), ...a.prompts].slice(0, 20) }));

  const startOver = () => {
    abort.current?.abort();
    abort.current = null;
    history.current = [];
    diagnosed.current.clear();
    b.previewTheme(null);
    setBusy(false);
    setTurns([]);
    setSent(null);
    setRated({});
    setText("");
    inputRef.current?.focus();
  };

  const copy = async (i: number, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(i);
      setTimeout(() => setCopied((c) => (c === i ? null : c)), 1500);
    } catch {
      // No clipboard (an insecure context, a denied permission): the text is still selectable.
    }
  };

  /** The prompt a reply answered: the nearest user turn before it. */
  const promptBefore = (i: number) => {
    for (let j = i - 1; j >= 0; j--) {
      const x = turns[j];
      if (x.kind === "user") return x.text;
    }
    return "";
  };
  const rate = (i: number, key: string, kind: "proposal" | "theme" | "automation" | "answer", rating: "up" | "down", proposalId?: string) => {
    if (rated[key]) return;
    setRated((r) => ({ ...r, [key]: rating }));
    b.feedback?.({ rating, kind, prompt: promptBefore(i), ...(proposalId ? { proposalId } : {}), ...(slotId ? { slot: slotId } : {}) });
  };
  const feedbackFor = ({ i, k, kind, proposalId }: { i: number; k: string; kind: "proposal" | "theme" | "automation" | "answer"; proposalId?: string }) =>
    b.feedback ? <FeedbackButtons locale={locale} value={rated[k]} onRate={(r) => rate(i, k, kind, r, proposalId)} /> : null;

  const lastUser = turns.findLastIndex((x) => x.kind === "user");
  const earlierPrompts = turns.filter((x): x is Extract<Turn, { kind: "user" }> => x.kind === "user").map((x) => x.text);
  const waitSeconds = Math.max(0, Math.ceil((retryAt - now) / 1000));
  const elapsed = Math.floor((now - startedAt) / 1000);
  const tooLong = text.length > MAX_PROMPT - 400;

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

  const card = (i: number, k: string, kind: "proposal" | "theme" | "automation", node: ReactNode, proposalId?: string) => (
    <div key={k} className="bq-turn">
      {node}
      {feedbackFor({ i, k, kind, proposalId })}
    </div>
  );

  return (
    <aside className="bq-sheet" role="dialog" aria-label={heading}>
      <div className="bq-sheet-head">
        <h2>{heading}</h2>
        <span className="bq-head-actions">
          <button
            type="button"
            className="bq-link"
            aria-expanded={settings}
            aria-label={t(locale, "assistantSettings")}
            title={t(locale, "assistantSettings")}
            onClick={() => setSettings((x) => !x)}
          >
            ⚙
          </button>
          {turns.length > 0 && (
            <button type="button" className="bq-link" onClick={startOver} title={t(locale, "newChatHint")}>
              {t(locale, "newChat")}
            </button>
          )}
          <button type="button" className="bq-link bq-close" onClick={onClose} aria-label={t(locale, "close")}>
            ×
          </button>
        </span>
      </div>
      {settings && <ComposerSettings onClose={() => setSettings(false)} />}
      <div className="bq-sheet-main">
        <div className="bq-sheet-body" ref={bodyRef} onScroll={onScroll} role="log" aria-live="polite" aria-relevant="additions">
          {!turns.length && (
            <div className="bq-welcome">
              <p className="bq-welcome-lede">{t(locale, "welcome")}</p>
              <ul className="bq-welcome-can">
                <li>{t(locale, "canViews")}</li>
                {b.canAutomate && <li>{t(locale, "canAutomate")}</li>}
                {b.canTheme && <li>{t(locale, "canTheme")}</li>}
              </ul>
              {assistant.prompts.length > 0 && (
                <div className="bq-chips">
                  <span className="bq-muted bq-small">{t(locale, "savedPrompts")}:</span>
                  {assistant.prompts.map((x) => (
                    <button type="button" key={x} className="bq-chip" onClick={() => send(x)}>
                      ★ {x}
                    </button>
                  ))}
                </div>
              )}
              {slot && slot.starters.length > 0 && (
                <div className="bq-chips">
                  <span className="bq-muted bq-small">{t(locale, "try")}</span>
                  {slot.starters.map((x) => (
                    <button type="button" key={x} className="bq-chip" onClick={() => send(x)}>
                      {x}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {turns.map((x, i) => {
            switch (x.kind) {
              case "user":
                return (
                  <div key={`t${i}`} className="bq-turn bq-turn-user">
                    <div className={`bq-msg-user${x.stopped ? " bq-stopped" : ""}`}>{x.text}</div>
                    <span className="bq-msg-actions">
                      {x.stopped && <span className="bq-muted bq-small">{t(locale, "stopped")}</span>}
                      {i === lastUser && !busy && (
                        <button type="button" className="bq-link bq-small" onClick={() => edit(i)}>
                          {t(locale, "editPrompt")}
                        </button>
                      )}
                      {!x.stopped && (
                        <button type="button" className="bq-link bq-small" disabled={assistant.prompts.includes(x.text)} onClick={() => savePrompt(x.text)}>
                          {assistant.prompts.includes(x.text) ? `★ ${t(locale, "promptSaved")}` : `☆ ${t(locale, "savePrompt")}`}
                        </button>
                      )}
                    </span>
                  </div>
                );
              case "bot":
                return (
                  <div key={`t${i}`} className="bq-turn">
                    <div className="bq-msg-bot">
                      <RichText text={x.text} />
                    </div>
                    <span className="bq-msg-actions">
                      <button type="button" className="bq-link bq-small" onClick={() => copy(i, x.text)}>
                        {copied === i ? t(locale, "copied") : t(locale, "copy")}
                      </button>
                      {feedbackFor({ i, k: `t${i}`, kind: "answer" })}
                    </span>
                  </div>
                );
              case "error": {
                const wait = x.retryAt && x.retryAt > now ? Math.ceil((x.retryAt - now) / 1000) : 0;
                return (
                  <div key={`t${i}`} className="bq-msg-bot bq-error" role="alert">
                    {x.text}
                    {x.problems && (
                      <ul>
                        {x.problems.slice(0, 5).map((p, j) => (
                          <li key={j}>{p.message}</li>
                        ))}
                      </ul>
                    )}
                    {x.retry && i === turns.length - 1 && (
                      <div>
                        <button type="button" className="bq-btn bq-small-btn" disabled={busy || wait > 0} onClick={() => send(x.retry!)}>
                          {wait > 0 ? `${t(locale, "retryIn")} ${wait}s` : t(locale, "retry")}
                        </button>
                      </div>
                    )}
                  </div>
                );
              }
              case "ask":
                return (
                  <div key={`t${i}`} className="bq-msg-bot">
                    <p style={{ margin: "0 0 6px" }}>{x.question}</p>
                    <div className="bq-chips">
                      {x.options.map((o) => (
                        <button type="button" key={o} className="bq-chip" disabled={busy} onClick={() => send(o)}>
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
                      <button type="button" className="bq-chip" disabled={busy} onClick={() => send(x.nearest!)}>
                        {t(locale, "nearest")}: {x.nearest}
                      </button>
                    )}
                  </div>
                );
              case "theme":
                return card(
                  i,
                  `th${x.key}`,
                  "theme",
                  <ThemeCard
                    p={x}
                    onApply={() => applyTheme(x)}
                    onDiscard={() => {
                      updateTheme(x.key, (y) => ({ ...y, status: "discarded" }));
                      b.previewTheme(null);
                    }}
                    onChange={(tokens) => updateTheme(x.key, (y) => ({ ...y, tokens, adjusted: true }))}
                  />,
                );
              case "automation":
                return card(
                  i,
                  `au${x.key}`,
                  "automation",
                  <AutomationCard p={x} onApply={() => applyAutomation(x)} onDiscard={() => updateAutomation(x.key, (y) => ({ ...y, status: "discarded" }))} />,
                );
              case "proposal":
                return card(
                  i,
                  `p${x.key}`,
                  "proposal",
                  <ProposalCard
                    p={x}
                    slotContext={target.context}
                    onApply={() => apply(x)}
                    onDiscard={() => update(x.key, (y) => ({ ...y, status: "discarded" }))}
                    onChange={(draft) => update(x.key, (y) => ({ ...y, draft, adjusted: true }))}
                    onQuery={(q, err) => diagnose(x, q, err)}
                  />,
                  x.proposalId,
                );
            }
          })}
          {busy && (
            <div className="bq-msg-bot bq-typing" role="status">
              <span className="bq-dots" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              <span className="bq-muted">{t(locale, "thinking")}</span>
              {elapsed >= 3 && <span className="bq-muted bq-small">{elapsed}s</span>}
            </div>
          )}
        </div>
        {!atBottom && (
          <button
            type="button"
            className="bq-jump"
            onClick={() => {
              setAtBottom(true);
              scrollToEnd();
            }}
          >
            ↓ {t(locale, "latest")}
          </button>
        )}
      </div>
      <div className="bq-sheet-foot">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send(text);
          }}
        >
          <textarea
            ref={inputRef}
            value={text}
            placeholder={t(locale, "ask")}
            aria-label={t(locale, "ask")}
            rows={1}
            maxLength={MAX_PROMPT}
            onChange={(e) => {
              setText(e.target.value);
              setRecall(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send(text);
                return;
              }
              // ↑ in an empty box (or while stepping back) recalls earlier prompts; ↓ steps forward again.
              if (e.key === "ArrowUp" && earlierPrompts.length && (!text || recall !== null)) {
                e.preventDefault();
                const next = recall === null ? earlierPrompts.length - 1 : Math.max(0, recall - 1);
                setRecall(next);
                setTextState(earlierPrompts[next]);
              } else if (e.key === "ArrowDown" && recall !== null) {
                e.preventDefault();
                const next = recall + 1;
                if (next >= earlierPrompts.length) {
                  setRecall(null);
                  setTextState("");
                } else {
                  setRecall(next);
                  setTextState(earlierPrompts[next]);
                }
              }
            }}
          />
          {busy ? (
            <button className="bq-btn" type="button" onClick={stop}>
              {t(locale, "stop")}
            </button>
          ) : (
            <button className="bq-btn bq-primary" type="submit" disabled={!text.trim() || !b.hash || waitSeconds > 0}>
              {waitSeconds > 0 ? `${waitSeconds}s` : t(locale, "send")}
            </button>
          )}
        </form>
        <div className="bq-foot-row">
          <span className="bq-muted bq-small">{t(locale, "runs")}</span>
          {tooLong && (
            <span className={`bq-small ${text.length >= MAX_PROMPT ? "bq-error-text" : "bq-muted"}`}>
              {text.length}/{MAX_PROMPT}
            </span>
          )}
        </div>
        <Disclosure sent={sent} locale={locale} />
      </div>
    </aside>
  );
}

/** 👍/👎 for one reply; disabled once the user has rated it. */
function FeedbackButtons({ locale, value, onRate }: { locale: string; value?: "up" | "down"; onRate: (r: "up" | "down") => void }) {
  return (
    <span className="bq-feedback">
      {(["up", "down"] as const).map((r) => (
        <button
          type="button"
          key={r}
          className={`bq-icon${value === r ? " bq-on" : ""}`}
          aria-pressed={value === r}
          disabled={!!value}
          aria-label={t(locale, r === "up" ? "goodReply" : "badReply")}
          title={t(locale, r === "up" ? "goodReply" : "badReply")}
          onClick={() => onRate(r)}
        >
          {r === "up" ? "👍" : "👎"}
        </button>
      ))}
      {value && <span className="bq-muted bq-small">{t(locale, "thanks")}</span>}
    </span>
  );
}
