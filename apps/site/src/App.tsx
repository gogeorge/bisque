import { useEffect, useRef } from "react";
import { PRODUCT } from "@bisquejs/core";
import { logOut, useAccount } from "./account";
import { CONTACT_EMAIL, PRODUCT_REPO } from "./links";
import { Mark } from "./Mark";
import { Dashboard } from "./pages/Dashboard";
import { Docs } from "./pages/Docs";
import { Home } from "./pages/Home";
import { LogIn, SignUp } from "./pages/Auth";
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
                onClick={() => {
                  logOut();
                  navigate("/");
                }}
              >
                Log out
              </button>
            </>
          ) : (
            <a href={PRODUCT_REPO} className="btn btn-small">
              GitHub
            </a>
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
          <a href={PRODUCT_REPO}>GitHub</a>
          <a href={`mailto:${CONTACT_EMAIL}?subject=${PRODUCT.name}`}>Contact</a>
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

function Route({ path }: { path: string }) {
  if (path === "/") return <Home />;
  if (path === "/signup") return <SignUp />;
  if (path === "/login") return <LogIn />;
  if (path === "/docs" || path.startsWith("/docs/")) return <Docs slug={path.slice("/docs/".length)} />;
  if (path === "/dashboard" || path.startsWith("/dashboard/")) return <Dashboard path={path} />;
  if (path === "/playground") return <Playground />;
  return <NotFound />;
}

/** The dashboard is a preview with simulated accounts. The site no longer sends people to it, but its pages still open. */
const isDashboardPreview = (path: string) => /^\/(signup|login|dashboard)(\/|$)/.test(path);

export function App() {
  const { pathname, hash } = useLocation();
  const path = pathname.length > 1 ? pathname.replace(/\/$/, "") : pathname;
  const main = useRef<HTMLElement>(null);
  const first = useRef(true);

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
      {isDashboardPreview(path) && (
        <p className="preview-bar">
          <strong>Preview.</strong> Sign-up and login are simulated and stay in this browser. Keys are placeholders.
        </p>
      )}
      <Header />
      <main id="main" ref={main} tabIndex={-1}>
        <Route path={path} />
      </main>
      <Footer />
    </>
  );
}
