import type { ProposeRequest } from "@bisque/spec";
import { t } from "./i18n";

/**
 * What the last request carried across the custody boundary, listed from
 * the request itself (Table 1b), so users can see that their records stay in
 * the page: their own words, the page context, names the host chose to
 * share, and the proposal being revised. Never rows.
 */
export type SentSummary = {
  promptChars: number;
  earlierTurns: number;
  page?: string;
  slot?: string;
  context: [string, string][];
  shared: [string, number][];
  revising: "view" | "automation" | null;
  themeTokens: number;
  instructionChars: number;
  glossaryTerms: number;
};

export function describeRequest(req: ProposeRequest): SentSummary {
  return {
    promptChars: req.prompt.length,
    earlierTurns: req.history?.length ?? 0,
    page: req.context.page,
    slot: req.context.slot,
    context: Object.entries(req.context.values ?? {}).map(([k, v]) => [k, v === null ? "—" : String(v)]),
    shared: Object.entries(req.sharedValues ?? {}).map(([k, v]) => [k, v.length]),
    revising: req.current ? "view" : req.currentAutomation ? "automation" : null,
    themeTokens: Object.keys(req.theme ?? {}).length,
    instructionChars: req.instructions?.length ?? 0,
    glossaryTerms: Object.keys(req.glossary ?? {}).length,
  };
}

export function Disclosure({ sent, locale }: { sent: SentSummary | null; locale: string }) {
  return (
    <details className="bq-disclosure">
      <summary>{t(locale, "whatSent")}</summary>
      {!sent ? (
        <p className="bq-muted bq-small">{t(locale, "nothingSentYet")}</p>
      ) : (
        <ul className="bq-small">
          <li>
            {t(locale, "sentPrompt")} ({sent.promptChars} {t(locale, "chars")}){sent.earlierTurns > 0 && ` + ${sent.earlierTurns} ${t(locale, "earlierTurns")}`}
          </li>
          {(sent.page || sent.slot) && (
            <li>
              {t(locale, "sentWhere")}: {[sent.page, sent.slot].filter(Boolean).join(" · ")}
            </li>
          )}
          {sent.context.length > 0 && (
            <li>
              {t(locale, "sentContext")}: {sent.context.map(([k, v]) => `${k} = ${v}`).join(", ")}
            </li>
          )}
          {sent.shared.length > 0 && (
            <li>
              {t(locale, "sentShared")}: {sent.shared.map(([k, n]) => `${k} (${n})`).join(", ")}
            </li>
          )}
          {sent.revising && <li>{t(locale, sent.revising === "view" ? "sentDraft" : "sentAutomation")}</li>}
          {sent.themeTokens > 0 && (
            <li>
              {t(locale, "sentTheme")} ({sent.themeTokens})
            </li>
          )}
          {sent.instructionChars > 0 && (
            <li>
              {t(locale, "sentInstructions")} ({sent.instructionChars} {t(locale, "chars")})
            </li>
          )}
          {sent.glossaryTerms > 0 && (
            <li>
              {t(locale, "sentGlossary")} ({sent.glossaryTerms})
            </li>
          )}
          <li className="bq-good">{t(locale, "neverRows")}</li>
        </ul>
      )}
    </details>
  );
}
