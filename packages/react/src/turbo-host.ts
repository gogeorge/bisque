import type { CodeDraft } from "@bisquejs/spec";
import { chooseFile, contractHost, type Surface, type TurboHost } from "@bisquejs/turbo";
import type { Row } from "@bisquejs/ir";
import { download, fileName, toCsv } from "./export";
import type { useBisque } from "./provider";
import { t } from "./i18n";

type B = ReturnType<typeof useBisque>;

export type CodeHostOptions = {
  draft: CodeDraft;
  /** null for a proposal preview: writes, memory, emits and navigation do nothing. */
  artifactId: string | null;
  title: string;
  /** The latest provider value, read at call time so a re-render never restarts the code. */
  b: () => B;
  /** Where the code draws, for `bisque.print()`; absent for add-ons running in the background. */
  surface?: () => Surface | null;
  /** Shows the artifact in a host dialog (`bisque.open()`). */
  open?: () => boolean;
};

const EXT = new Set(["csv", "txt", "json"]);

/** A safe file name for a download the code named: plain letters, one of a few extensions. */
function exportName(name: string | undefined, title: string, rows: boolean): { name: string; type: string } {
  const m = /^(.*?)(?:\.([a-z]{2,4}))?$/i.exec(name ?? "") ?? [];
  const ext = m[2] && EXT.has(m[2].toLowerCase()) ? m[2].toLowerCase() : rows ? "csv" : "txt";
  const type = ext === "csv" ? "text/csv;charset=utf-8" : ext === "json" ? "application/json" : "text/plain;charset=utf-8";
  return { name: fileName(m[1] || title, ext), type };
}

/** Columns of rows a code artifact hands over, in first-seen order. */
function columnsOf(rows: Record<string, unknown>[]): { field: string; label: string }[] {
  const seen = new Set<string>();
  for (const r of rows.slice(0, 1000)) for (const k of Object.keys(r)) seen.add(k);
  return [...seen].slice(0, 200).map((k) => ({ field: k, label: k }));
}

/**
 * The bridge between a code artifact and this provider: the contract's
 * checks (`contractHost`) wired to the host's intent runner, memory, context
 * bus, file chooser, exports and dialogs, plus the admin's write budget.
 */
export function codeHost(o: CodeHostOptions): TurboHost {
  const b = o.b();
  const preview = o.artifactId === null;
  const budget = () => {
    if (o.artifactId === null || o.b().spendWrite(o.artifactId)) return true;
    o.b().toast(`${o.title}: ${t(o.b().locale, "turboWriteLimit")}`);
    return false;
  };
  let memTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingFlush: (() => void) | null = null;
  return contractHost({
    manifest: b.manifest,
    role: b.identity().role,
    reads: o.draft.manifest.reads,
    acts: o.draft.manifest.acts,
    provides: o.draft.manifest.provides,
    executor: b.executor,
    today: b.today,
    preview,
    act: async (intent, calls) => {
      if (!budget()) return { ok: false, message: t(o.b().locale, "turboWriteLimit") };
      const out = await o.b().runIntent({ artifactId: o.artifactId, acts: o.draft.manifest.acts, intent, calls, artifactTitle: o.title });
      return out.ok ? { ok: true } : { ok: false, message: out.message };
    },
    actAll: async (plan) => {
      if (!budget()) return { ok: false, message: t(o.b().locale, "turboWriteLimit") };
      const out = await o
        .b()
        .runPlan({ artifactId: o.artifactId, acts: o.draft.manifest.acts, steps: plan.map((s) => ({ intent: s.intent, calls: s.calls })), artifactTitle: o.title });
      return out.ok ? { ok: true } : { ok: false, message: out.message };
    },
    navigate: (name, args) => o.b().navigate(name, args),
    store: (memory) => {
      if (!o.artifactId) return;
      const id = o.artifactId;
      // Saved a moment after the last change, so a burst of sets is one write; at once if the page is leaving.
      if (memTimer) clearTimeout(memTimer);
      const flush = () => {
        if (memTimer) clearTimeout(memTimer);
        memTimer = null;
        globalThis.removeEventListener?.("pagehide", flush);
        o.b().memory.save(id, memory);
      };
      globalThis.removeEventListener?.("pagehide", pendingFlush ?? flush);
      pendingFlush = flush;
      globalThis.addEventListener?.("pagehide", flush);
      memTimer = setTimeout(flush, 300);
    },
    emit: (key, value) => o.b().emit(key, value),
    pickFile: (accept) => chooseFile(accept),
    exportData: (kind, payload) => {
      if (kind === "print") return o.surface?.()?.print() ?? false;
      const rows = payload.rows as Row[] | undefined;
      const text = rows ? toCsv(rows, columnsOf(rows)) : (payload.text ?? "");
      if (kind === "copy") {
        if (!globalThis.navigator?.clipboard) return false;
        globalThis.navigator.clipboard.writeText(text).then(
          () => o.b().toast(t(o.b().locale, "copied")),
          () => o.b().toast(t(o.b().locale, "copyFailed")),
        );
        return true;
      }
      const f = exportName(payload.name, o.title, !!rows);
      download(text, f.name, f.type);
      return true;
    },
    open: () => o.open?.() ?? false,
  });
}

/** Whether the policy's off switch names this artifact (by id or by its source's hash). */
export async function isBlocked(policy: { blocked?: string[] }, artifactId: string | null, source: string): Promise<boolean> {
  const list = policy.blocked ?? [];
  if (!list.length) return false;
  if (artifactId && list.includes(artifactId)) return true;
  if (!list.some((x) => x.startsWith("sha256:")) || !globalThis.crypto?.subtle) return false;
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  const hex = [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, "0")).join("");
  return list.includes(`sha256:${hex}`);
}
