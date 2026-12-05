import { useEffect, useMemo, useState } from "react";
import { contractHash, sharedFieldKeys, toManifest } from "@crasi/bisque-contract";
import { memoryExecutor } from "@crasi/bisque-ir";
import { ArtifactBody, BisqueProvider, memoryArtifactStore } from "@crasi/bisque-react";
import { describeDraft, type Draft, validateDraft } from "@crasi/bisque-spec";
import { SAMPLE_MONTH, SAMPLE_PROMPTS, sampleContract, sampleStore } from "./sample";

const store = sampleStore();
const executor = memoryExecutor(() => store);
const artifacts = memoryArtifactStore();
const manifest = toManifest(sampleContract);
const identity = { tenant: "fernhill", user: "demo", role: "member", locale: "en" };
const theme = { accent: "#1a3fb8", surface: "#ffffff", ink: "#15191e", radius: "4px", font: "sans" };
const palette = ["#1a3fb8", "#b8623c", "#1f7a6e", "#a8820f", "#7a3e76", "#56606b"];
const context = { month: SAMPLE_MONTH };

const sharedValues = Object.fromEntries(
  sharedFieldKeys(manifest).map((key) => {
    const [resource, field] = key.split(".");
    return [key, (store as unknown as Record<string, Record<string, unknown>[]>)[resource].map((r) => r[field])];
  }),
);

/** The homepage's scripted run of a request, showing what crosses the contract and what stays. */
export default function LiveDemo() {
  const [picked, setPicked] = useState<string>(SAMPLE_PROMPTS[0].id);
  const [tab, setTab] = useState<"request" | "answer">("request");
  const [hash, setHash] = useState("…");
  useEffect(() => {
    void contractHash(manifest).then(setHash);
  }, []);

  const current = SAMPLE_PROMPTS.find((p) => p.id === picked) ?? SAMPLE_PROMPTS[0];
  // The same check a host runs on every proposal, whoever wrote it.
  const checked = useMemo(() => validateDraft(current.draft as unknown as Draft, manifest, { role: identity.role }), [current]);
  const description = useMemo(() => (checked.draft ? describeDraft(checked.draft, manifest, { locale: "en", context }) : null), [checked]);
  const request = {
    prompt: current.prompt,
    context: { page: "/", slot: "home.main", locale: "en", values: context },
    contract: { app: manifest.app, version: manifest.version, hash },
    history: [],
    sharedValues,
  };

  return (
    <BisqueProvider config={sampleContract} executor={executor} store={artifacts} identity={identity} theme={theme} palette={palette} page="/">
      <div className="demo">
        {/* biome-ignore lint/a11y/useSemanticElements: these buttons aren't a form, and a fieldset's legend can't sit in the row with them. */}
        <div className="demo-prompts" role="group" aria-label="Example requests">
          <span className="demo-prompts-label">A user asks</span>
          {SAMPLE_PROMPTS.map((p) => (
            <button type="button" key={p.id} className="demo-prompt" aria-pressed={p.id === picked} onClick={() => setPicked(p.id)}>
              {p.prompt}
            </button>
          ))}
        </div>

        <div className="demo-split">
          <section className="demo-side" aria-label="In the user's browser">
            <header className="demo-side-head">
              <span className="eyebrow">Your user's browser</span>
              <span className="demo-count">{store.orders.length} order records · 0 sent</span>
            </header>
            <h3 className="demo-title">{checked.draft?.body.title.en}</h3>
            <div className="demo-chart">{checked.draft && <ArtifactBody key={picked} draft={checked.draft} artifactId={null} context={context} />}</div>
            {description && (
              <div className="demo-describe">
                <p className="eyebrow">Your app's description, written by code</p>
                <p>{description.lines.join(" ")}</p>
                <dl>
                  <div>
                    <dt>Reads</dt>
                    <dd>{description.reads.join(", ")}</dd>
                  </div>
                  <div>
                    <dt>Changes</dt>
                    <dd>{description.changes.join(", ") || "nothing"}</dd>
                  </div>
                </dl>
              </div>
            )}
          </section>

          <div className="demo-boundary" aria-hidden="true">
            <span>contract</span>
          </div>

          <section className="demo-side demo-side-dark" aria-label="Crossing to the conductor">
            <header className="demo-side-head">
              <span className="eyebrow">The conductor and the model</span>
              {/* biome-ignore lint/a11y/useSemanticElements: a pair of toggle buttons, not a form. */}
              <div className="demo-tabs" role="group" aria-label="Choose what to show">
                <button type="button" aria-pressed={tab === "request"} onClick={() => setTab("request")}>
                  Received
                </button>
                <button type="button" aria-pressed={tab === "answer"} onClick={() => setTab("answer")}>
                  Sent back
                </button>
              </div>
            </header>
            {/* biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, so the keyboard has to be able to reach it. */}
            <pre className="demo-json" tabIndex={0}>
              {JSON.stringify(tab === "request" ? request : current.draft, null, 2)}
            </pre>
            <p className="demo-note">
              {tab === "request"
                ? "Account names are here because this contract marks them shareable. Prices, units and orders are not."
                : "A declarative spec. No code, no URLs, no records. Your app validates it before anything runs."}
            </p>
          </section>
        </div>
        <p className="demo-foot">The chart, validator and description on this page are the real ones. The answers are written in advance, so no model runs here.</p>
      </div>
    </BisqueProvider>
  );
}
