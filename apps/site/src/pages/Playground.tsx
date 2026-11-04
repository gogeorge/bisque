import { lazy, Suspense, useEffect } from "react";
import { useAccount } from "../account";
import { navigate } from "../router";
import { usePageTitle } from "../usePageTitle";

const LiveDemo = lazy(() => import("../demo/LiveDemo"));

export function Playground() {
  const account = useAccount();
  usePageTitle("Playground");
  useEffect(() => {
    if (!account) navigate(`/login?next=${encodeURIComponent("/playground")}`, { replace: true });
  }, [account]);
  if (!account) return null;

  return (
    <div className="wrap dash">
      <header className="dash-head">
        <div>
          <p className="eyebrow">Example app</p>
          <h1>Playground</h1>
        </div>
      </header>
      <Suspense fallback={<div className="demo-loading">Loading the example…</div>}>
        <LiveDemo />
      </Suspense>
    </div>
  );
}
