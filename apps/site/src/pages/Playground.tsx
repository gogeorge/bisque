import { lazy, Suspense } from "react";
import { usePageTitle } from "../usePageTitle";

const Walkthrough = lazy(() => import("../builder/Walkthrough").then((m) => ({ default: m.Walkthrough })));

/** Open to everyone: trying the product shouldn't need an account. */
export function Playground() {
  usePageTitle("Playground");
  return (
    <div className="wrap dash">
      <header className="wt-intro">
        <p className="eyebrow">Playground · no account needed</p>
        <h1>Add it to an app, in four steps</h1>
        <p className="lede">
          Describe your data, see what stays in the browser, ask for a view and sign the review. The contract checks, validator, charts and review sheet are the real ones. No model
          and no server run here, and your work stays in this browser.
        </p>
      </header>
      <Suspense fallback={<div className="demo-loading">Loading the playground…</div>}>
        <Walkthrough />
      </Suspense>
    </div>
  );
}
