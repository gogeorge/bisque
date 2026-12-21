import type { Identity, IntentHandler, IntentResult, NavigationHandler } from "@bisquejs/core";
import { canAct, type Contract, type ContractManifest } from "@bisquejs/contract";

export type ConfirmRequest = {
  intent: string;
  label: string;
  calls: Record<string, unknown>[];
  /** Display labels and formats from the contract (approval-card UX). */
  fields: Record<string, { label?: string; format?: string }>;
  artifactTitle?: string;
  /** A plan (`bisque.actAll`): every step, in order, under this one confirm. `intent`, `label` and `calls` are the first step's. */
  steps?: { intent: string; label: string; calls: Record<string, unknown>[]; fields: Record<string, { label?: string; format?: string }> }[];
};

/** Most steps in one plan. */
export const MAX_PLAN_STEPS = 4;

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

  type Req = { artifactId: string | null; acts: string[]; intent: string; calls: Record<string, unknown>[]; artifactTitle?: string };
  type Checked = { ok: true; parsed: Record<string, unknown>[]; label: string; confirm: boolean; fields: Record<string, { label?: string; format?: string }> };
  type Refused = Extract<IntentOutcome, { ok: false }>;

  // Declared by host and artifact, role, batch, arguments, rate: everything but the confirm.
  const check = (req: Req): Checked | Refused => {
    const { intent, calls } = req;
    const decl = d.contract.intents[intent];
    const handler = d.handlers[intent];
    if (!decl || !handler || !req.acts.includes(intent)) {
      d.flag?.(req.artifactId, `asked to run ${intent}, which it did not declare`);
      return { ok: false, error: "undeclared", message: `${intent} is not declared` };
    }
    const id = d.identity();
    if (!canAct(d.manifest, id.role, intent)) return { ok: false, error: "role", message: `Your role cannot use ${intent}.` };
    const batch = d.manifest.intents[intent].batch;
    if (calls.length < 1 || calls.length > batch) return { ok: false, error: "batch", message: `At most ${batch} at a time.` };
    const parsed: Record<string, unknown>[] = [];
    for (const [i, c] of calls.entries()) {
      const r = decl.args.safeParse(c);
      if (!r.success) return { ok: false, error: "args", message: `Item ${i + 1}: ${r.error.issues.map((x) => `${x.path.join(".")} ${x.message}`).join("; ")}` };
      parsed.push(r.data as Record<string, unknown>);
    }
    if (decl.rate) {
      // One batch is one rate unit (issue I12).
      const key = `${req.artifactId ?? "host"}|${intent}`;
      const recent = (buckets.get(key) ?? []).filter((t) => now() - t < 60_000);
      if (recent.length >= decl.rate.perMinute) return { ok: false, error: "rate", message: "Too many requests; try again in a minute." };
      recent.push(now());
      buckets.set(key, recent);
    }
    const label = typeof decl.label === "string" ? decl.label : (decl.label?.[id.locale] ?? decl.label?.[d.manifest.defaultLocale] ?? intent);
    return { ok: true, parsed, label, confirm: decl.policy === "confirm", fields: decl.fields ?? {} };
  };

  const write = async (intent: string, parsed: Record<string, unknown>[], artifactId: string | null, results: IntentResult[]) => {
    const handler = d.handlers[intent];
    const id = d.identity();
    for (const args of parsed) results.push(await handler(args, { identity: id, artifactId }));
  };

  async function runIntent(req: Req): Promise<IntentOutcome> {
    const c = check(req);
    if (!c.ok) return c;
    if (c.confirm) {
      const ok = await d.confirm({ intent: req.intent, label: c.label, calls: c.parsed, fields: c.fields, artifactTitle: req.artifactTitle });
      if (!ok) return { ok: false, error: "cancelled", message: "Cancelled." };
    }
    const results: IntentResult[] = [];
    try {
      await write(req.intent, c.parsed, req.artifactId, results);
    } catch (e) {
      // Calls before the failing one are already written: say so, and offer to undo them.
      const message = e instanceof Error ? e.message : String(e);
      return { ok: false, error: "failed", message: results.length ? `${message} (${results.length} of ${c.parsed.length} done)` : message, undo: undoAll(results) };
    }
    return { ok: true, results, undo: undoAll(results) };
  }

  /**
   * A plan of up to MAX_PLAN_STEPS intents (`bisque.actAll`): every step is
   * checked as runIntent checks one before anything is asked or written;
   * then one host confirm lists every step (always shown for more than one
   * step, so a plan never hides a write behind another); then the steps run
   * in order and stop at the first that fails, with undo for what was done.
   */
  runIntent.plan = async (req: {
    artifactId: string | null;
    acts: string[];
    steps: { intent: string; calls: Record<string, unknown>[] }[];
    artifactTitle?: string;
  }): Promise<IntentOutcome> => {
    if (req.steps.length < 1 || req.steps.length > MAX_PLAN_STEPS) return { ok: false, error: "batch", message: `A plan has 1 to ${MAX_PLAN_STEPS} steps.` };
    const checked: Checked[] = [];
    for (const step of req.steps) {
      const c = check({ artifactId: req.artifactId, acts: req.acts, intent: step.intent, calls: step.calls, artifactTitle: req.artifactTitle });
      if (!c.ok) return c;
      checked.push(c);
    }
    if (checked.length > 1 || checked[0].confirm) {
      const steps = checked.map((c, i) => ({ intent: req.steps[i].intent, label: c.label, calls: c.parsed, fields: c.fields }));
      const ok = await d.confirm({ ...steps[0], artifactTitle: req.artifactTitle, steps });
      if (!ok) return { ok: false, error: "cancelled", message: "Cancelled." };
    }
    const results: IntentResult[] = [];
    for (const [i, c] of checked.entries()) {
      try {
        await write(req.steps[i].intent, c.parsed, req.artifactId, results);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return { ok: false, error: "failed", message: `${message} (step ${i + 1} of ${checked.length})`, undo: undoAll(results) };
      }
    }
    return { ok: true, results, undo: undoAll(results) };
  };
  return runIntent;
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
    const decl = contract.navigation[name];
    const h = handlers[name];
    if (!decl || !h) return false;
    const r = decl.args.safeParse(args);
    if (!r.success) return false;
    h(r.data);
    return true;
  };
}
