import { useEffect, useRef } from "react";
import { PRODUCT } from "@bisquejs/core";
import { useAccount } from "./account";
import { HOSTED, logOut, setProblem, useProblem } from "./backend";
import { Mark } from "./Mark";
import { Dashboard } from "./pages/Dashboard";
import { Docs } from "./pages/Docs";
import { Home } from "./pages/Home";
import { LogIn, SignUp } from "./pages/Auth";
import { Forgot, Invite, Reset, Verify } from "./pages/AccountLinks";
import { Playground } from "./pages/Playground";
import { Link, navigate, useLocation } from "./router";

function Header() {
  const account = useAccount();
  return (
    <header className="site-head">
      <div className="wrap site-head-row">
        <Link to="/" className="brand">
          <Mark />
          {PRODUCT.name}
        </Link>
        <nav className="site-nav" aria-label="Main">
          <Link to="/playground">Playground</Link>
          <Link to="/docs">Docs</Link>
          <Link to="/docs/security" className="hide-narrow">
            Security
          </Link>
          {account ? (
            <>
              <Link to="/dashboard">Dashboard</Link>
              <Link to="/dashboard/account" className="hide-narrow" aria-label={`Account settings for ${account.name}`}>
                {account.name.split(" ")[0]}
              </Link>
              <button
                type="button"
                className="link-button"
                onClick={async () => {
                  await logOut();
                  navigate("/");
                }}
              >
                Log out
              </button>
            </>
          ) : (
            <>
              <Link to="/login">Log in</Link>
              <Link to="/signup" className="btn btn-small">
                Sign up
              </Link>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}

function Footer() {
  return (
    <footer className="site-foot">
      <div className="wrap site-foot-row">
        <span>{PRODUCT.name} is a working name.</span>
        <nav aria-label="Footer">
          <Link to="/playground">Playground</Link>
          <Link to="/docs/quickstart">Quickstart</Link>
          <Link to="/docs/contract">Contract</Link>
          <Link to="/docs/security">Security</Link>
          <Link to="/docs/operations">Limits</Link>
        </nav>
      </div>
    </footer>
  );
}

function NotFound() {
  return (
    <div className="wrap narrow-page">
      <h1>This page doesn't exist</h1>
      <p>It may have moved, or the link may be wrong.</p>
      <p>
        <Link to="/" className="btn">
          Back to the homepage
        </Link>
      </p>
    </div>
  );
}

function Problem() {
  const problem = useProblem();
  if (!problem) return null;
  return (
    <div className="problem-bar" role="alert">
      {problem}{" "}
      <button type="button" className="link-button" onClick={() => setProblem(null)}>
        Dismiss
      </button>
    </div>
  );
}

function Route({ path }: { path: string }) {
  if (path === "/") return <Home />;
  if (path === "/signup") return <SignUp />;
  if (path === "/login") return <LogIn />;
  if (HOSTED) {
    if (path === "/verify") return <Verify />;
    if (path === "/forgot") return <Forgot />;
    if (path === "/reset") return <Reset />;
    if (path === "/invite") return <Invite />;
  }
  if (path === "/docs" || path.startsWith("/docs/")) return <Docs slug={path.slice("/docs/".length)} />;
  if (path === "/dashboard" || path.startsWith("/dashboard/")) return <Dashboard path={path} />;
  if (path === "/playground") return <Playground />;
  return <NotFound />;
}

export function App() {
  const { pathname, hash } = useLocation();
  const path = pathname.length > 1 ? pathname.replace(/\/$/, "") : pathname;
  const main = useRef<HTMLElement>(null);
  const first = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a problem belongs to the page it happened on.
  useEffect(() => () => setProblem(null), [path]);

  // A new page: start at the top, or at the linked section, and move focus so screen readers follow.
  // biome-ignore lint/correctness/useExhaustiveDependencies: path is what makes this a new page, though the effect doesn't read it.
  useEffect(() => {
    const target = hash ? document.getElementById(decodeURIComponent(hash.slice(1))) : null;
    if (target) target.scrollIntoView();
    else window.scrollTo(0, 0);
    if (first.current) first.current = false;
    else main.current?.focus({ preventScroll: true });
  }, [path, hash]);

  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      {!HOSTED && (
        <p className="preview-bar">
          <strong>Preview.</strong> Sign-up and login are simulated and stay in this browser. Keys are placeholders.
        </p>
      )}
      <Header />
      <Problem />
      <main id="main" ref={main} tabIndex={-1}>
        <Route path={path} />
      </main>
      <Footer />
    </>
  );
}
