import { type ReactNode, useId } from "react";
import {
  ARG_TYPES,
  blankArg,
  blankContext,
  blankField,
  blankIntent,
  blankResource,
  blankSlot,
  blankTerm,
  type ContractModel,
  FIELD_TYPES,
  type FieldModel,
  type Issues,
  POLICIES,
} from "./model";

/**
 * The contract as a form: dropdowns for types and policies, lists you add
 * to and remove from, and each problem shown next to the input it is about.
 * Every edit goes through `edit`, which hands a copy to change.
 */

export type Edit = (change: (draft: ContractModel) => void) => void;

function Text({
  label,
  value,
  onChange,
  issue,
  hint,
  placeholder,
  mono,
  wide,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  issue?: string;
  hint?: string;
  placeholder?: string;
  mono?: boolean;
  wide?: boolean;
}) {
  const id = useId();
  return (
    <div className={`cf-field${wide ? " cf-wide" : ""}`}>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className={mono ? "mono" : undefined}
        value={value}
        placeholder={placeholder}
        spellCheck={!mono}
        autoCapitalize="off"
        aria-invalid={issue ? true : undefined}
        aria-describedby={issue || hint ? `${id}-note` : undefined}
        onChange={(e) => onChange(e.target.value)}
      />
      {(issue || hint) && (
        <p id={`${id}-note`} className={issue ? "cf-issue" : "cf-hint"}>
          {issue ?? hint}
        </p>
      )}
    </div>
  );
}

function NumberInput({ label, value, onChange, issue, hint }: { label: string; value: number; onChange: (v: number) => void; issue?: string; hint?: string }) {
  const id = useId();
  return (
    <div className="cf-field cf-narrow">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="number"
        inputMode="numeric"
        value={Number.isFinite(value) ? value : ""}
        aria-invalid={issue ? true : undefined}
        aria-describedby={issue || hint ? `${id}-note` : undefined}
        onChange={(e) => onChange(e.target.valueAsNumber)}
      />
      {(issue || hint) && (
        <p id={`${id}-note`} className={issue ? "cf-issue" : "cf-hint"}>
          {issue ?? hint}
        </p>
      )}
    </div>
  );
}

function Select<T extends string>({
  label,
  value,
  onChange,
  choices,
  issue,
  hint,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  choices: readonly { value: T; label: string }[];
  issue?: string;
  hint?: string;
}) {
  const id = useId();
  return (
    <div className="cf-field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        value={value}
        aria-invalid={issue ? true : undefined}
        aria-describedby={issue || hint ? `${id}-note` : undefined}
        onChange={(e) => onChange(e.target.value as T)}
      >
        {choices.map((c) => (
          <option key={c.value} value={c.value}>
            {c.label}
          </option>
        ))}
      </select>
      {(issue || hint) && (
        <p id={`${id}-note`} className={issue ? "cf-issue" : "cf-hint"}>
          {issue ?? hint}
        </p>
      )}
    </div>
  );
}

function Check({ label, checked, onChange, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; hint?: string }) {
  const id = useId();
  return (
    <div className="cf-check">
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-describedby={hint ? `${id}-note` : undefined} />
      <label htmlFor={id}>{label}</label>
      {hint && (
        <p id={`${id}-note`} className="cf-hint">
          {hint}
        </p>
      )}
    </div>
  );
}

function Remove({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="cf-remove" onClick={onClick} aria-label={label} title={label}>
      Remove
    </button>
  );
}

function Section({ title, lede, children, issue, id }: { title: string; lede: string; children: ReactNode; issue?: string; id: string }) {
  return (
    <section className="cf-section" aria-labelledby={id}>
      <h3 id={id}>{title}</h3>
      <p className="cf-lede">{lede}</p>
      {issue && <p className="cf-issue">{issue}</p>}
      {children}
    </section>
  );
}

function FieldRow({ f, i, j, model, issues, edit }: { f: FieldModel; i: number; j: number; model: ContractModel; issues: Issues; edit: Edit }) {
  const at = `resources.${i}.fields.${j}`;
  const set = (change: (f: FieldModel) => void) => edit((d) => change(d.resources[i].fields[j]));
  const others = model.resources.filter((_, k) => k !== i).map((r) => ({ value: r.name, label: r.label.trim() || r.name }));
  return (
    <li className="cf-row">
      <Text label="Field" value={f.name} onChange={(v) => set((x) => void (x.name = v))} issue={issues[`${at}.name`]} mono placeholder="e.g. revenue" />
      <Select
        label="Type"
        value={f.type}
        choices={FIELD_TYPES}
        onChange={(v) =>
          set((x) => {
            x.type = v;
            if (v === "link" && !x.to) x.to = others[0]?.value ?? "";
          })
        }
      />
      {f.type === "link" ? (
        <Select label="Links to" value={f.to} choices={[{ value: "", label: "Choose…" }, ...others]} onChange={(v) => set((x) => void (x.to = v))} issue={issues[`${at}.to`]} />
      ) : f.type === "choice" ? (
        <Text label="Options" value={f.options} onChange={(v) => set((x) => void (x.options = v))} issue={issues[`${at}.options`]} placeholder="open, done" />
      ) : f.type === "number" ? (
        <Text label="Unit" value={f.unit} onChange={(v) => set((x) => void (x.unit = v))} placeholder="USD, kg, units" />
      ) : (
        <Text label="Shown as" value={f.label} onChange={(v) => set((x) => void (x.label = v))} placeholder={f.name.replace(/_/g, " ")} />
      )}
      {f.type === "number" || f.type === "choice" ? (
        <Text label="Shown as" value={f.label} onChange={(v) => set((x) => void (x.label = v))} placeholder={f.name.replace(/_/g, " ")} />
      ) : (
        <span className="cf-spacer" />
      )}
      <div className="cf-row-end">
        {(f.type === "text" || f.type === "choice") && <Check label="Model may see values" checked={f.share} onChange={(v) => set((x) => void (x.share = v))} />}
        <Remove label={`Remove field ${f.name || j + 1}`} onClick={() => edit((d) => void d.resources[i].fields.splice(j, 1))} />
      </div>
    </li>
  );
}

export function ContractForm({ model, issues, edit }: { model: ContractModel; issues: Issues; edit: Edit }) {
  const contextChoices = model.context.filter((c) => c.name);
  return (
    <div className="cf">
      <div className="cf-grid cf-app">
        <Text
          label="App name"
          value={model.app}
          onChange={(v) => edit((d) => void (d.app = v))}
          issue={issues.app}
          mono
          hint="Your product's id, used in keys and the review sheet."
        />
        <Text label="Contract version" value={model.version} onChange={(v) => edit((d) => void (d.version = v))} issue={issues.version} mono />
      </div>

      <Section
        id="cf-resources"
        title="Resources"
        lede="The records views may read, like orders or accounts. Everything not listed here is invisible to views and to the model. Each one has an id already."
        issue={issues.resources}
      >
        <ol className="cf-list">
          {model.resources.map((r, i) => (
            <li key={r.key} className="cf-card">
              <div className="cf-card-head">
                <span className="cf-badge">resource</span>
                <Remove label={`Remove resource ${r.name || i + 1}`} onClick={() => edit((d) => void d.resources.splice(i, 1))} />
              </div>
              <div className="cf-grid">
                <Text
                  label="Name"
                  value={r.name}
                  onChange={(v) =>
                    edit((d) => {
                      // Links follow a rename, so renaming never breaks them.
                      const old = d.resources[i].name;
                      d.resources[i].name = v;
                      for (const x of d.resources) for (const f of x.fields) if (f.type === "link" && f.to === old && old) f.to = v;
                    })
                  }
                  issue={issues[`resources.${i}.name`]}
                  mono
                  placeholder="orders"
                />
                <Text label="Called" value={r.label} onChange={(v) => edit((d) => void (d.resources[i].label = v))} placeholder="orders" hint="What users call it." />
                <NumberInput
                  label="Most rows"
                  value={r.cap}
                  onChange={(v) => edit((d) => void (d.resources[i].cap = v))}
                  issue={issues[`resources.${i}.cap`]}
                  hint="A view never reads more."
                />
              </div>
              <Text label="What one record is" value={r.describe} onChange={(v) => edit((d) => void (d.resources[i].describe = v))} placeholder="One delivered order line." wide />
              <h4 className="cf-sub">Fields</h4>
              {issues[`resources.${i}.fields`] && <p className="cf-issue">{issues[`resources.${i}.fields`]}</p>}
              <ul className="cf-rows">
                {r.fields.map((f, j) => (
                  <FieldRow key={f.key} f={f} i={i} j={j} model={model} issues={issues} edit={edit} />
                ))}
              </ul>
              <button type="button" className="btn btn-quiet btn-small" onClick={() => edit((d) => void d.resources[i].fields.push(blankField()))}>
                Add a field
              </button>
            </li>
          ))}
        </ol>
        <button type="button" className="btn btn-quiet btn-small" onClick={() => edit((d) => void d.resources.push(blankResource()))}>
          Add a resource
        </button>
      </Section>

      <Section
        id="cf-intents"
        title="Actions"
        lede="Writes a view may offer, each one calling a function your app already has. The model can put a button in a view, but your function runs it, with your checks."
      >
        <ol className="cf-list">
          {model.intents.map((it, i) => (
            <li key={it.key} className="cf-card">
              <div className="cf-card-head">
                <span className="cf-badge">action</span>
                <Remove label={`Remove action ${it.name || i + 1}`} onClick={() => edit((d) => void d.intents.splice(i, 1))} />
              </div>
              <div className="cf-grid">
                <Text label="Name" value={it.name} onChange={(v) => edit((d) => void (d.intents[i].name = v))} issue={issues[`intents.${i}.name`]} mono placeholder="note.add" />
                <Text label="Button label" value={it.label} onChange={(v) => edit((d) => void (d.intents[i].label = v))} placeholder="Add note" />
                <Select
                  label="When it runs"
                  value={it.policy}
                  choices={POLICIES}
                  onChange={(v) => edit((d) => void (d.intents[i].policy = v))}
                  issue={issues[`intents.${i}.policy`]}
                  hint={POLICIES.find((p) => p.value === it.policy)?.hint}
                />
                <NumberInput
                  label="Rows at once"
                  value={it.batch}
                  onChange={(v) => edit((d) => void (d.intents[i].batch = v))}
                  issue={issues[`intents.${i}.batch`]}
                  hint="Most rows one click acts on."
                />
              </div>
              <Text label="What it does" value={it.describe} onChange={(v) => edit((d) => void (d.intents[i].describe = v))} placeholder="Add a note to an account" wide />
              <div className="cf-checks">
                <Check label="Writes money (prices, payments)" checked={it.money} onChange={(v) => edit((d) => void (d.intents[i].money = v))} />
                <Check label="Deletes or overwrites data" checked={it.destructive} onChange={(v) => edit((d) => void (d.intents[i].destructive = v))} />
              </div>
              <h4 className="cf-sub">Arguments</h4>
              <ul className="cf-rows">
                {it.args.map((a, j) => (
                  <li key={a.key} className="cf-row cf-row-args">
                    <Text
                      label="Argument"
                      value={a.name}
                      onChange={(v) => edit((d) => void (d.intents[i].args[j].name = v))}
                      issue={issues[`intents.${i}.args.${j}.name`]}
                      mono
                      placeholder="body"
                    />
                    <Select label="Type" value={a.type} choices={ARG_TYPES} onChange={(v) => edit((d) => void (d.intents[i].args[j].type = v))} />
                    {a.type === "choice" ? (
                      <Text
                        label="Options"
                        value={a.options}
                        onChange={(v) => edit((d) => void (d.intents[i].args[j].options = v))}
                        issue={issues[`intents.${i}.args.${j}.options`]}
                        placeholder="low, high"
                      />
                    ) : a.type === "text" || a.type === "number" ? (
                      <NumberInput
                        label={a.type === "text" ? "Longest" : "Largest"}
                        value={a.max}
                        onChange={(v) => edit((d) => void (d.intents[i].args[j].max = v))}
                        hint={a.type === "text" ? "characters" : undefined}
                      />
                    ) : (
                      <span className="cf-spacer" />
                    )}
                    <div className="cf-row-end">
                      <Remove label={`Remove argument ${a.name || j + 1}`} onClick={() => edit((d) => void d.intents[i].args.splice(j, 1))} />
                    </div>
                  </li>
                ))}
              </ul>
              <button type="button" className="btn btn-quiet btn-small" onClick={() => edit((d) => void d.intents[i].args.push(blankArg()))}>
                Add an argument
              </button>
            </li>
          ))}
        </ol>
        <button type="button" className="btn btn-quiet btn-small" onClick={() => edit((d) => void d.intents.push(blankIntent()))}>
          Add an action
        </button>
      </Section>

      <Section
        id="cf-context"
        title="Page context"
        lede="Values a page passes to the views on it, like the month a user is looking at. A view can filter by them without the model seeing the value."
      >
        <ul className="cf-rows">
          {model.context.map((c, i) => (
            <li key={c.key} className="cf-row cf-row-3">
              <Text
                label="Key"
                value={c.name}
                onChange={(v) =>
                  edit((d) => {
                    const old = d.context[i].name;
                    d.context[i].name = v;
                    for (const s of d.slots) s.context = s.context.map((x) => (x === old && old ? v : x));
                  })
                }
                issue={issues[`context.${i}.name`]}
                mono
                placeholder="month"
              />
              <Text label="Called" value={c.label} onChange={(v) => edit((d) => void (d.context[i].label = v))} placeholder="the month in view" />
              <Text label="Format" value={c.describe} onChange={(v) => edit((d) => void (d.context[i].describe = v))} placeholder="YYYY-MM-01" />
              <div className="cf-row-end">
                <Remove label={`Remove context ${c.name || i + 1}`} onClick={() => edit((d) => void d.context.splice(i, 1))} />
              </div>
            </li>
          ))}
        </ul>
        <button type="button" className="btn btn-quiet btn-small" onClick={() => edit((d) => void d.context.push(blankContext()))}>
          Add a context key
        </button>
      </Section>

      <Section id="cf-slots" title="Slots" lede="The places in your app where views may appear. Nothing renders anywhere else." issue={issues.slots}>
        <ul className="cf-rows">
          {model.slots.map((s, i) => (
            <li key={s.key} className="cf-row cf-row-3">
              <Text label="Slot" value={s.name} onChange={(v) => edit((d) => void (d.slots[i].name = v))} issue={issues[`slots.${i}.name`]} mono placeholder="home.main" />
              <Text label="Called" value={s.label} onChange={(v) => edit((d) => void (d.slots[i].label = v))} placeholder="on the home page" />
              <Select
                label="Width"
                value={s.size}
                choices={[
                  { value: "wide", label: "Wide" },
                  { value: "narrow", label: "Narrow" },
                ]}
                onChange={(v) => edit((d) => void (d.slots[i].size = v))}
              />
              <div className="cf-row-end">
                {contextChoices.map((c) => (
                  <Check
                    key={c.key}
                    label={`Passes ${c.name}`}
                    checked={s.context.includes(c.name)}
                    onChange={(v) =>
                      edit((d) => {
                        const list = d.slots[i].context.filter((x) => x !== c.name);
                        d.slots[i].context = v ? [...list, c.name] : list;
                      })
                    }
                  />
                ))}
                <Remove label={`Remove slot ${s.name || i + 1}`} onClick={() => edit((d) => void d.slots.splice(i, 1))} />
              </div>
            </li>
          ))}
        </ul>
        <button type="button" className="btn btn-quiet btn-small" onClick={() => edit((d) => void d.slots.push(blankSlot()))}>
          Add a slot
        </button>
      </Section>

      <Section id="cf-glossary" title="Glossary" lede="Your business terms, so “revenue” means what your own screens mean by it.">
        <ul className="cf-rows">
          {model.glossary.map((g, i) => (
            <li key={g.key} className="cf-row cf-row-term">
              <Text label="Term" value={g.term} onChange={(v) => edit((d) => void (d.glossary[i].term = v))} issue={issues[`glossary.${i}.term`]} placeholder="revenue" />
              <Text
                label="Means"
                value={g.meaning}
                onChange={(v) => edit((d) => void (d.glossary[i].meaning = v))}
                issue={issues[`glossary.${i}.meaning`]}
                placeholder="Invoiced value excluding tax"
                wide
              />
              <div className="cf-row-end">
                <Remove label={`Remove term ${g.term || i + 1}`} onClick={() => edit((d) => void d.glossary.splice(i, 1))} />
              </div>
            </li>
          ))}
        </ul>
        <button type="button" className="btn btn-quiet btn-small" onClick={() => edit((d) => void d.glossary.push(blankTerm()))}>
          Add a term
        </button>
      </Section>
    </div>
  );
}
