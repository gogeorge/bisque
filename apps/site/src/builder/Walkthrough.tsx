import { useEffect, useMemo, useRef, useState } from "react";
import type { ReviewRecord } from "@bisque/cli/review";
import { buildReference, contractHash, toManifest } from "@bisque/contract";
import { PRODUCT } from "@bisque/core";
import { CopyButton } from "../Copy";
import { navigate, useLocation } from "../router";
import { ContractForm, type Edit } from "./ContractForm";
import { sampleRows } from "./data";
import { buildContract, checkModel, type ContractModel, contractCode, emptyModel, sampleModel } from "./model";
import { AskStep, Callout, DataStep, ReviewStep } from "./steps";

/**
 * The playground: adding Bisque to an app, in four steps, all in this page.
 * The contract is a form; what it builds is checked by the real
 * `defineBisque`, the view by the real validator, and the review sheet is
 * the CLI's own. No model and no server run here.
 */

const STEPS = [
  { id: "contract", title: "Describe your data", lede: "Write the contract: what views may read, what they may do, and where they may appear." },
  { id: "data", title: "See what stays", lede: "Your app already holds its records in the browser. Views run on them there." },
  { id: "ask", title: "Ask for a view", lede: "A user asks in plain words. The model answers with a spec. Your app checks it, runs it and describes it." },
  { id: "review", title: "Review and sign", lede: "A person reads what the contract exposes and signs it. Until then, it can't be pushed." },
] as const;
type StepId = (typeof STEPS)[number]["id"];

const STORE = "bisque.site.playground.v1";
type Saved = { model: ContractModel; signed: ReviewRecord | null };

function load(): Saved {
  try {
    const raw = localStorage.getItem(STORE);
    if (raw) {
      const s = JSON.parse(raw) as Partial<Saved>;
      if (s.model && Array.isArray(s.model.resources)) return { model: s.model, signed: s.signed ?? null };
    }
  } catch {
    // Private mode or old data: start from the sample.
  }
  return { model: sampleModel(), signed: null };
}

function save(s: Saved) {
  try {
    localStorage.setItem(STORE, JSON.stringify(s));
  } catch {
    // Not saved, but the page still works.
  }
}

export function Walkthrough() {
  const { searchParams } = useLocation();
  const step = (STEPS.find((s) => s.id === searchParams.get("step"))?.id ?? "contract") as StepId;
  const index = STEPS.findIndex((s) => s.id === step);
  const [{ model, signed }, setSaved] = useState<Saved>(load);
  const [codeTab, setCodeTab] = useState<"code" | "model">("code");
  const top = useRef<HTMLDivElement>(null);

  useEffect(() => save({ model, signed }), [model, signed]);

  const edit: Edit = (change) =>
    setSaved((s) => {
      const draft = structuredClone(s.model);
      change(draft);
      return { ...s, model: draft };
    });

  // Everything derived from the form, recomputed only when the form changes.
  const modelKey = JSON.stringify(model);
  // biome-ignore lint/correctness/useExhaustiveDependencies: modelKey is the model's value.
  const derived = useMemo(() => {
    const issues = checkModel(model);
    const built = buildContract(model);
    const manifest = built.ok ? toManifest(built.contract) : null;
    return { issues, built, manifest, code: contractCode(model), reference: manifest ? buildReference(manifest) : "", rows: sampleRows(model) };
  }, [modelKey]);
  const [hash, setHash] = useState("…");
  useEffect(() => {
    let live = true;
    if (derived.manifest) void contractHash(derived.manifest).then((h) => live && setHash(h));
    return () => void (live = false);
  }, [derived.manifest]);

  const valid = derived.built.ok;
  const go = (id: StepId) => {
    navigate(`/playground?step=${id}`);
    top.current?.scrollIntoView({ block: "start" });
    top.current?.focus({ preventScroll: true });
  };
  const issueCount = Object.keys(derived.issues).length;

  return (
    <div className="wt">
      <nav className="wt-steps" aria-label="Walkthrough steps">
        <ol>
          {STEPS.map((s, i) => (
            <li key={s.id}>
              <button
                type="button"
                aria-current={s.id === step ? "step" : undefined}
                disabled={!valid && i > 0}
                onClick={() => go(s.id)}
                data-done={i < index || (s.id === "review" && signed?.contractHash === hash) ? "" : undefined}
              >
                <span className="wt-num">{i + 1}</span>
                <span>{s.title}</span>
              </button>
            </li>
          ))}
        </ol>
      </nav>

      <div className="wt-panel" ref={top} tabIndex={-1}>
        <header className="wt-head">
          <p className="eyebrow">
            Step {index + 1} of {STEPS.length}
          </p>
          <h2>{STEPS[index].title}</h2>
          <p className="wt-lede">{STEPS[index].lede}</p>
        </header>

        {step === "contract" && (
          <div className="wt-contract">
            <div className="wt-contract-form">
              <div className="wt-start">
                <span className="wt-muted">Start from</span>
                <button type="button" className="link-button" onClick={() => setSaved({ model: sampleModel(), signed: null })}>
                  the Fernhill sample
                </button>
                <span className="wt-muted">or</span>
                <button type="button" className="link-button" onClick={() => setSaved({ model: emptyModel(), signed: null })}>
                  a blank contract
                </button>
              </div>
              <ContractForm model={model} issues={derived.issues} edit={edit} />
            </div>
            <aside className="wt-contract-side" aria-label="Your contract">
              <div className={`wt-status${valid ? " wt-status-ok" : ""}`} role="status">
                {valid ? (
                  <>
                    <strong>✓ A valid contract.</strong> {Object.keys(derived.manifest?.resources ?? {}).length} resources, {Object.keys(derived.manifest?.intents ?? {}).length}{" "}
                    actions, {Object.keys(derived.manifest?.slots ?? {}).length} slots.
                  </>
                ) : (
                  <>
                    <strong>{issueCount ? `${issueCount} thing${issueCount === 1 ? "" : "s"} to fix.` : "Not valid yet."}</strong> {!derived.built.ok && derived.built.message}
                  </>
                )}
              </div>
              <header className="demo-side-head wt-side-head">
                {/* biome-ignore lint/a11y/useSemanticElements: a pair of toggle buttons, not a form. */}
                <div className="demo-tabs" role="group" aria-label="Choose what to show">
                  <button type="button" aria-pressed={codeTab === "code"} onClick={() => setCodeTab("code")}>
                    {PRODUCT.configFile}
                  </button>
                  <button type="button" aria-pressed={codeTab === "model"} onClick={() => setCodeTab("model")} disabled={!valid}>
                    What the model reads
                  </button>
                </div>
                <CopyButton text={codeTab === "code" ? derived.code : derived.reference} className="wt-copy" />
              </header>
              {/* biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, so the keyboard has to be able to reach it. */}
              <pre className="demo-json wt-code" tabIndex={0}>
                {codeTab === "code" ? derived.code : derived.reference}
              </pre>
              <p className="demo-note">
                {codeTab === "code"
                  ? "The form writes this file. In your repository it changes in pull requests, like any code."
                  : "The model's whole view of your app: names, types and descriptions. Never a record."}
              </p>
            </aside>
          </div>
        )}

        {step !== "contract" && !valid && (
          <Callout tone="bad">
            <strong>The contract isn't valid yet.</strong> {!derived.built.ok && derived.built.message}{" "}
            <button type="button" className="link-button" onClick={() => go("contract")}>
              Fix it in step 1
            </button>
          </Callout>
        )}
        {step === "data" && valid && derived.manifest && <DataStep model={model} manifest={derived.manifest} rows={derived.rows} />}
        {step === "ask" && derived.built.ok && derived.manifest && (
          <AskStep key={modelKey} model={model} contract={derived.built.contract} manifest={derived.manifest} rows={derived.rows} hash={hash} />
        )}
        {step === "review" && valid && derived.manifest && (
          <ReviewStep model={model} manifest={derived.manifest} hash={hash} signed={signed} onSign={(r) => setSaved((s) => ({ ...s, signed: r }))} code={derived.code} />
        )}

        <footer className="wt-foot">
          {index > 0 ? (
            <button type="button" className="btn btn-quiet" onClick={() => go(STEPS[index - 1].id)}>
              ← {STEPS[index - 1].title}
            </button>
          ) : (
            <span />
          )}
          {index < STEPS.length - 1 && (
            <button type="button" className="btn" disabled={!valid} onClick={() => go(STEPS[index + 1].id)}>
              {STEPS[index + 1].title} →
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
