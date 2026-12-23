import { useState } from "react";
import { sharedFieldKeys } from "@bisquejs/contract";
import { PRODUCT } from "@bisquejs/core";
import { attachContract, detachContract, HOSTED, recordPush, signContract } from "../backend";
import type { ContractModel } from "../builder/model";
import { sampleModel } from "../builder/model";
import { Callout, ReviewStep } from "../builder/steps";
import { readPlayground, savePlayground } from "../builder/store";
import { Link, navigate } from "../router";
import type { AppCtx } from "./AppPage";
import { appContractCode } from "./config";
import { CodePanel, Section, when } from "./ui";

const summary = (m: ContractModel) =>
  `${m.app} ${m.version}: ${m.resources.length} resource${m.resources.length === 1 ? "" : "s"}, ${m.intents.length} action${m.intents.length === 1 ? "" : "s"}, ${m.slots.length} slot${m.slots.length === 1 ? "" : "s"}`;

/** 1.4.2 → 1.4.3. The contract form only accepts three-number versions. */
export const nextPatch = (v: string) => {
  const [major = "0", minor = "0", patch = "0"] = v.split(".");
  return `${major}.${minor}.${Number(patch) + 1}`;
};

/** The contract gets the app's id, so tokens and the registry agree on it. */
const forApp = (m: ContractModel, id: string): ContractModel => ({ ...structuredClone(m), app: id });

export function ContractTab({ account, app, built, manifest, hash }: AppCtx) {
  const playground = readPlayground();
  const [confirm, setConfirm] = useState<"replace" | "edit" | "remove" | null>(null);

  const bring = (m: ContractModel, from: string) => attachContract(account.id, app.id, { model: forApp(m, app.id), review: null }, from);

  if (!app.contract) {
    return (
      <div className="set-stack">
        <Section
          title="Contract"
          lede={
            <>
              The contract says what views may read and do, and where they appear. Its file is <code>{PRODUCT.configFile}</code>.
            </>
          }
        >
          <div className="start-cards">
            {playground && (
              <div className="panel">
                <h3>From your playground</h3>
                <p className="panel-lede">{summary(playground.model)}</p>
                <button type="button" className="btn btn-small" onClick={() => bring(playground.model, "Added the contract from the playground")}>
                  Use this contract
                </button>
              </div>
            )}
            <div className="panel">
              <h3>Write one in the playground</h3>
              <p className="panel-lede">A form for your resources, actions and slots, with the real checks. Come back here to add it.</p>
              <Link to="/playground" className="btn btn-quiet btn-small">
                Open the playground
              </Link>
            </div>
            <div className="panel">
              <h3>Start from the sample</h3>
              <p className="panel-lede">Fernhill's accounts, products and orders. Change it later in the playground.</p>
              <button type="button" className="btn btn-quiet btn-small" onClick={() => bring(sampleModel(), "Added the sample contract")}>
                Use the sample
              </button>
            </div>
          </div>
        </Section>
      </div>
    );
  }

  const model = app.contract.model;
  const review = app.contract.review;
  const signedNow = !!hash && review?.contractHash === hash;
  const live = app.pushes[0];
  const pushedHere = !!hash && live?.hash === hash;
  const reused = app.pushes.find((p) => p.version === model.version && p.hash !== hash);
  const pushBlock = !built?.ok
    ? "Fix the contract first."
    : !hash
      ? "Working out the hash…"
      : pushedHere
        ? null
        : reused
          ? `Version ${model.version} was already pushed with a different contract. Bump the version, sign, then push.`
          : app.settings.requireSignature && !signedNow
            ? "Sign the review first. This app requires a signed review."
            : null;
  const playgroundDiffers = !!playground && JSON.stringify(playground.model) !== JSON.stringify(model);

  return (
    <div className="set-stack">
      <div className="set-cols">
        <Section title="Contract" lede={summary(model)}>
          {built && !built.ok && (
            <Callout tone="bad">
              <strong>With this app's settings, the contract isn't valid.</strong> {built.message}
            </Callout>
          )}
          {model.app !== app.id && (
            <Callout tone="info">
              The contract's app is <code>{model.app}</code>, and this app's id is <code>{app.id}</code>. Tokens name the app, so they have to match.{" "}
              <button
                type="button"
                className="link-button"
                onClick={() => attachContract(account.id, app.id, { model: { ...model, app: app.id }, review: null }, `Set the contract's app to ${app.id}`)}
              >
                Use {app.id}
              </button>
            </Callout>
          )}
          <dl className="contract-facts">
            <div>
              <dt>Resources</dt>
              <dd>{model.resources.map((r) => r.name).join(", ") || "None"}</dd>
            </div>
            <div>
              <dt>Actions</dt>
              <dd>{app.settings.features.actions ? model.intents.map((i) => i.name).join(", ") || "None" : "Off in Features"}</dd>
            </div>
            <div>
              <dt>Slots</dt>
              <dd>{model.slots.map((s) => s.name).join(", ") || "None"}</dd>
            </div>
            <div>
              <dt>The model may see</dt>
              <dd>{manifest ? sharedFieldKeys(manifest).join(", ") || "No values" : "—"}</dd>
            </div>
            <div>
              <dt>Hash</dt>
              <dd>
                <code>{hash ? `${hash.slice(0, 16)}…` : "—"}</code>
              </dd>
            </div>
          </dl>
          {confirm === null && (
            <div className="panel-actions">
              <button type="button" className="btn btn-quiet btn-small" onClick={() => setConfirm("edit")}>
                Edit in the playground
              </button>
              {playgroundDiffers && playground && (
                <button type="button" className="btn btn-quiet btn-small" onClick={() => setConfirm("replace")}>
                  Bring in the playground's version
                </button>
              )}
              <button type="button" className="link-button" onClick={() => setConfirm("remove")}>
                Remove the contract
              </button>
            </div>
          )}
          {confirm === "edit" && (
            <Callout tone="info">
              <p>This puts the contract in the playground{playgroundDiffers ? ", replacing what's there now" : ""}. When you're done, come back here and bring it in.</p>
              <div className="panel-actions">
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => {
                    savePlayground({ model, signed: review });
                    navigate("/playground");
                  }}
                >
                  Open in the playground
                </button>
                <button type="button" className="link-button" onClick={() => setConfirm(null)}>
                  Cancel
                </button>
              </div>
            </Callout>
          )}
          {confirm === "replace" && playground && (
            <Callout tone="info">
              <p>Replace this app's contract with the playground's ({summary(playground.model)})? The review will need signing again.</p>
              <div className="panel-actions">
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => {
                    bring(playground.model, "Brought in the playground's contract");
                    setConfirm(null);
                  }}
                >
                  Replace
                </button>
                <button type="button" className="link-button" onClick={() => setConfirm(null)}>
                  Cancel
                </button>
              </div>
            </Callout>
          )}
          {confirm === "remove" && (
            <Callout tone="bad">
              <p>Remove the contract from this app? Its push history stays.</p>
              <div className="panel-actions">
                <button
                  type="button"
                  className="btn btn-danger btn-small"
                  onClick={() => {
                    detachContract(account.id, app.id);
                    setConfirm(null);
                  }}
                >
                  Remove
                </button>
                <button type="button" className="link-button" onClick={() => setConfirm(null)}>
                  Cancel
                </button>
              </div>
            </Callout>
          )}
        </Section>
        <CodePanel
          title="What this writes"
          files={[{ name: PRODUCT.configFile, code: appContractCode(app) }]}
          note="The contract with this app's permissions and features applied. Changing those changes the hash, so the review needs signing again."
        />
      </div>

      <Section title="Review" lede="A named person reads what the contract exposes and signs it. Settings that change the contract need a new signature.">
        {built?.ok && manifest && hash ? (
          <ReviewStep
            key={hash}
            model={model}
            manifest={manifest}
            hash={hash}
            signed={review}
            signer={account.name}
            fixedSigner={HOSTED}
            code={appContractCode(app)}
            onSign={(r) => (r ? signContract(account.id, app.id, r) : attachContract(account.id, app.id, { model, review: null }, "Removed the review signature"))}
            next={<p>You can push this version below.</p>}
          />
        ) : (
          <p className="panel-lede">{built?.ok ? "Reading the contract…" : "Fix the contract to see its review sheet."}</p>
        )}
      </Section>

      <Section
        title="Push"
        lede={
          <>
            Publishes the contract's names and schemas to the conductor, like <code>{PRODUCT.cli} push</code>. No records are sent.
          </>
        }
      >
        <div className="push-row">
          {pushedHere ? (
            <p className="wt-check">
              ✓ Version {model.version} is live, pushed by {live?.by}.
            </p>
          ) : (
            <>
              <button
                type="button"
                className="btn"
                disabled={!!pushBlock}
                aria-describedby="push-why"
                onClick={() => hash && recordPush(account.id, app.id, { version: model.version, hash }, manifest)}
              >
                Push {model.version}
              </button>
              <p id="push-why" className="cf-hint">
                {pushBlock ?? (signedNow ? "Signed for this exact contract." : "Not signed. This development app allows that; production apps don't.")}
              </p>
              {reused && built?.ok && (
                <button
                  type="button"
                  className="btn btn-quiet btn-small"
                  onClick={() =>
                    attachContract(
                      account.id,
                      app.id,
                      { model: { ...model, version: nextPatch(model.version) }, review: null },
                      `Bumped the contract to ${nextPatch(model.version)}`,
                    )
                  }
                >
                  Bump to {nextPatch(model.version)}
                </button>
              )}
            </>
          )}
        </div>
        {app.pushes.length > 0 && (
          <table className="push-table">
            <caption className="eyebrow">History</caption>
            <thead>
              <tr>
                <th scope="col">Version</th>
                <th scope="col">Hash</th>
                <th scope="col">By</th>
                <th scope="col">When</th>
              </tr>
            </thead>
            <tbody>
              {app.pushes.map((p) => (
                <tr key={p.at}>
                  <td>{p.version}</td>
                  <td>
                    <code>{p.hash.slice(0, 12)}</code>
                  </td>
                  <td>{p.by}</td>
                  <td>{when(p.at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
    </div>
  );
}
