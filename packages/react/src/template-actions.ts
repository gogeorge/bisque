import { useCallback, useEffect, useState } from "react";
import type { Identity } from "@bisque/core";
import { canWorkspace, type ContractManifest } from "@bisque/contract";
import { cleanTemplateText, fromTemplate, localize, toTemplate, unsafeTextProblems, validateDraft, type Artifact, type Draft, type WorkspaceTemplate } from "@bisque/spec";
import { TemplateConflict, type TemplateStore } from "./template-store";
import { t } from "./i18n";

/** What happened to a template, for the host's own notifications (tell the admins; tell the author). */
export type TemplateEvent = { kind: "submitted" | "published" | "rejected" | "withdrawn"; template: WorkspaceTemplate; by: string };

export type TemplateActions = {
  /** The tenant's templates this user can see, loaded once per change and shared by every component. */
  templateList: WorkspaceTemplate[];
  /** Whether this user may approve, reject and unpublish: a workspace admin, and the host keeps templates. */
  canReviewTemplates: boolean;
  /**
   * Offers one of the user's own views to the workspace. A member's goes to
   * the admins for review; an admin's is published at once. Sending a view
   * again withdraws its earlier request, and once approved it takes the
   * place of the version already in the gallery.
   */
  submitTemplate: (a: Artifact, note?: string) => Promise<WorkspaceTemplate | null>;
  /** An admin's decision on a pending template. Approval re-checks it against the contract as it is now. */
  reviewTemplate: (tpl: WorkspaceTemplate, decision: "approve" | "reject", reason?: string) => Promise<boolean>;
  /** The author takes back their request or their published template; an admin unpublishes one. */
  withdrawTemplate: (tpl: WorkspaceTemplate) => Promise<boolean>;
  /**
   * Adds a published template as the user's own private view, checked with
   * their role. With `slot`, it is placed there instead of where its author had it.
   */
  installTemplate: (tpl: WorkspaceTemplate, slot?: string) => Promise<Artifact | null>;
  /** The draft a template would add for this user, or why it cannot. */
  templateDraft: (tpl: WorkspaceTemplate, slot?: string) => { draft?: Draft; problem?: string };
};

let seq = 0;
const newId = () => `t_${Date.now().toString(36)}${(++seq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function useTemplateActions(deps: {
  store?: TemplateStore;
  manifest: ContractManifest;
  identity: () => Identity;
  toast: (text: string) => void;
  apply: (draft: Draft, opts: { artifact?: Artifact; history?: Artifact["history"] }) => Promise<Artifact>;
  onEvent?: (e: TemplateEvent) => void;
}): TemplateActions {
  const { store, manifest, identity, toast, apply, onEvent } = deps;
  const me = identity();
  const reviewer = !!store && canWorkspace(manifest, me.role);
  const [version, setVersion] = useState(0);
  const [templateList, setList] = useState<WorkspaceTemplate[]>([]);
  const bump = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => store?.subscribe?.(bump), [store, bump]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: version is the signal to list again.
  useEffect(() => {
    if (!store) return setList([]);
    let live = true;
    store
      .list({ tenant: me.tenant, user: me.user, reviewer })
      .then((xs) => live && setList(xs))
      .catch(() => live && setList([]));
    return () => void (live = false);
  }, [store, me.tenant, me.user, reviewer, version]);

  /** Store calls report failures as toasts and always reload, so the lists show what is really stored. */
  const guarded = useCallback(
    async <T>(f: () => Promise<T>, fallback: T): Promise<T> => {
      try {
        return await f();
      } catch (e) {
        toast(e instanceof TemplateConflict ? t(identity().locale, "templateChanged") : e instanceof Error ? e.message : String(e));
        return fallback;
      } finally {
        bump();
      }
    },
    [toast, identity, bump],
  );

  const templateDraft = useCallback(
    (tpl: WorkspaceTemplate, slot?: string): { draft?: Draft; problem?: string } => {
      const role = identity().role;
      const imported = fromTemplate(tpl.template, manifest, { role });
      if (!imported.draft) return { problem: imported.problems[0]?.message ?? "" };
      if (!slot || slot === imported.draft.placement.slot) return imported.ok ? { draft: imported.draft } : { problem: imported.problems[0]?.message ?? "" };
      // Another slot: a page label stays only where the slot holds pages; the full check decides.
      const moved: Draft = { ...imported.draft, placement: { ...imported.draft.placement, slot } };
      const v = validateDraft(moved, manifest, { role });
      return v.ok && v.draft ? { draft: v.draft } : { problem: v.problems[0]?.message ?? "" };
    },
    [manifest, identity],
  );

  const submitTemplate = useCallback(
    async (a: Artifact, note?: string) => {
      if (!store) return null;
      const who = identity();
      const L = who.locale;
      if (a.owner !== who.user) return null;
      const v = validateDraft(a.draft, manifest, { role: who.role });
      if (!v.ok || !v.draft) {
        toast(`${t(L, "rejected")}: ${v.problems[0]?.message ?? ""}`);
        return null;
      }
      const text = cleanTemplateText(note);
      if (text && unsafeTextProblems(text).length) {
        toast(t(L, "plainTextOnly"));
        return null;
      }
      const admin = canWorkspace(manifest, who.role);
      return guarded(async () => {
        const at = new Date().toISOString();
        const mine = await store.list({ tenant: who.tenant, user: who.user, reviewer: admin });
        const same = mine.filter((x) => x.source?.artifact === a.id);
        // One request per view: sending it again replaces the one still waiting.
        for (const old of same.filter((x) => x.status === "pending" && x.submittedBy === who.user))
          await store.setStatus(old.id, "pending", { status: "withdrawn", by: who.user, at });
        const live = same.find((x) => x.status === "published");
        const entry: WorkspaceTemplate = {
          id: newId(),
          tenant: who.tenant,
          template: toTemplate(v.draft!, manifest),
          status: admin ? "published" : "pending",
          note: text,
          submittedBy: who.user,
          submittedByName: who.name,
          submittedAt: at,
          source: { artifact: a.id, rev: a.rev },
          replaces: live?.id,
          ...(admin ? { reviewedBy: who.user, reviewedAt: at } : {}),
        };
        await store.submit(entry);
        if (admin && live) await store.setStatus(live.id, "published", { status: "withdrawn", by: who.user, at }).catch(() => undefined);
        onEvent?.({ kind: admin ? "published" : "submitted", template: entry, by: who.user });
        toast(`${t(L, admin ? "templatePublished" : "templateSubmitted")}: ${localize(entry.template.draft.body.title, L, manifest.defaultLocale)}`);
        return entry;
      }, null);
    },
    [store, identity, manifest, toast, guarded, onEvent],
  );

  const reviewTemplate = useCallback(
    async (tpl: WorkspaceTemplate, decision: "approve" | "reject", reason?: string) => {
      const who = identity();
      const L = who.locale;
      if (!store || !canWorkspace(manifest, who.role) || tpl.status !== "pending") return false;
      if (decision === "approve") {
        // Approved against the contract as it is today, not as it was when it was sent.
        const check = fromTemplate(tpl.template, manifest, { role: who.role });
        if (!check.ok) {
          toast(`${t(L, "rejected")}: ${check.problems[0]?.message ?? ""}`);
          return false;
        }
      }
      const why = cleanTemplateText(reason);
      if (why && unsafeTextProblems(why).length) {
        toast(t(L, "plainTextOnly"));
        return false;
      }
      return guarded(async () => {
        const at = new Date().toISOString();
        const status = decision === "approve" ? "published" : "rejected";
        const next = await store.setStatus(tpl.id, "pending", { status, by: who.user, at, reason: why });
        if (status === "published" && tpl.replaces)
          await store.setStatus(tpl.replaces, "published", { status: "withdrawn", by: who.user, at }).catch((e) => {
            // Already withdrawn or unpublished: nothing left to replace.
            if (!(e instanceof TemplateConflict)) throw e;
          });
        onEvent?.({ kind: status, template: next, by: who.user });
        toast(`${t(L, status === "published" ? "templateApproved" : "templateRejected")}: ${localize(tpl.template.draft.body.title, L, manifest.defaultLocale)}`);
        return true;
      }, false);
    },
    [store, identity, manifest, toast, guarded, onEvent],
  );

  const withdrawTemplate = useCallback(
    async (tpl: WorkspaceTemplate) => {
      const who = identity();
      if (!store) return false;
      const author = tpl.submittedBy === who.user && (tpl.status === "pending" || tpl.status === "published");
      const unpublish = canWorkspace(manifest, who.role) && tpl.status === "published";
      if (!author && !unpublish) return false;
      return guarded(async () => {
        const next = await store.setStatus(tpl.id, tpl.status, { status: "withdrawn", by: who.user, at: new Date().toISOString() });
        onEvent?.({ kind: "withdrawn", template: next, by: who.user });
        toast(`${t(who.locale, "templateWithdrawn")}: ${localize(tpl.template.draft.body.title, who.locale, manifest.defaultLocale)}`);
        return true;
      }, false);
    },
    [store, identity, manifest, toast, guarded, onEvent],
  );

  const installTemplate = useCallback(
    async (tpl: WorkspaceTemplate, slot?: string) => {
      const who = identity();
      if (!store || tpl.status !== "published") return null;
      const r = templateDraft(tpl, slot);
      if (!r.draft) {
        toast(`${t(who.locale, "rejected")}: ${r.problem ?? ""}`);
        return null;
      }
      const draft = r.draft;
      return guarded(async () => {
        const saved = await apply(draft, {});
        toast(`${t(who.locale, "templateAdded")}: ${localize(draft.body.title, who.locale, manifest.defaultLocale)}`);
        return saved;
      }, null);
    },
    [store, identity, templateDraft, toast, guarded, apply, manifest.defaultLocale],
  );

  return { templateList, canReviewTemplates: reviewer, submitTemplate, reviewTemplate, withdrawTemplate, installTemplate, templateDraft };
}
