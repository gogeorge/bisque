import { useMemo, useState } from "react";
import { PRODUCT } from "@bisquejs/core";
import { BisqueCommandPalette, BisqueNav, BisquePage, BisqueProvider, BisqueSlot, useBisque, useBisqueHook, useBisqueLayout } from "@bisquejs/react";
import { contract, derivedResources, DEMO_TODAY, monthTableSalesTotal, type Store } from "@bisquejs/fixture-4caster";
import { describeAutomation } from "@bisquejs/spec";
import {
  actions,
  allRecords,
  artifactStore,
  ARTIFACTS_KEY,
  AUTOMATIONS_KEY,
  bisqueIntents,
  clearInbox,
  conductor,
  deleteAutomation,
  executor,
  INBOX_KEY,
  MONTHS,
  readUser,
  runAutomationNow,
  saveAutomation,
  signInAs,
  useAutomations,
  useHost,
  USERS,
} from "./host";
import { Inspector } from "./inspector/Inspector";

const INTRO_KEY = "bisque.demo.intro-closed";

/** Only in the hosted build: what this page is, for someone who arrived from a link. */
function HostedIntro() {
  const [closed, setClosed] = useState(() => {
    try {
      return localStorage.getItem(INTRO_KEY) === "1";
    } catch {
      return false;
    }
  });
  if (closed) return null;
  return (
    <div className="hosted-intro" role="note">
      <p>
        <strong>This is 4caster, a sample sales app with {PRODUCT.name} added.</strong> Under the month table, press <b>✦ Add with AI</b> and pick a suggestion, or try{" "}
        <i>“Sankey of sales by key account”</i>, then <i>“only Metro and TABAC, in pieces”</i>. <b>+ Add a page</b> takes <i>“Draft a 10% campaign for lots expiring in 30 days”</i>
        . <i>“Email me expiring lots every Monday”</i> makes an automation; run it from <b>Automations</b>. The <b>Inspector</b> (bottom left) shows every request and that no
        record left. A scripted stand-in plays the model, so it knows these requests and a few more.
      </p>
      <div className="hosted-intro-actions">
        <a href="/">← {PRODUCT.name}</a>
        <button
          type="button"
          aria-label="Close"
          onClick={() => {
            try {
              localStorage.setItem(INTRO_KEY, "1");
            } catch {
              // Private mode: it closes for this visit only.
            }
            setClosed(true);
          }}
        >
          ×
        </button>
      </div>
    </div>
  );
}

type Route = { page: "month" } | { page: "campaigns" } | { page: "automations" } | { page: "bisque"; id: string };

const ron = (n: number) => n.toLocaleString("ro-RO", { maximumFractionDigits: 0 });
const monthLabel = (m: string, locale: string) => new Date(`${m}T00:00:00Z`).toLocaleDateString(locale, { month: "short", year: "numeric", timeZone: "UTC" });

export function App() {
  const [userId, setUserId] = useState(readUser);
  const [locale, setLocale] = useState(USERS[userId].locale);
  const [route, setRoute] = useState<Route>({ page: "month" });
  const [month, setMonth] = useState("2026-10-01");
  const [productId, setProductId] = useState<string | null>(null);
  const identity = useMemo(() => ({ ...USERS[userId], locale }), [userId, locale]);

  const switchUser = (u: string) => {
    signInAs(u);
    setUserId(u);
    setLocale(USERS[u].locale);
    location.reload();
  };

  return (
    <BisqueProvider
      config={contract}
      executor={executor}
      store={artifactStore}
      conductor={conductor}
      intents={bisqueIntents as never}
      navigation={{
        "open.product": ({ productId }) => {
          setRoute({ page: "month" });
          setProductId(String(productId));
        },
        "open.month": ({ month }) => {
          setRoute({ page: "month" });
          setMonth(String(month));
        },
      }}
      identity={identity}
      today={DEMO_TODAY}
      page={route.page === "month" ? "/" : route.page === "campaigns" ? "/campaigns" : "/x"}
      theme={{ accent: "#2f7d4f", surface: "#ffffff", ink: "#1d2420", radius: "8px", font: "sans" }}
      onAutomationApply={(automation, { replaces }) => saveAutomation(identity, automation, replaces)}
      palette={["#2f7d4f", "#d08a2e", "#3d6fb6", "#b5476b", "#7b5cc4", "#8a8f2a", "#2d97a6", "#9c5a3c"]}
    >
      {__IN_PAGE__ && <HostedIntro />}
      <div className="app">
        <aside className="sidebar">
          <div className="brand">4caster</div>
          <nav aria-label="Main">
            <button type="button" className={route.page === "month" ? "active" : ""} onClick={() => setRoute({ page: "month" })}>
              Month
            </button>
            <button type="button" className={route.page === "campaigns" ? "active" : ""} onClick={() => setRoute({ page: "campaigns" })}>
              Campaigns
            </button>
            <button type="button" className={route.page === "automations" ? "active" : ""} onClick={() => setRoute({ page: "automations" })}>
              Automations
            </button>
            <div className="nav-sep">Added</div>
            <BisqueNav
              slot="nav.primary"
              current={route.page === "bisque" ? route.id : null}
              onSelect={(id) => setRoute({ page: "bisque", id })}
              context={{ month }}
              renderItem={(it) => (
                <button type="button" className={it.active ? "active" : ""} onClick={it.select}>
                  {it.label}
                </button>
              )}
            />
          </nav>
          <div className="sidebar-foot">
            <label>
              User{" "}
              <select value={userId} onChange={(e) => switchUser(e.target.value)}>
                <option value="ana">Ana (member)</option>
                <option value="mihai">Mihai (admin)</option>
              </select>
            </label>
            <label>
              Language{" "}
              <select value={locale} onChange={(e) => setLocale(e.target.value)}>
                <option value="en">EN</option>
                <option value="ro">RO</option>
              </select>
            </label>
            <div className="muted">Model: {__MODEL_LABEL__}</div>
            <button
              type="button"
              className="link"
              onClick={() => {
                for (const k of [ARTIFACTS_KEY, AUTOMATIONS_KEY, INBOX_KEY]) localStorage.removeItem(k);
                location.reload();
              }}
            >
              Reset added views
            </button>
            <a className="link" href={`${import.meta.env.BASE_URL}playground.html`}>
              Open the playground →
            </a>
          </div>
        </aside>
        <main>
          {route.page === "month" && <MonthView month={month} setMonth={setMonth} openProduct={setProductId} />}
          {route.page === "campaigns" && <Campaigns />}
          {route.page === "automations" && <Automations user={identity} />}
          {route.page === "bisque" && <BisquePage slot="nav.primary" id={route.id} context={{ month }} />}
        </main>
        {productId && route.page === "month" && <DetailPanel productId={productId} month={month} onClose={() => setProductId(null)} />}
      </div>
      <Inspector getRecords={allRecords} />
      <BisqueCommandPalette />
    </BisqueProvider>
  );
}

function AddButton({ slot, context }: { slot: string; context: Record<string, unknown> }) {
  const b = useBisque();
  return (
    <button type="button" className="btn primary" onClick={() => b.openComposer({ slot, context })}>
      ✦ Add with AI
    </button>
  );
}

function MonthView({ month, setMonth, openProduct }: { month: string; setMonth: (m: string) => void; openProduct: (id: string) => void }) {
  const s = useHost();
  const { locale } = useBisque();
  const rows = useMemo(() => monthRows(s, month), [s, month]);
  const total = useMemo(() => monthTableSalesTotal(s, month), [s, month]);
  // Add-ons (Bisque Turbo) may add columns and row colours to this table and reorder this page; the host draws them.
  const extra = useBisqueHook("table.month.columns", rows);
  const tones = useBisqueHook("table.month.rowRules", rows);
  const layout = useBisqueLayout("page.month");
  const sections = (layout?.order ?? ["table", "added"]).filter((x) => !layout?.hidden.includes(x));
  const table = (
    <div className="card" key="table">
      <table className="grid">
        <thead>
          <tr>
            <th>Product</th>
            {s.key_accounts.map((k) => (
              <th key={k.id} className="num">
                {k.name}
              </th>
            ))}
            <th className="num">Pieces</th>
            <th className="num">Sales (RON)</th>
            {extra.map((c) => (
              <th key={c.addonId} className="num" data-bisque-hook={c.addonId}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const tone = tones.map((c) => c.values[i]).find((v) => v === "ok" || v === "warn" || v === "bad");
            return (
              <tr key={r.id} onClick={() => openProduct(r.id)} className={`clickable${tone ? ` tone-${tone}` : ""}`}>
                <td>{r.name}</td>
                {s.key_accounts.map((k) => (
                  <td key={k.id} className="num">
                    {r.byAccount[k.id] ? r.byAccount[k.id].toLocaleString(locale) : "·"}
                  </td>
                ))}
                <td className="num">{r.pieces.toLocaleString(locale)}</td>
                <td className="num">{ron(r.value)}</td>
                {extra.map((c) => (
                  <td key={c.addonId} className="num">
                    {typeof c.values[i] === "number" ? (c.values[i] as number).toLocaleString(locale) : (c.values[i] ?? "·")}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr>
            <td>Total</td>
            {s.key_accounts.map((k) => (
              <td key={k.id} />
            ))}
            <td className="num">{rows.reduce((a, r) => a + r.pieces, 0).toLocaleString(locale)}</td>
            <td className="num" data-testid="month-total">
              {ron(total)}
            </td>
            {extra.map((c) => (
              <td key={c.addonId} />
            ))}
          </tr>
        </tfoot>
      </table>
    </div>
  );
  const added = <BisqueSlot key="added" id="month.below-table" context={{ month }} />;
  return (
    <>
      <header className="page-head">
        <h1>Month</h1>
        <div className="tabs" role="tablist">
          {MONTHS.map((m) => (
            <button type="button" key={m} role="tab" aria-selected={m === month} className={m === month ? "active" : ""} onClick={() => setMonth(m)}>
              {monthLabel(m, locale)}
            </button>
          ))}
        </div>
        <AddButton slot="month.below-table" context={{ month }} />
      </header>
      {sections.map((x) => (x === "table" ? table : added))}
    </>
  );
}

function monthRows(s: Store, month: string) {
  const sales = derivedResources.sales(s).filter((x) => x.month === month);
  return s.products
    .map((p) => {
      const mine = sales.filter((x) => x.product_id === p.id);
      const byAccount: Record<string, number> = {};
      for (const x of mine) byAccount[x.key_account_id] = (byAccount[x.key_account_id] ?? 0) + x.qty_pieces;
      return { id: p.id, name: p.name, byAccount, pieces: mine.reduce((a, x) => a + x.qty_pieces, 0), value: mine.reduce((a, x) => a + x.value_ron, 0) };
    })
    .filter((r) => r.pieces > 0);
}

function DetailPanel({ productId, month, onClose }: { productId: string; month: string; onClose: () => void }) {
  const s = useHost();
  const p = s.products.find((x) => x.id === productId);
  const [note, setNote] = useState("");
  if (!p) return null;
  const notes = s.notes.filter((n) => n.product_id === productId);
  const lots = s.stock_lots.filter((l) => l.product_id === productId);
  return (
    <aside className="detail" aria-label={`Product ${p.name}`}>
      <div className="detail-head">
        <h2>{p.name}</h2>
        <button type="button" className="link" onClick={onClose} aria-label="Close">
          ×
        </button>
      </div>
      <dl className="facts">
        <dt>Brand</dt>
        <dd>{p.brand ?? "—"}</dd>
        <dt>Pieces per box</dt>
        <dd>{p.pieces_per_box}</dd>
        <dt>Lead time</dt>
        <dd>{p.lead_time_days} days</dd>
        <dt>Lots</dt>
        <dd>{lots.map((l) => `${l.qty_pieces} pcs → ${l.expiry_date}`).join(", ") || "—"}</dd>
      </dl>
      <h3>Notes</h3>
      {notes.length ? (
        <ul>
          {notes.map((n) => (
            <li key={n.id}>{n.body}</li>
          ))}
        </ul>
      ) : (
        <p className="muted">No notes.</p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (note.trim()) {
            void actions["note.add"]({ productId, body: note, kind: "general" }, null as never);
            setNote("");
          }
        }}
      >
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note" />
        <button type="submit" className="btn">
          Add
        </button>
      </form>
      <BisqueSlot id="product.detail" context={{ month, productId }} />
    </aside>
  );
}

function Campaigns() {
  const s = useHost();
  const { locale } = useBisque();
  const name = (id: string) => s.products.find((p) => p.id === id)?.name ?? id;
  return (
    <>
      <header className="page-head">
        <h1>Campaigns</h1>
        <span />
        <AddButton slot="campaigns.side" context={{}} />
      </header>
      <div className="two-col">
        <div className="card">
          <table className="grid">
            <thead>
              <tr>
                <th>Name</th>
                <th>Type</th>
                <th>Products</th>
                <th>From</th>
                <th>To</th>
                <th className="num">Discount</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {[...s.campaigns].reverse().map((c) => (
                <tr key={c.id}>
                  <td>{c.name}</td>
                  <td>{c.type}</td>
                  <td>{c.product_ids.map(name).join(", ")}</td>
                  <td>{new Date(c.date_from).toLocaleDateString(locale)}</td>
                  <td>{new Date(c.date_to).toLocaleDateString(locale)}</td>
                  <td className="num">{c.discount_pct != null ? `${c.discount_pct}%` : "—"}</td>
                  <td>
                    <span className={`pill ${c.status}`}>{c.status}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <BisqueSlot id="campaigns.side" />
      </div>
    </>
  );
}

/**
 * What 4caster's own settings page for automations would be: the user's
 * saved rules, run by the host, and where their messages land. Run now plays
 * the scheduler's part, on the demo's data as of its fixed today.
 */
function Automations({ user }: { user: (typeof USERS)[string] }) {
  const { manifest, locale, openComposer } = useBisque();
  const { automations, inbox } = useAutomations();
  const mine = automations.filter((a) => a.owner === user.user);
  const myInbox = inbox.filter((m) => m.to === user.user);
  const [busy, setBusy] = useState<string | null>(null);
  return (
    <section className="automations">
      <header className="page-head">
        <h1>Automations</h1>
        <button type="button" className="btn primary" onClick={() => openComposer({ context: {}, prompt: "Email me expiring lots every Monday" })}>
          ✦ New automation
        </button>
      </header>
      {mine.length === 0 && <p className="muted">None yet. Ask the composer for one, such as “email me expiring lots every Monday”.</p>}
      {mine.map((a) => {
        const d = describeAutomation(a.automation, manifest, { locale });
        return (
          <article key={a.id} className="card automation" data-automation={a.id}>
            <h3>{d.title}</h3>
            {d.lines.map((l, i) => (
              <p key={i} className="muted">
                {l}
              </p>
            ))}
            <p className="muted">
              Last run:{" "}
              {a.state.lastRunAt
                ? `${new Date(a.state.lastRunAt).toLocaleString(locale)} · ${a.state.lastStatus}${a.state.lastCount !== undefined ? ` (${a.state.lastCount})` : ""}`
                : "never"}
              {a.state.lastMessage && ` · ${a.state.lastMessage}`}
            </p>
            <div className="automation-actions">
              <button
                type="button"
                className="btn"
                disabled={busy === a.id}
                onClick={async () => {
                  setBusy(a.id);
                  try {
                    await runAutomationNow(a.id, user);
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                Run now
              </button>
              <button type="button" className="btn" onClick={() => openComposer({ context: {}, automation: { id: a.id, automation: a.automation } })}>
                Revise
              </button>
              <button type="button" className="btn" onClick={() => deleteAutomation(a.id)}>
                Delete
              </button>
            </div>
          </article>
        );
      })}
      <h2>Inbox</h2>
      <p className="muted">Stands in for email: what the automations sent you.</p>
      {myInbox.length === 0 && <p className="muted">Empty.</p>}
      {myInbox.map((m) => (
        <article key={m.id} className="card inbox-item" aria-label={m.message?.title ?? m.alert?.title}>
          {m.message && (
            <>
              <h3>{m.message.title}</h3>
              <p className="muted">
                {m.message.rows.length} {m.message.rows.length === 1 ? "row" : "rows"}
                {m.message.more ? `, ${m.message.more} more next time` : ""} · {new Date(m.at).toLocaleString(locale)}
              </p>
              <table className="grid">
                <thead>
                  <tr>
                    {m.message.columns.map((c) => (
                      <th key={c.field}>{c.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {m.message.rows.map((r, i) => (
                    <tr key={i}>
                      {m.message?.columns.map((c) => (
                        <td key={c.field}>{String(r[c.field] ?? "")}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {m.message.sections?.map((sec, si) => (
                <section key={si}>
                  <h4>{sec.title}</h4>
                  <table className="grid">
                    <thead>
                      <tr>
                        {sec.columns.map((c) => (
                          <th key={c.field}>{c.label}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {sec.rows.map((r, i) => (
                        <tr key={i}>
                          {sec.columns.map((c) => (
                            <td key={c.field}>{String(r[c.field] ?? "")}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {sec.more > 0 && <p className="muted">and {sec.more} more</p>}
                </section>
              ))}
            </>
          )}
          {m.alert && (
            <>
              <h3>
                {m.alert.kind === "broken" ? "An automation stopped" : "An automation keeps failing"}: {m.alert.title}
              </h3>
              <p className="muted">{m.alert.message}</p>
            </>
          )}
        </article>
      ))}
      {myInbox.length > 0 && (
        <button type="button" className="link" onClick={clearInbox}>
          Clear inbox
        </button>
      )}
    </section>
  );
}
