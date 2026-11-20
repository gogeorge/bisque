import { own, type Identity, type IntentHandler, type IntentResult, type NavigationHandler } from "@bisque/core";
import { canAct, type Contract, type ContractManifest } from "@bisque/contract";

export type ConfirmRequest = {
  intent: string;
  label: string;
  calls: Record<string, unknown>[];
  /** Display labels and formats from the contract (approval-card UX). */
  fields: Record<string, { label?: string; format?: string }>;
  artifactTitle?: string;
};

export type IntentOutcome =
  | { ok: true; results: IntentResult[]; undo?: () => Promise<void> }
  | { ok: false; error: "undeclared" | "role" | "batch" | "args" | "rate" | "cancelled" | "failed"; message: string; undo?: () => Promise<void> };

export type IntentRunnerDeps = {
  contract: Contract;
  manifest: ContractManifest;
  handlers: Record<string, IntentHandler>;
  identity: () => Identity;
  /** Host-rendered confirmation, outside any artifact (P4, Fig. 5). Resolves true on Confirm. */
  confirm: (req: ConfirmRequest) => Promise<boolean>;
  /** Called when an artifact asks for something it did not declare: surfaced to the user as a red flag. */
  flag?: (artifactId: string | null, message: string) => void;
  now?: () => number;
};

/**
 * The only path from an artifact to a host write (P3, Invariant 5). Checks,
 * in order: the intent is declared by the host and by the artifact's
 * manifest, the user's role may use it, the batch is within its declared
 * size, every call's arguments parse against the intent's schema, and the
 * rate limit allows it. Then the host confirm, if the policy says so, and
 * finally the host's own function under the user's session.
 */
export function createIntentRunner(d: IntentRunnerDeps) {
  const buckets = new Map<string, number[]>();
  const now = d.now ?? Date.now;

  return async function runIntent(req: {
    artifactId: string | null;
    acts: string[];
    intent: string;
    calls: Record<string, unknown>[];
    artifactTitle?: string;
  }): Promise<IntentOutcome> {
    const { intent, calls } = req;
    const decl = own(d.contract.intents, intent);
    const handler = own(d.handlers, intent);
    if (!decl || !handler || !req.acts.includes(intent)) {
      d.flag?.(req.artifactId, `asked to run ${intent}, which it did not declare`);
      return { ok: false, error: "undeclared", message: `${intent} is not declared` };
    }
    const id = d.identity();
    if (!canAct(d.manifest, id.role, intent)) return { ok: false, error: "role", message: `Your role cannot use ${intent}.` };
    const batch = own(d.manifest.intents, intent)?.batch ?? 1;
    if (calls.length < 1 || calls.length > batch) return { ok: false, error: "batch", message: `At most ${batch} at a time.` };
    const parsed: Record<string, unknown>[] = [];
    for (const [i, c] of calls.entries()) {
      const r = decl.args.safeParse(c);
      if (!r.success) return { ok: false, error: "args", message: `Item ${i + 1}: ${r.error.issues.map((x) => `${x.path.join(".")} ${x.message}`).join("; ")}` };
      parsed.push(r.data as Record<string, unknown>);
    }
    if (decl.rate) {
      // One batch is one rate unit (issue I12), counted per user and intent across every view, so more views do not mean a higher limit.
      const key = `${id.tenant}\u0000${id.user}\u0000${intent}`;
      const recent = (buckets.get(key) ?? []).filter((t) => now() - t < 60_000);
      if (recent.length >= decl.rate.perMinute) return { ok: false, error: "rate", message: "Too many requests; try again in a minute." };
      recent.push(now());
      buckets.set(key, recent);
    }
    if (decl.policy === "confirm") {
      const label = typeof decl.label === "string" ? decl.label : (decl.label?.[id.locale] ?? decl.label?.[d.manifest.defaultLocale] ?? intent);
      const ok = await d.confirm({ intent, label, calls: parsed, fields: decl.fields ?? {}, artifactTitle: req.artifactTitle });
      if (!ok) return { ok: false, error: "cancelled", message: "Cancelled." };
    }
    const results: IntentResult[] = [];
    try {
      for (const args of parsed) results.push(await handler(args, { identity: id, artifactId: req.artifactId }));
    } catch (e) {
      // Calls before the failing one are already written: say so, and offer to undo them.
      const message = e instanceof Error ? e.message : String(e);
      return { ok: false, error: "failed", message: results.length ? `${message} (${results.length} of ${parsed.length} done)` : message, undo: undoAll(results) };
    }
    return { ok: true, results, undo: undoAll(results) };
  };
}

/** Undoes the results in reverse order of writing. */
function undoAll(results: IntentResult[]): (() => Promise<void>) | undefined {
  const undos = results
    .map((r) => (r && typeof r === "object" ? r.undo : undefined))
    .filter((u): u is NonNullable<typeof u> => !!u)
    .reverse();
  return undos.length
    ? async () => {
        for (const u of undos) await u();
      }
    : undefined;
}

export type IntentRunner = ReturnType<typeof createIntentRunner>;

/** Navigation intents (issue I6): declared, argument-checked, no confirm. */
export function createNavigator(contract: Contract, handlers: Record<string, NavigationHandler>) {
  return (name: string, args: Record<string, unknown>): boolean => {
    const decl = own(contract.navigation, name);
    const h = own(handlers, name);
    if (!decl || !h) return false;
    const r = decl.args.safeParse(args);
    if (!r.success) return false;
    h(r.data);
    return true;
  };
}
