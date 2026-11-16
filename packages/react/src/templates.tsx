import { useState } from "react";
import { own } from "@bisque/core";
import { describeDraft, localize, templateDisclosure, type Artifact, type Draft, type WorkspaceTemplate } from "@bisque/spec";
import { ArtifactBody } from "./artifact-view";
import { useBisque } from "./provider";
import { t } from "./i18n";

/** The templates this user can see, split the way the gallery shows them. */
export function useTemplates() {
  const b = useBisque();
  const me = b.identity();
  const all = b.templateList;
  return {
    published: all.filter((x) => x.status === "published"),
    /** Waiting for review: every one for an admin, only their own for anyone else. */
    pending: all.filter((x) => x.status === "pending" && (b.canReviewTemplates || x.submittedBy === me.user)),
    /** The user's own requests that did not get through, with the admin's reason. */
    rejected: all.filter((x) => x.status === "rejected" && x.submittedBy === me.user),
    canReview: b.canReviewTemplates,
    enabled: !!b.templates,
  };
}

const when = (iso: string | undefined, locale: string) => (iso ? new Date(iso).toLocaleDateString(locale, { dateStyle: "medium" }) : "");

/** What a template carries out of the author's view: its words and the values it filters on. */
function Disclosure({ draft }: { draft: Draft }) {
  const { locale } = useBisque();
  const d = templateDisclosure(draft);
  return (
    <div className="bq-tpl-disclosure bq-small">
      {d.text.length > 0 && (
        <p>
          <b>{t(locale, "templateTexts")}:</b> {d.text.map((x) => `“${x}”`).join(", ")}
        </p>
      )}
      {d.values.length > 0 && (
        <p>
          <b>{t(locale, "templateValues")}:</b> {d.values.map((x) => `“${x}”`).join(", ")}
        </p>
      )}
    </div>
  );
}

/**
 * Publish as template, under a view's card. The author sees exactly what
 * would be shared (the design and its words, never the rows) and, for a
 * member, that an admin reviews it first.
 */
export function PublishTemplate({ artifact, onDone }: { artifact: Artifact; onDone: () => void }) {
  const b = useBisque();
  const { locale } = b;
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const mine = b.identity().user;
  const waiting = b.templateList.find((x) => x.source?.artifact === artifact.id && x.status === "pending" && x.submittedBy === mine);
  const live = b.templateList.find((x) => x.source?.artifact === artifact.id && x.status === "published");
  return (
    <form
      className="bq-tpl-publish"
      aria-label={t(locale, "publishTemplate")}
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const done = await b.submitTemplate(artifact, note);
        setBusy(false);
        if (done) onDone();
      }}
    >
      <p className="bq-small">{t(locale, b.canReviewTemplates ? "templateExplainAdmin" : "templateExplain")}</p>
      <Disclosure draft={artifact.draft} />
      {waiting && (
        <p className="bq-small bq-muted">
          {t(locale, "templatePending")} ({when(waiting.submittedAt, locale)}). {t(locale, "templateResend")}
        </p>
      )}
      {live && !waiting && <p className="bq-small bq-muted">{t(locale, "templateUpdate")}</p>}
      <label className="bq-small">
        {t(locale, "templateNote")}
        <input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
      </label>
      <div className="bq-row">
        <button type="submit" className="bq-btn bq-small-btn" disabled={busy}>
          {t(locale, b.canReviewTemplates ? "publishNow" : "submitForReview")}
        </button>
        {waiting && (
          <button type="button" className="bq-link" onClick={() => void b.withdrawTemplate(waiting)}>
            {t(locale, "withdrawRequest")}
          </button>
        )}
        <button type="button" className="bq-link" onClick={onDone}>
          {t(locale, "cancel")}
        </button>
      </div>
    </form>
  );
}

function TemplateItem({ tpl, slot, context, review }: { tpl: WorkspaceTemplate; slot?: string; context: Record<string, unknown>; review?: boolean }) {
  const b = useBisque();
  const { locale, manifest } = b;
  const me = b.identity();
  const [preview, setPreview] = useState(false);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const r = b.templateDraft(tpl, slot);
  const draft = r.draft ?? tpl.template.draft;
  const d = describeDraft(draft, manifest, { locale, context });
  const author = tpl.submittedByName ?? tpl.submittedBy;
  const placed = own(manifest.slots, draft.placement.slot)?.label ?? draft.placement.slot;
  return (
    <li className="bq-tpl" data-bisque-template={tpl.id}>
      <div className="bq-tpl-head">
        <b>{d.title}</b>
        <span className="bq-muted bq-small">
          {t(locale, "by")} {tpl.submittedBy === me.user ? t(locale, "you") : author} · {when(tpl.submittedAt, locale)}
        </span>
      </div>
      {tpl.note && <p className="bq-small">{tpl.note}</p>}
      <p className="bq-muted bq-small">
        {d.lines[0]} {!slot && `· ${placed}`}
      </p>
      {review && <Disclosure draft={tpl.template.draft} />}
      {r.problem && (
        <p className="bq-small bq-error-text">
          {t(locale, review ? "templateNoLongerFits" : "templateNotForYou")}: {r.problem}
        </p>
      )}
      <div className="bq-row">
        {!review && (
          <button type="button" className="bq-btn bq-small-btn" disabled={!r.draft} onClick={() => void b.installTemplate(tpl, slot)}>
            {t(locale, "addTemplate")}
          </button>
        )}
        {r.draft && (
          <button type="button" className="bq-link" aria-expanded={preview} onClick={() => setPreview((x) => !x)}>
            {t(locale, preview ? "hidePreview" : "preview")}
          </button>
        )}
        {review && b.canReviewTemplates && rejecting === null && (
          <>
            <button type="button" className="bq-btn bq-small-btn" disabled={!r.draft} onClick={() => void b.reviewTemplate(tpl, "approve")}>
              {t(locale, "approve")}
            </button>
            <button type="button" className="bq-link" onClick={() => setRejecting("")}>
              {t(locale, "reject")}
            </button>
          </>
        )}
        {(tpl.submittedBy === me.user || (b.canReviewTemplates && tpl.status === "published")) && rejecting === null && (
          <button type="button" className="bq-link" onClick={() => void b.withdrawTemplate(tpl)}>
            {t(locale, tpl.status === "pending" ? "withdrawRequest" : tpl.submittedBy === me.user ? "withdraw" : "unpublish")}
          </button>
        )}
      </div>
      {rejecting !== null && (
        <form
          className="bq-row"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await b.reviewTemplate(tpl, "reject", rejecting)) setRejecting(null);
          }}
        >
          <input value={rejecting} maxLength={200} aria-label={t(locale, "rejectReason")} placeholder={t(locale, "rejectReason")} onChange={(e) => setRejecting(e.target.value)} />
          <button type="submit" className="bq-btn bq-small-btn">
            {t(locale, "reject")}
          </button>
          <button type="button" className="bq-link" onClick={() => setRejecting(null)}>
            {t(locale, "cancel")}
          </button>
        </form>
      )}
      {preview && r.draft && (
        <div className="bq-tpl-preview">
          <span className="bq-muted bq-small">{t(locale, "livePreview")}</span>
          {/* artifactId null: a preview, so its actions and navigation stay off. */}
          <ArtifactBody draft={r.draft} artifactId={null} context={context} />
        </div>
      )}
    </li>
  );
}

export type BisqueTemplatesProps = {
  /** Only templates that fit this slot, added there. Absent: every template, added where its author had it. */
  slot?: string;
  /** Page context for previews, as for the slot. */
  context?: Record<string, unknown>;
};

/**
 * The workspace's template gallery. Everyone sees what was approved and can
 * add it as their own view. Admins also see what is waiting for review,
 * with a preview on their own data and the words it carries; authors see
 * their own requests and why one was not approved.
 */
export function BisqueTemplates({ slot, context = {} }: BisqueTemplatesProps) {
  const b = useBisque();
  const { locale } = b;
  const { published, pending, rejected, canReview, enabled } = useTemplates();
  if (!enabled) return null;
  // Inside a slot it is a picker: only what fits there. The review queue and the author's requests live in the full gallery.
  const gallery = slot ? published.filter((x) => !!b.templateDraft(x, slot).draft) : published;
  const waiting = slot ? [] : pending;
  const declined = slot ? [] : rejected;
  return (
    <section className="bq-templates" aria-label={t(locale, "templates")}>
      {waiting.length > 0 && (
        <>
          <h4>
            {t(locale, canReview ? "awaitingReview" : "yourRequests")} <span className="bq-badge">{waiting.length}</span>
          </h4>
          <ul>
            {waiting.map((x) => (
              <TemplateItem key={x.id} tpl={x} slot={slot} context={context} review />
            ))}
          </ul>
        </>
      )}
      {declined.length > 0 && (
        <ul className="bq-small">
          {declined.slice(-3).map((x) => (
            <li key={x.id} className="bq-muted">
              {t(locale, "templateNotApproved")}: {localize(x.template.draft.body.title, locale, b.manifest.defaultLocale)}
              {x.reason ? ` — ${x.reason}` : ""}
            </li>
          ))}
        </ul>
      )}
      <h4>{t(locale, "templates")}</h4>
      {gallery.length ? (
        <ul>
          {gallery.map((x) => (
            <TemplateItem key={x.id} tpl={x} slot={slot} context={context} />
          ))}
        </ul>
      ) : (
        <p className="bq-muted bq-small">{t(locale, "noTemplates")}</p>
      )}
    </section>
  );
}
