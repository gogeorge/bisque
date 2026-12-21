import type { Role } from "@bisquejs/core";
import type { ContractManifest } from "@bisquejs/contract";
import { validateIR, type Executor } from "@bisquejs/ir";
import { TurboRefusal, type TurboHost } from "./runtime";

export type ContractHostOptions = {
  manifest: ContractManifest;
  /** The acting user's role: every query is checked against it, as a spec's would be. */
  role: Role;
  /** The artifact's declared reads and acts. Nothing outside them runs. */
  reads: string[];
  acts: string[];
  executor: Executor;
  today?: string;
  /** In the composer's preview, writes and navigation do nothing. */
  preview: boolean;
  /** The host's intent runner, bound to this artifact: declared intent, role, batch, schema-checked args, rate, host confirm. */
  act: (intent: string, calls: Record<string, unknown>[]) => Promise<{ ok: boolean; message?: string }>;
  /** The host's declared navigations, argument-checked. */
  navigate: (name: string, args: Record<string, unknown>) => boolean;
};

/**
 * The bridge policy: the same checks a spec gets, applied to each call the
 * code makes at run time. A query must pass the query validator for this
 * contract, role and the artifact's declared reads (Proposition 1: declared
 * resources, joins along references, a limit within the cap) and runs on
 * the host's executor in this browser. Writes go only through the host's
 * intent runner. Rows go into the interpreter, which has no way out.
 */
export function contractHost(o: ContractHostOptions): TurboHost {
  return {
    async query(ir) {
      const v = validateIR(ir, o.manifest, { reads: o.reads, role: o.role, params: {} });
      if (!v.ok || !v.ir)
        throw new TurboRefusal(`The app refused this query: ${v.problems.map((p) => `${p.path || "query"}: ${p.message}`).join("; ")}`, [
          ...new Set(v.problems.map((p) => p.code)),
        ]);
      const res = await o.executor.run(v.ir, { manifest: o.manifest, ...(o.today ? { today: o.today } : {}) });
      return res.rows;
    },
    async act(intent, calls) {
      if (!o.acts.includes(intent)) return { ok: false, message: `${intent} is not in this artifact's declared changes` };
      if (o.preview) return { ok: false, message: "preview" };
      return o.act(intent, calls);
    },
    navigate(name, args) {
      if (o.preview || !o.manifest.navigation[name]) return false;
      return o.navigate(name, args);
    },
  };
}
