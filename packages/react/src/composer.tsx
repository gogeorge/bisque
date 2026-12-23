import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MatchResolution } from "@bisquejs/ir";
import { pickMatch } from "@bisquejs/ir";
import {
  CODE_ERROR_NAMES,
  CodeDiagnosticsSchema,
  describeCodeDraft,
  describePatchDraft,
  isPatchDraft,
  validatePatchDraft,
  draftTitle,
  isCodeDraft,
  validateCodeDraft,
  adjustables,
  applyAdjustment,
  describeDraft,
  describeTheme,
  diffDrafts,
  isBoard,
  localize,
  mergeTheme,
  renderDiagnostics,
  validateAutomation,
  validateDraft,
  validateThemeTokens,
  type AnyDraft,
  type CodeDiagnostics,
  type CodeDraft,
  type Artifact,
  type Draft,
  type PatchDraft,
  type ProposeRequest,
  type ProposeResponse,
} from "@bisquejs/spec";
import { ThemeControls, ThemeSwatches } from "./theme-controls";
import { AutomationCard, type AutomationTurn } from "./automation-view";
import { ArtifactBody } from "./artifact-view";
import type { ComposerTarget } from "./provider";
import { useBisque } from "./provider";
import type { QueryState } from "./run";
import { extensionPoint, slotTakesCode } from "@bisquejs/contract";
import type { TurboStats } from "@bisquejs/turbo";
import { bucketCount } from "@bisquejs/core";
import { t } from "./i18n";

type Turn =
  | { kind: "user"; text: string }
  | { kind: "bot"; text: string }
  | { kind: "error"; text: string; problems?: { path: string; message: string }[] }
  | { kind: "ask"; question: string; options: string[] }
  | { kind: "limit"; message: string; nearest?: string }
  | {
      kind: "proposal";
      key: number;
      proposalId: string;
      /** A spec, a patch, or code under Bisque Turbo. */
      draft: AnyDraft;
      base?: AnyDraft;
      status: "open" | "applied" | "discarded";
      repaired: boolean;
      note?: string;
      adjusted: boolean;
      diagnosed: boolean;
    }
  | {
      kind: "theme";
      key: number;
      tokens: Record<string, string>;
      base: Record<string, string>;
      status: "open" | "applied" | "discarded";
      repaired: boolean;
      note?: string;
      adjusted: boolean;
    }
  | AutomationTurn;

type ThemeTurn = Extract<Turn, { kind: "theme" }>;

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
  /** Bisque Turbo: any user turns it on for this chat with `/turbo`, wherever the app takes code; it starts on when revising code. */
  const turboAvailable = b.canTurbo && !!slot && slotTakesCode(slot);
  const [turbo, setTurbo] = useState(() => turboAvailable && !!target.artifact && isCodeDraft(target.artifact.draft));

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
  const updateTheme = (key: number, f: (p: ThemeTurn) => ThemeTurn) => setTurns((ts) => ts.map((x) => (x.kind === "theme" && x.key === key ? f(x) : x)));
  const updateAutomation = (key: number, f: (p: AutomationTurn) => AutomationTurn) => setTurns((ts) => ts.map((x) => (x.kind === "automation" && x.key === key ? f(x) : x)));
  const openAutomation = () => [...turns].reverse().find((x): x is AutomationTurn => x.kind === "automation" && x.status === "open");

  // A theme preview never outlives the composer.
  const preview = b.previewTheme;
  useEffect(() => () => preview(null), [preview]);
  const previewPatch = b.previewPatch;
  useEffect(() => () => previewPatch(null), [previewPatch]);

  /** Host-side checks every proposal passes before the user sees it (P2). */
  const accept = useCallback(
    (r: ProposeResponse, base: AnyDraft | undefined): Turn => {
      if (r.type === "code") {
        // Host validation again (P2), with the user's own role.
        const v = validateCodeDraft(r.draft, manifest, { role: b.identity().role });
        if (!v.ok || !v.draft) return { kind: "error", text: t(locale, "rejected"), problems: v.problems };
        history.current.push({ role: "assistant", text: `Proposed code: ${localize(v.draft.title, locale, manifest.defaultLocale)}${r.note ? `. ${r.note}` : ""}` });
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
      if (r.type === "patch") {
        // Host validation again (P2), with the user's own role.
        const v = validatePatchDraft(r.draft, manifest, { role: b.identity().role });
        if (!v.ok || !v.draft) return { kind: "error", text: t(locale, "rejected"), problems: v.problems };
        history.current.push({ role: "assistant", text: `Proposed change: ${localize(v.draft.title, locale, manifest.defaultLocale)}${r.note ? `. ${r.note}` : ""}` });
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
          // The host previews it on its own screen; no diagnostics round.
          diagnosed: true,
        };
      }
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
      let p = prompt.trim();
      if (!p || busy || !b.conductor) return;
      if (!b.hash) return;
      // `/turbo` turns Bisque Turbo on for this chat, `/turbo off` turns it off, and `/turbo <request>` turns it on and asks.
      // The command itself never reaches the conductor.
      const command = /^\/turbo(?:\s+([\s\S]*))?$/i.exec(p);
      let turboOn = turbo;
      if (command) {
        const rest = (command[1] ?? "").trim();
        setText("");
        if (!turboAvailable) {
          setTurns((ts) => [...ts, { kind: "user", text: p }, { kind: "bot", text: t(locale, "turboUnavailable") }]);
          return;
        }
        if (/^off$/i.test(rest)) {
          setTurbo(false);
          setTurns((ts) => [...ts, { kind: "user", text: p }, { kind: "bot", text: t(locale, "turboOff") }]);
          return;
        }
        setTurbo(true);
        turboOn = true;
        if (!rest) {
          setTurns((ts) => [...ts, { kind: "user", text: p }, { kind: "bot", text: t(locale, "turboOn") }]);
          return;
        }
        p = rest;
      }
      setText("");
      setBusy(true);
      setTurns((ts) => [...ts, { kind: "user", text: p }]);
      const open = openProposal();
      const openAuto = openAutomation();
      const currentAutomation = openAuto?.automation ?? target.automation?.automation;
      const current = currentAutomation && !open ? undefined : (open?.draft ?? target.artifact?.draft);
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
        theme: b.canTheme ? b.theme : undefined,
        automations: b.canAutomate || undefined,
        currentAutomation: current ? undefined : currentAutomation,
        turbo: (turboOn && turboAvailable) || undefined,
      };
      history.current.push({ role: "user", text: p });
      try {
        const r = await b.conductor.propose(req);
        if ((r.type === "proposal" || r.type === "code" || r.type === "patch" || r.type === "theme" || r.type === "automation") && open)
          update(open.key, (x) => ({ ...x, status: "discarded" }));
        if ((r.type === "proposal" || r.type === "code" || r.type === "patch" || r.type === "automation") && openAuto)
          updateAutomation(openAuto.key, (x) => ({ ...x, status: "discarded" }));
        if (r.type === "theme") setTurns((ts) => ts.map((x) => (x.kind === "theme" && x.status === "open" ? { ...x, status: "discarded" } : x)));
        setTurns((ts) => [...ts, accept(r, current)]);
      } catch (e) {
        setTurns((ts) => [...ts, { kind: "error", text: e instanceof Error ? e.message : String(e) }]);
      } finally {
        setBusy(false);
      }
    },
    [busy, b, target, manifest, locale, slotId, accept, turns, turbo, turboAvailable],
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
    async (p: Extract<Turn, { kind: "proposal" }>, q: QueryState, renderError: boolean) => {
      // A board's cards run separately; diagnostics describe one view's shape, so boards skip the round.
      if (p.diagnosed || diagnosed.current.has(p.key) || !b.conductor || !q.result || p.draft.kind !== "spec" || isBoard(p.draft.body)) return;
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

  /**
   * The diagnostics round for code: the first error's phase, kind and line,
   * refused-call codes and bucketed counts (CodeDiagnosticsSchema). An error
   * message goes only for a compile error, which happens before any data.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: update only calls setTurns.
  const diagnoseCode = useCallback(
    async (p: Extract<Turn, { kind: "proposal" }>, stats: TurboStats) => {
      if (p.diagnosed || diagnosed.current.has(p.key) || !b.conductor || !isCodeDraft(p.draft)) return;
      diagnosed.current.add(p.key);
      update(p.key, (x) => ({ ...x, diagnosed: true }));
      const e = stats.error;
      const lines = p.draft.source.split("\n").length;
      const d: CodeDiagnostics = {
        kind: "code",
        proposal: p.proposalId,
        ...(e
          ? {
              error: {
                phase: e.phase,
                name: (CODE_ERROR_NAMES as readonly string[]).includes(e.name) ? (e.name as (typeof CODE_ERROR_NAMES)[number]) : "Error",
                ...(e.line && e.line <= lines ? { line: e.line } : {}),
                ...(e.phase === "compile" && e.message ? { message: e.message.slice(0, 200) } : {}),
              },
            }
          : {}),
        ...(stats.refused.length ? { refused: stats.refused.slice(0, 5) as CodeDiagnostics["refused"] } : {}),
        rows: bucketCount(stats.rows),
        nodes: bucketCount(stats.nodes),
      };
      // Checked here too: nothing outside the schema leaves the browser.
      const checked = CodeDiagnosticsSchema.safeParse(d);
      if (!checked.success) return;
      try {
        const r = await b.conductor.diagnostics(p.proposalId, checked.data);
        if (r.type === "code") {
          const v = validateCodeDraft(r.draft, manifest, { role: b.identity().role });
          if (v.ok && v.draft) update(p.key, (x) => ({ ...x, draft: v.draft!, proposalId: r.proposalId, repaired: true, note: r.note ?? x.note, diagnosed: true }));
        }
      } catch {
        // Best effort, as for specs.
      }
    },
    [b, manifest],
  );

  /** The saved artifact a draft revises: a patch never overwrites the view it was asked from, nor a view a patch. */
  const revises = (draft: AnyDraft): Artifact | undefined => {
    const a = target.artifact;
    if (!a || isPatchDraft(a.draft) !== isPatchDraft(draft)) return undefined;
    return isPatchDraft(draft) && a.draft.placement.slot !== draft.placement.slot ? undefined : a;
  };

  const apply = async (p: Extract<Turn, { kind: "proposal" }>) => {
    try {
      const saved = await b.apply(p.draft, { artifact: revises(p.draft), history: history.current.slice(-20) });
      update(p.key, (x) => ({ ...x, status: "applied" }));
      const title = draftTitle(p.draft, locale, manifest.defaultLocale);
      b.toast(`${t(locale, isPatchDraft(p.draft) ? "patchApplied" : "added")}: ${title}`, () => b.revert(saved));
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
      ? draftTitle(target.artifact.draft, locale, manifest.defaultLocale)
      : slotId && !slot
        ? [t(locale, "customize"), manifest.surfaces?.[slotId]?.label ?? extensionPoint(manifest, slotId)?.label].filter(Boolean).join(" · ")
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
              return isPatchDraft(x.draft) ? (
                <PatchProposalCard
                  key={`p${x.key}`}
                  p={x as PatchTurn}
                  replaces={revises(x.draft)?.id}
                  onApply={() => apply(x)}
                  onDiscard={() => update(x.key, (y) => ({ ...y, status: "discarded" }))}
                />
              ) : isCodeDraft(x.draft) ? (
                <CodeProposalCard
                  key={`p${x.key}`}
                  p={x as CodeTurn}
                  slotContext={target.context}
                  onApply={() => apply(x)}
                  onDiscard={() => update(x.key, (y) => ({ ...y, status: "discarded" }))}
                  onSettled={(stats) => diagnoseCode(x, stats)}
                />
              ) : (
                <ProposalCard
                  key={`p${x.key}`}
                  p={x as SpecTurn}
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
        <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
          <span className="bq-muted bq-small">{t(locale, "runs")}</span>
          {turboAvailable &&
            (turbo ? (
              <span className="bq-toggle" title={t(locale, "turboHint")} data-bisque-turbo="on">
                {t(locale, "turbo")}
                <button type="button" className="bq-link" onClick={() => setTurbo(false)} aria-label={t(locale, "turboStop")}>
                  ×
                </button>
              </span>
            ) : (
              <span className="bq-muted bq-small" data-bisque-turbo="off">
                {t(locale, "turboSlash")}
              </span>
            ))}
        </div>
      </div>
    </aside>
  );
}

type ProposalTurn = Extract<Turn, { kind: "proposal" }>;
type SpecTurn = ProposalTurn & { draft: Draft; base?: AnyDraft };
type CodeTurn = ProposalTurn & { draft: CodeDraft };
type PatchTurn = ProposalTurn & { draft: PatchDraft };

/** A patch proposal: the change in words, previewed on the host's own screen while the card is open. */
function PatchProposalCard({ p, replaces, onApply, onDiscard }: { p: PatchTurn; replaces?: string; onApply: () => void; onDiscard: () => void }) {
  const b = useBisque();
  const { manifest, locale, previewPatch } = b;
  const d = useMemo(() => describePatchDraft(p.draft, manifest, { locale }), [p.draft, manifest, locale]);
  const open = p.status === "open";
  const valid = validatePatchDraft(p.draft, manifest, { role: b.identity().role }).ok;
  useEffect(() => {
    if (!open) return;
    previewPatch({ draft: p.draft, replaces });
    return () => previewPatch(null);
  }, [open, p.draft, replaces, previewPatch]);
  return (
    <div className={`bq-proposal${open ? "" : " bq-discarded"}`} data-bisque-patch-proposal="">
      <div className="bq-proposal-head">
        <b>{d.title}</b>
        <span className="bq-muted bq-small">{p.status === "applied" ? `${t(locale, "patchApplied")} ✓` : open ? t(locale, "previewing") : t(locale, "patchBadge")}</span>
      </div>
      <div className="bq-proposal-body">
        {d.lines.map((l) => (
          <p key={l}>{l}</p>
        ))}
        {p.note && <p className="bq-muted">{p.note}</p>}
        <dl className="bq-meta">
          <dt>{t(locale, "reads")}</dt>
          <dd>{d.reads.length ? d.reads.join(", ") : t(locale, "nothing")}</dd>
          <dt>{t(locale, "placed")}</dt>
          <dd>
            {d.placed} · {t(locale, "forYou")}
          </dd>
        </dl>
        {open && (
          <div className="bq-actions" style={{ marginTop: 4 }}>
            <button type="button" className="bq-btn" onClick={onDiscard}>
              {t(locale, "discard")}
            </button>
            <button type="button" className="bq-btn bq-primary" onClick={onApply} disabled={!valid}>
              {t(locale, "apply")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * A code proposal (Bisque Turbo). The host cannot describe what code will
 * draw, so the card says what it may read and change (which the host
 * enforces), offers the source, and shows the code running on the user's
 * data with writes and navigation off.
 */
function CodeProposalCard({
  p,
  slotContext,
  onApply,
  onDiscard,
  onSettled,
}: {
  p: CodeTurn;
  slotContext: Record<string, unknown>;
  onApply: () => void;
  onDiscard: () => void;
  onSettled: (s: TurboStats) => void;
}) {
  const b = useBisque();
  const { manifest, locale } = b;
  const [showCode, setShowCode] = useState(false);
  const d = useMemo(() => describeCodeDraft(p.draft, manifest, { locale }), [p.draft, manifest, locale]);
  const open = p.status === "open";
  const valid = validateCodeDraft(p.draft, manifest, { role: b.identity().role }).ok;
  return (
    <div className={`bq-proposal${open ? "" : " bq-discarded"}`} data-bisque-code-proposal="">
      <div className="bq-proposal-head">
        <b>{d.title}</b>
        <span className="bq-muted bq-small">{p.status === "applied" ? `${t(locale, "added")} ✓` : p.repaired ? t(locale, "adjusted") : t(locale, "turboBadge")}</span>
      </div>
      <div className="bq-proposal-body">
        {d.lines.map((l, i) => (
          <p key={i}>{l}</p>
        ))}
        {p.note && <p className="bq-muted">{p.note}</p>}
        <dl className="bq-meta">
          <dt>{t(locale, "reads")}</dt>
          <dd>{d.reads.length ? d.reads.join(", ") : t(locale, "nothing")}</dd>
          <dt>{t(locale, "changes")}</dt>
          <dd>{d.changes.length ? d.changes.join("; ") : t(locale, "nothing")}</dd>
          <dt>{t(locale, "placed")}</dt>
          <dd>
            {d.placed} · {t(locale, "forYou")}
          </dd>
        </dl>
        {open && (
          <div className="bq-actions" style={{ marginTop: 4 }}>
            <button type="button" className="bq-btn" onClick={onDiscard}>
              {t(locale, "discard")}
            </button>
            <button type="button" className="bq-btn" onClick={() => setShowCode((x) => !x)} aria-expanded={showCode}>
              {showCode ? t(locale, "hideCode") : t(locale, "showCode")}
            </button>
            <button type="button" className="bq-btn bq-primary" onClick={onApply} disabled={!valid}>
              {t(locale, "apply")}
            </button>
          </div>
        )}
        {showCode && <pre className="bq-code">{p.draft.source}</pre>}
        {open && (
          <div className="bq-preview">
            <div className="bq-muted bq-small" style={{ marginBottom: 6 }}>
              {t(locale, "livePreview")}
            </div>
            <ArtifactBody draft={p.draft} artifactId={null} context={slotContext} onTurbo={onSettled} />
          </div>
        )}
      </div>
    </div>
  );
}

function ProposalCard({
  p,
  slotContext,
  onApply,
  onDiscard,
  onChange,
  onQuery,
}: {
  p: SpecTurn;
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
  // A spec that replaces code has no field-by-field diff to show.
  const diff = useMemo(() => (p.base?.kind === "spec" ? diffDrafts(p.base, p.draft, manifest, { locale }) : []), [p.base, p.draft, manifest, locale]);
  const controls = useMemo(() => adjustables(p.draft, manifest), [p.draft, manifest]);
  const open = p.status === "open";
  const valid = validateDraft(p.draft, manifest, { role: b.identity().role }).ok;

  const pick = (r: MatchResolution, value: string) => {
    const body = p.draft.body;
    if (isBoard(body)) return;
    onChange({ ...p.draft, body: { ...body, data: pickMatch(body.data, r.field, r.literal, value) } as Draft["body"] });
  };

  return (
    <div className={`bq-proposal${open ? "" : " bq-discarded"}`}>
      <div className="bq-proposal-head">
        <b>{d.title}</b>
        <span className="bq-muted bq-small">{p.status === "applied" ? `${t(locale, "added")} ✓` : p.repaired || p.adjusted ? t(locale, "adjusted") : ""}</span>
      </div>
      <div className="bq-proposal-body">
        {d.lines.map((l, i) => (
          <p key={i}>{l}</p>
        ))}
        {p.note && <p className="bq-muted">{p.note}</p>}
        {diff.length > 0 && (
          <ul className="bq-diff">
            {diff.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        )}
        {resolution
          .filter((r) => r.status === "ambiguous")
          .map((r) => (
            <div key={`${r.field}|${r.literal}`}>
              <span className="bq-small">
                {t(locale, "which")} “{r.literal}”:{" "}
              </span>
              {r.values.map((v) => (
                <button type="button" key={v} className="bq-chip" disabled={!open} onClick={() => pick(r, v)}>
                  {v}
                </button>
              ))}
            </div>
          ))}
        {resolution
          .filter((r) => r.status === "unmatched")
          .map((r) => (
            <p key={`${r.field}|${r.literal}`} className="bq-error">
              {t(locale, "noMatch")} “{r.literal}”.
            </p>
          ))}
        {/* Actions before the preview: a 50-row table must not push Apply out of sight. */}
        <dl className="bq-meta">
          <dt>{t(locale, "reads")}</dt>
          <dd>{d.reads.join(", ")}</dd>
          <dt>{t(locale, "changes")}</dt>
          <dd>{d.changes.length ? d.changes.join("; ") : t(locale, "nothing")}</dd>
          <dt>{t(locale, "placed")}</dt>
          <dd>
            {d.placed} · {t(locale, "forYou")}
          </dd>
        </dl>
        {open && (
          <div className="bq-actions" style={{ marginTop: 4 }}>
            <button type="button" className="bq-btn" onClick={onDiscard}>
              {t(locale, "discard")}
            </button>
            <button type="button" className="bq-btn" onClick={() => setAdjusting((a) => !a)} aria-expanded={adjusting}>
              {t(locale, "adjust")}
            </button>
            <button type="button" className="bq-btn bq-primary" onClick={onApply} disabled={!valid}>
              {t(locale, "apply")}
            </button>
          </div>
        )}
        {open && adjusting && (
          <div className="bq-adjust">
            {controls.map((c) => (
              // biome-ignore lint/a11y/noLabelWithoutControl: the control is inside, one of the two branches below.
              <label key={c.id} style={{ display: "contents" }}>
                <span>{c.label}</span>
                {c.type === "number" ? (
                  <input
                    type="number"
                    min={c.min}
                    max={c.max}
                    step={c.step ?? 1}
                    value={c.value}
                    onChange={(e) => e.target.value && onChange(applyAdjustment(p.draft, c.id, Number(e.target.value)))}
                  />
                ) : (
                  <select value={c.value} onChange={(e) => onChange(applyAdjustment(p.draft, c.id, e.target.value))}>
                    {c.options.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                )}
              </label>
            ))}
          </div>
        )}
        {open && (
          <div className="bq-preview">
            <div className="bq-muted bq-small" style={{ marginBottom: 6 }}>
              {t(locale, "livePreview")}
            </div>
            <ArtifactBody
              draft={p.draft}
              artifactId={null}
              context={slotContext}
              onRenderError={() => (renderError.current = true)}
              onQuery={(q) => {
                setResolution(q.result?.resolution ?? []);
                onQuery(q, renderError.current);
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

function ThemeCard({ p, onApply, onDiscard, onChange }: { p: ThemeTurn; onApply: () => void; onDiscard: () => void; onChange: (tokens: Record<string, string>) => void }) {
  const b = useBisque();
  const { manifest, locale } = b;
  const [adjusting, setAdjusting] = useState(false);
  const open = p.status === "open";
  const merged = useMemo(() => mergeTheme(p.base, p.tokens, manifest), [p.base, p.tokens, manifest]);
  const lines = useMemo(() => describeTheme(p.base, merged, manifest), [p.base, merged, manifest]);
  const valid = validateThemeTokens(p.tokens, manifest, { role: b.identity().role }).ok;
  const preview = b.previewTheme;
  useEffect(() => {
    if (open) preview(merged);
  }, [open, merged, preview]);
  return (
    <div className={`bq-proposal${open ? "" : " bq-discarded"}`} data-bisque-theme-proposal="">
      <div className="bq-proposal-head">
        <b>{t(locale, "themeTitle")}</b>
        <span className="bq-muted bq-small">
          {p.status === "applied" ? `${t(locale, "added")} ✓` : p.repaired || p.adjusted ? t(locale, "adjusted") : open ? t(locale, "previewing") : ""}
        </span>
      </div>
      <div className="bq-proposal-body">
        <ul className="bq-diff">
          {lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
        <ThemeSwatches tokens={merged} />
        {p.note && <p className="bq-muted">{p.note}</p>}
        <dl className="bq-meta">
          <dt>{t(locale, "changes")}</dt>
          <dd>{t(locale, "themeScope")}</dd>
        </dl>
        {open && adjusting && <ThemeControls values={merged} onChange={(k, v) => onChange({ ...p.tokens, [k]: v })} />}
        {open && (
          <div className="bq-actions" style={{ marginTop: 4 }}>
            <button type="button" className="bq-btn" onClick={onDiscard}>
              {t(locale, "discard")}
            </button>
            <button type="button" className="bq-btn" onClick={() => setAdjusting((a) => !a)} aria-expanded={adjusting}>
              {t(locale, "adjust")}
            </button>
            <button type="button" className="bq-btn bq-primary" onClick={onApply} disabled={!valid}>
              {t(locale, "apply")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
