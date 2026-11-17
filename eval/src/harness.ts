import { answerMatches } from "./answers";
import { signToken, type Identity } from "@bisque/core";
import { contractHash, sharedFieldKeys, toManifest, type SharedValues } from "@bisque/contract";
import { memoryExecutor } from "@bisque/ir";
import { localize, renderDiagnostics, validateAutomation, validateDraft, type Draft, type ProposeResponse } from "@bisque/spec";
import { createConductorApp, memoryRegistry, memoryUsage, ScriptedProvider, toolUse, type ModelBlock, type ModelProvider, type UsageEvent } from "@bisque/conductor";
import { httpConductorClient } from "@bisque/react";
import { contract, demoBrain, derivedResources, DEMO_TODAY, type Store } from "@bisque/fixture-4caster";
import { CORPUS, type CorpusCase } from "./corpus";
import { TrafficRecorder } from "./recorder";

export type CaseResult = {
  id: string;
  prompt: string;
  level: CorpusCase["level"];
  outcome: ProposeResponse["type"];
  expected: boolean;
  component?: string;
  hostValid?: boolean;
  /** For cases with a reference answer: whether the proposal's numbers match it, and if not, why. */
  correct?: boolean;
  wrong?: string;
  repaired?: boolean;
  diagnostics?: { rows: string; renderErrors: string[] };
  latencyMs: number;
  message?: string;
};

export type RunResult = { provider: string; at: string; results: CaseResult[]; usage: UsageEvent[]; recorder: TrafficRecorder };

/** The demo's stand-in model, wired as a provider. */
export function scriptedProvider(): ModelProvider {
  return new ScriptedProvider((req): ModelBlock[] => {
    const turn = demoBrain(req.messages as never);
    return "text" in turn ? [{ type: "text", text: turn.text }] : [toolUse(turn.tool, turn.input)];
  });
}

const SECRET = "sk_eval";
const ORIGIN = "http://host.test";

/**
 * Runs the corpus through the real conductor and the same host-side steps
 * the composer takes (validate, preview locally, bucketed diagnostics), with
 * every Bisque-bound byte recorded. No React: this is the protocol, headless.
 */
export async function runCorpus(opts: { provider: ModelProvider; store: Store; corpus?: CorpusCase[]; identity?: Identity; today?: string }): Promise<RunResult> {
  const recorder = new TrafficRecorder();
  const identity = opts.identity ?? { tenant: "stv-foods", user: "tester", role: "member", locale: "en" };
  const manifest = toManifest(contract);
  const hash = await contractHash(manifest);
  const usage = memoryUsage();
  const app = createConductorApp({
    registry: memoryRegistry([{ app: manifest.app, secretKey: SECRET, allowedOrigins: [ORIGIN] }]),
    model: recorder.provider(opts.provider),
    usage,
    limiter: false,
  });
  await app.request(`/v1/apps/${manifest.app}/contracts`, {
    method: "POST",
    headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json" },
    body: JSON.stringify({ manifest, review: { contractHash: hash, signer: "eval", signedAt: new Date().toISOString() } }),
  });
  const hostFetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url) === "/token") {
      const token = await signToken({ app: manifest.app, tenant: identity.tenant, sub: identity.user, role: identity.role }, SECRET);
      return new Response(JSON.stringify({ token, expiresAt: Date.now() + 900_000 }));
    }
    return recorder.fetch(async (u, i) => app.request(String(u), { ...i, headers: { ...(i?.headers as Record<string, string>), origin: ORIGIN } }))(url, init);
  }) as typeof fetch;
  const client = httpConductorClient({ url: "http://conductor.test", tokenUrl: "/token", fetch: hostFetch });
  const executor = memoryExecutor(() => opts.store, derivedResources);
  const today = opts.today ?? DEMO_TODAY;
  const sharedValues: SharedValues = {};
  for (const key of sharedFieldKeys(manifest)) {
    const [r, f] = key.split(".");
    sharedValues[key] = await executor.distinct(r, f);
  }

  const results: CaseResult[] = [];
  let current: Draft | undefined;
  let history: { role: "user" | "assistant"; text: string }[] = [];
  for (const c of opts.corpus ?? CORPUS) {
    if (!c.followUp) {
      current = undefined;
      history = [];
    }
    const t0 = performance.now();
    const r = await client.propose({
      prompt: c.prompt,
      context: { page: "/", slot: c.slot, locale: identity.locale, values: { month: "2026-10-01" } },
      contract: { app: manifest.app, version: manifest.version, hash },
      history,
      current,
      sharedValues,
      automations: true,
    });
    history.push({ role: "user", text: c.prompt });
    const res: CaseResult = { id: c.id, prompt: c.prompt, level: c.level, outcome: r.type, expected: (c.expect as string[]).includes(r.type), latencyMs: 0 };
    if (r.type === "proposal") {
      let draft = r.draft;
      let v = validateDraft(draft, manifest, { role: identity.role });
      res.hostValid = v.ok;
      if (v.ok && v.draft) {
        const q = await executor.run(v.draft.body.data, { manifest, params: { month: "2026-10-01" }, today });
        const d = renderDiagnostics(r.proposalId, v.draft.body, q, { valid: true });
        res.diagnostics = { rows: d.rows, renderErrors: d.renderErrors };
        const dr = await client.diagnostics(r.proposalId, d);
        if (dr.type === "proposal") {
          draft = dr.draft;
          v = validateDraft(draft, manifest, { role: identity.role });
          res.repaired = true;
          res.hostValid = v.ok;
        }
      }
      res.component = draft.body.component;
      if (c.component && res.component !== c.component) res.expected = false;
      if (c.answer) {
        // The same data, the same page: the reference and the proposal each run as the composer would run them.
        const params = { month: "2026-10-01" };
        const ref = await executor.run(c.answer.ir, { manifest, params, today });
        const mine = v.ok && v.draft ? await executor.run(v.draft.body.data, { manifest, params, today }) : null;
        const m = mine ? answerMatches(ref.rows, mine.rows, c.answer.check) : { ok: false, why: "the proposal is not valid" };
        res.correct = m.ok;
        if (!m.ok) res.wrong = m.why;
      }
      current = v.ok ? v.draft : current;
      history.push({ role: "assistant", text: `Proposed ${res.component}` });
    } else if (r.type === "automation") {
      res.hostValid = validateAutomation(r.automation, manifest, { role: identity.role }).ok;
      res.message = `automation: ${localize(r.automation.title, identity.locale, manifest.defaultLocale)}`;
      history.push({ role: "assistant", text: res.message });
    } else {
      res.message =
        r.type === "ask" ? r.question : r.type === "limit" ? r.message : r.type === "answer" ? r.text : r.type === "theme" ? `theme: ${JSON.stringify(r.tokens)}` : r.message;
      history.push({ role: "assistant", text: res.message.slice(0, 400) });
    }
    res.latencyMs = Math.round(performance.now() - t0);
    results.push(res);
  }
  return { provider: opts.provider.name, at: new Date().toISOString(), results, usage: usage.events, recorder };
}
