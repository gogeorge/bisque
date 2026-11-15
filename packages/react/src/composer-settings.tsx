import { useState } from "react";
import { usePreference, useBisque } from "./provider";
import { t } from "./i18n";
import { DisplaySettings } from "./personalize";

/**
 * The assistant's settings, inside the composer: the user's standing
 * instructions and saved prompts (theirs only, kept in their preferences),
 * and for workspace admins the workspace glossary (saved by the host). The
 * first and last travel with each prompt, and the "What was sent" list
 * shows them.
 */
export function ComposerSettings({ onClose }: { onClose: () => void }) {
  const b = useBisque();
  const { locale } = b;
  const [assistant, setAssistant] = usePreference("assistant");
  const [instructions, setInstructions] = useState<string | null>(null);
  const [terms, setTerms] = useState<[string, string][] | null>(null);
  const [note, setNote] = useState("");
  const text = instructions ?? assistant.instructions;
  const rows = terms ?? Object.entries(b.glossary);

  return (
    <section className="bq-settings" aria-label={t(locale, "assistantSettings")}>
      <div className="bq-settings-head">
        <b>{t(locale, "assistantSettings")}</b>
        <button type="button" className="bq-link" onClick={onClose} aria-label={t(locale, "close")}>
          ×
        </button>
      </div>

      <label className="bq-settings-field">
        <span>{t(locale, "instructions")}</span>
        <textarea value={text} maxLength={500} rows={3} placeholder={t(locale, "instructionsHint")} onChange={(e) => setInstructions(e.target.value)} />
        <span className="bq-muted bq-small">
          {t(locale, "instructionsNote")} {text.length}/500
        </span>
      </label>
      <button
        type="button"
        className="bq-btn bq-small-btn"
        disabled={instructions === null || instructions === assistant.instructions}
        onClick={async () => {
          await setAssistant((a) => ({ ...a, instructions: text.trim() }));
          setInstructions(null);
          setNote(t(locale, "saved"));
        }}
      >
        {t(locale, "save")}
      </button>

      <div className="bq-settings-field">
        <span>{t(locale, "display")}</span>
        <DisplaySettings />
      </div>

      {assistant.prompts.length > 0 && (
        <div className="bq-settings-field">
          <span>{t(locale, "savedPrompts")}</span>
          <ul className="bq-settings-list">
            {assistant.prompts.map((p) => (
              <li key={p}>
                <span>{p}</span>
                <button
                  type="button"
                  className="bq-link bq-small"
                  aria-label={`${t(locale, "remove")}: ${p}`}
                  onClick={() => void setAssistant((a) => ({ ...a, prompts: a.prompts.filter((x) => x !== p) }))}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {b.canEditGlossary && (
        <div className="bq-settings-field">
          <span>{t(locale, "glossary")}</span>
          <span className="bq-muted bq-small">{t(locale, "glossaryNote")}</span>
          {rows.map(([k, v], i) => (
            <div key={i} className="bq-term">
              <input aria-label={t(locale, "term")} value={k} maxLength={40} onChange={(e) => setTerms(rows.map((r, j) => (j === i ? [e.target.value, r[1]] : r)))} />
              <input aria-label={t(locale, "meaning")} value={v} maxLength={200} onChange={(e) => setTerms(rows.map((r, j) => (j === i ? [r[0], e.target.value] : r)))} />
              <button type="button" className="bq-link" aria-label={`${t(locale, "remove")}: ${k}`} onClick={() => setTerms(rows.filter((_, j) => j !== i))}>
                ×
              </button>
            </div>
          ))}
          <div className="bq-actions">
            {rows.length < 30 && (
              <button type="button" className="bq-link bq-small" onClick={() => setTerms([...rows, ["", ""]])}>
                + {t(locale, "addTerm")}
              </button>
            )}
            <button
              type="button"
              className="bq-btn bq-small-btn"
              disabled={terms === null}
              onClick={async () => {
                const r = await b.saveGlossary(Object.fromEntries(rows));
                if (r && "ok" in r && !r.ok) setNote(r.message);
                else {
                  setTerms(null);
                  setNote(t(locale, "saved"));
                }
              }}
            >
              {t(locale, "save")}
            </button>
          </div>
        </div>
      )}
      {note && (
        <p className="bq-muted bq-small" role="status">
          {note}
        </p>
      )}
    </section>
  );
}
