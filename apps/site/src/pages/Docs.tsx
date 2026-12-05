import type { MouseEvent } from "react";
import { copyText } from "../Copy";
import { DOC_GROUPS, DOC_PAGES, findDoc } from "../docs";
import { isPlainClick, Link, navigate } from "../router";
import { usePageTitle } from "../usePageTitle";

export function Docs({ slug }: { slug: string }) {
  const doc = findDoc(slug);
  usePageTitle(doc ? `${doc.title} · Docs` : "Page not found");
  const at = doc ? DOC_PAGES.indexOf(doc) : -1;
  const prev = DOC_PAGES[at - 1];
  const next = DOC_PAGES[at + 1];

  // The article is rendered markdown, so its links and copy buttons are handled here.
  const onArticleClick = async (e: MouseEvent<HTMLElement>) => {
    const el = e.target as HTMLElement;
    const copy = el.closest<HTMLButtonElement>("button[data-copy]");
    if (copy) {
      const code = copy.parentElement?.querySelector("code")?.textContent ?? "";
      const ok = await copyText(code);
      copy.textContent = ok ? "Copied" : "Couldn't copy";
      setTimeout(() => {
        copy.textContent = "Copy";
      }, 1600);
      return;
    }
    const a = el.closest("a");
    const href = a?.getAttribute("href");
    // /demo/ is a separate static app, so it loads as a page, not a route.
    if (!a || !href?.startsWith("/") || href.startsWith("/demo/") || !isPlainClick(e)) return;
    e.preventDefault();
    navigate(href);
  };

  return (
    <div className="wrap docs">
      <details className="docs-menu">
        <summary>{doc?.title ?? "Docs"}</summary>
        <DocsNav current={doc?.slug} />
      </details>
      <aside className="docs-side">
        <DocsNav current={doc?.slug} />
      </aside>
      {doc ? (
        <>
          <div className="docs-main">
            {/* biome-ignore lint/a11y/useKeyWithClickEvents: delegates clicks; the links and buttons inside handle the keyboard themselves. */}
            {/* biome-ignore lint/security/noDangerouslySetInnerHtml: rendered from this repository's own markdown, never from user input. */}
            <article className="prose" onClick={onArticleClick} dangerouslySetInnerHTML={{ __html: doc.html }} />
            <nav className="docs-pager" aria-label="Previous and next page">
              {prev ? <Link to={prev.path}>← {prev.title}</Link> : <span />}
              {next && <Link to={next.path}>{next.title} →</Link>}
            </nav>
          </div>
          {doc.headings.length > 1 && (
            <nav className="docs-toc" aria-label="On this page">
              <p className="eyebrow">On this page</p>
              <ul>
                {doc.headings.map((h) => (
                  <li key={h.id}>
                    <Link to={`${doc.path}#${h.id}`}>{h.text}</Link>
                  </li>
                ))}
              </ul>
            </nav>
          )}
        </>
      ) : (
        <div className="docs-main prose">
          <h1>Page not found</h1>
          <p>
            There's no docs page at this address. <Link to="/docs">Start from the overview.</Link>
          </p>
        </div>
      )}
    </div>
  );
}

function DocsNav({ current }: { current?: string }) {
  return (
    <nav aria-label="Documentation">
      {DOC_GROUPS.map((group) => (
        <div key={group.title} className="docs-group">
          <p className="eyebrow">{group.title}</p>
          <ul>
            {group.pages.map((p) => (
              <li key={p.slug}>
                <Link to={p.path} aria-current={p.slug === current ? "page" : undefined}>
                  {p.title}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}
