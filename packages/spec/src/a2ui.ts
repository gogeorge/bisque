import { own, problem, type Problem, type Role } from "@bisque/core";
import type { ContractManifest } from "@bisque/contract";
import { previousPeriod, type Column, type Executor, type IR, type Row } from "@bisque/ir";
import { evalArgs } from "./args";
import { describeDraft, localize } from "./describe";
import { formatCell, inferFormat, type Fmt } from "./format";
import type { Draft, Spec } from "./schema";
import { validateDraft } from "./validate";

/**
 * Bisque views as A2UI surfaces, so any A2UI renderer (an agent's chat, a
 * mobile client) can show them, and A2UI button presses back as Bisque
 * intent calls.
 *
 * The view's query runs here, inside the host, after the host's validation
 * with the user's role: the surface carries results, never the query, and
 * nothing in it can widen what the user may read. A press comes back as a
 * name and a row key only; the host recomputes the arguments from its own
 * rows and runs them through its intent runner (schema, role, confirm).
 *
 * The rows go to whatever renders the surface. Send it only to a renderer
 * you trust as you trust your own pages: if a model can read that
 * conversation, it can read those rows.
 *
 * Written from secondary descriptions of A2UI v1.0, not the spec text.
 * Every guess about the wire format is in {@link A2UI_WIRE}; override any
 * part with the `wire` option when your renderer expects otherwise.
 */
export type A2UIWire = {
  /** Sent as `version` on every message; null leaves it out. */
  version: string | null;
  /** The basic catalog's id, for createSurface. */
  catalogId: string;
  /** A value read from the data model at render (or press) time. */
  bind: (path: string) => unknown;
  /** A button's action. */
  action: (name: string, context: Record<string, unknown>) => unknown;
  /** Property names that differ between versions. */
  props: { text: string; textVariant: string; child: string; children: string; label: string; value: string; options: string };
};

export const A2UI_WIRE: A2UIWire = {
  version: "v1.0",
  catalogId: "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
  bind: (path) => ({ "@path": path }),
  action: (name, context) => ({ name, context }),
  props: { text: "text", textVariant: "variant", child: "child", children: "children", label: "label", value: "value", options: "options" },
};

export type A2UIComponent = { id: string; component: string; [prop: string]: unknown };
export type A2UIMessage = Record<string, unknown>;

/** The action names a Bisque surface sends back. */
export const A2UI_ACTIONS = { act: "bisque.act", submit: "bisque.submit" } as const;

export type A2UIOptions = {
  manifest: ContractManifest;
  locale: string;
  /** The saved artifact's id: actions carry it back, so a press is checked against the view it came from. */
  artifactId: string;
  surfaceId?: string;
  /** Charts are not in A2UI's basic catalog. Default: shown as a table of their data. With a component, sent to your own catalog. */
  charts?: "table" | { component: string; catalogId?: string };
  /** Rows sent at most; the surface says when there are more. Default 50. */
  maxRows?: number;
  wire?: Partial<A2UIWire>;
};

/** RFC 6901: "~" and "/" inside a key are escaped. */
const ptr = (...parts: (string | number)[]) => `/${parts.map((p) => String(p).replace(/~/g, "~0").replace(/\//g, "~1")).join("/")}`;

const COMPARE_WORDS = { day: "previous day", week: "previous week", month: "previous month", quarter: "previous quarter", year: "previous year" } as const;

/** The columns a component shows, in order, with labels and formats. */
function shownColumns(spec: Spec, columns: Record<string, Column>, locale: string, fallback: string): { key: string; label: string; fmt: Fmt }[] {
  const col = (key: string, label?: Record<string, string>, format?: Fmt) => {
    const c = own(columns, key);
    return {
      key,
      label: label ? localize(label, locale, fallback) : (c?.label ?? (c?.measure ? key : key.split(".").pop()!.replace(/_/g, " "))),
      fmt: format ?? inferFormat(c),
    };
  };
  switch (spec.component) {
    case "table":
    case "grid":
    case "actionTable":
      return spec.encode.columns.map((c) => col(c.field, c.label, c.format));
    case "bar":
    case "line":
    case "area": {
      const ys = Array.isArray(spec.encode.y) ? spec.encode.y : [spec.encode.y];
      return [col(spec.encode.x), ...(spec.encode.series ? [col(spec.encode.series)] : []), ...ys.map((y) => col(y, undefined, spec.encode.format))];
    }
    case "sankey":
      return [col(spec.encode.source), col(spec.encode.target), col(spec.encode.value)];
    case "pie":
      return [col(spec.encode.label), col(spec.encode.value, undefined, spec.encode.format)];
    case "scatter":
      return [...(spec.encode.label ? [col(spec.encode.label)] : []), col(spec.encode.x), col(spec.encode.y)];
    case "heatmap":
      return [col(spec.encode.x), col(spec.encode.y), col(spec.encode.value, undefined, spec.encode.format)];
    default:
      return [];
  }
}

function change(
  now: unknown,
  was: unknown,
  fmt: Fmt,
  cmp: { by: keyof typeof COMPARE_WORDS; label?: Record<string, string>; better?: "up" | "down" },
  locale: string,
  fallback: string,
) {
  const name = cmp.label ? localize(cmp.label, locale, fallback) : `vs ${COMPARE_WORDS[cmp.by]}`;
  const w = was == null || was === "" ? Number.NaN : Number(was);
  if (!Number.isFinite(w)) return `${name}: nothing to compare with`;
  const d = Number(now) - w;
  if (!Number.isFinite(d) || d === 0) return `▬ no change ${name} · ${formatCell(w, fmt, locale)}`;
  const size =
    fmt === "percent"
      ? `${Math.abs(d).toLocaleString(locale, { maximumFractionDigits: 1 })} pts`
      : w === 0
        ? formatCell(Math.abs(d), fmt, locale)
        : `${Math.abs((d / Math.abs(w)) * 100).toLocaleString(locale, { maximumFractionDigits: Math.abs(d / w) < 0.1 ? 1 : 0 })}%`;
  const good = d > 0 === ((cmp.better ?? "up") === "up");
  return `${d > 0 ? "▲" : "▼"} ${size} ${name} · ${formatCell(w, fmt, locale)} (${good ? "good" : "bad"})`;
}

/**
 * The surface for one validated view and its query result. Pure: the caller
 * has validated the draft and run its query (see {@link exportA2UI}).
 */
export function toA2UI(
  draft: Draft,
  result: { rows: Row[]; total?: number; previous?: Row[]; columns: Record<string, Column> },
  o: A2UIOptions,
): { messages: A2UIMessage[]; components: A2UIComponent[]; dataModel: Record<string, unknown> } {
  const w: A2UIWire = { ...A2UI_WIRE, ...o.wire, props: { ...A2UI_WIRE.props, ...o.wire?.props } };
  const P = w.props;
  const spec = draft.body;
  const L = o.locale;
  const D = o.manifest.defaultLocale;
  const surfaceId = o.surfaceId ?? `bisque-${o.artifactId}`;
  const max = Math.max(1, Math.min(o.maxRows ?? 50, 200));
  const rows = result.rows.slice(0, max);
  const desc = describeDraft(draft, o.manifest, { locale: L });
  const components: A2UIComponent[] = [];
  const model: Record<string, unknown> = { title: localize(spec.title, L, D) };
  const add = (c: A2UIComponent) => {
    components.push(c);
    return c.id;
  };
  const text = (id: string, path: string, variant?: string) => add({ id, component: "Text", [P.text]: w.bind(path), ...(variant ? { [P.textVariant]: variant } : {}) });
  const column = (id: string, children: string[]) => add({ id, component: "Column", [P.children]: children });
  const row = (id: string, children: string[]) => add({ id, component: "Row", [P.children]: children });
  const button = (id: string, label: string, action: unknown) => {
    const t = add({ id: `${id}_label`, component: "Text", [P.text]: label });
    return add({ id, component: "Button", [P.child]: t, action });
  };

  const body: string[] = [text("title", "/title", "h3")];
  if (spec.caption) {
    model.caption = localize(spec.caption, L, D);
    body.push(text("caption", "/caption", "caption"));
  }

  const number = (key: string, label: string | undefined, fmt: Fmt, at: string, i: number | null) => {
    const base = i === null ? ["number"] : ["numbers", i];
    const entry: Record<string, unknown> = { value: formatCell(rows[0]?.[key], fmt, L) };
    if (label) entry.label = label;
    const parts = [text(`${at}_value`, ptr(...base, "value"), "h2")];
    if (label) parts.push(text(`${at}_label`, ptr(...base, "label")));
    const cmp = spec.component === "kpi" || spec.component === "stats" ? spec.encode.compare : undefined;
    if (cmp && result.previous) {
      entry.change = change(rows[0]?.[key], result.previous[0]?.[key], fmt, cmp, L, D);
      parts.push(text(`${at}_change`, ptr(...base, "change")));
    }
    return { entry, parts };
  };

  if (spec.component === "kpi") {
    const fmt = spec.encode.format ?? inferFormat(own(result.columns, spec.encode.value));
    const n = number(spec.encode.value, spec.encode.label ? localize(spec.encode.label, L, D) : undefined, fmt, "kpi", null);
    if (spec.encode.target) {
      const v = Number(rows[0]?.[spec.encode.value]);
      n.entry.target = `${Math.round(spec.encode.target.value ? (v / spec.encode.target.value) * 100 : 0)}% of target ${formatCell(spec.encode.target.value, fmt, L)}`;
      n.parts.push(text("kpi_target", "/number/target"));
    }
    model.number = n.entry;
    body.push(column("kpi", n.parts));
  } else if (spec.component === "stats") {
    const items = spec.encode.items.map((it, i) => {
      const c = own(result.columns, it.value);
      return number(it.value, it.label ? localize(it.label, L, D) : (c?.label ?? it.value), it.format ?? inferFormat(c), `stat_${i}`, i);
    });
    model.numbers = items.map((x) => x.entry);
    body.push(
      row(
        "stats",
        items.map((x, i) => column(`stat_${i}`, x.parts)),
      ),
    );
  } else if (spec.component === "form") {
    const f = spec.encode;
    const fields = f.fields.map((x) => {
      const id = `field_${x.name}`;
      const label = localize(x.label, L, D);
      const value = w.bind(ptr("form", x.name));
      if (x.type === "select") {
        const opts = x.options
          ? [...new Map(result.rows.map((r) => [String(r[x.options!.value]), String(r[x.options!.label ?? x.options!.value] ?? r[x.options!.value])])).entries()]
          : [];
        return add({ id, component: "ChoicePicker", [P.label]: label, [P.options]: opts.map(([v, l]) => ({ label: l, value: v })), [P.value]: value });
      }
      if (x.type === "date") return add({ id, component: "DateTimeInput", [P.label]: label, [P.value]: value, enableDate: true, enableTime: false });
      return add({ id, component: "TextField", [P.label]: label, [P.value]: value, ...(x.type === "number" ? { textFieldType: "number" } : {}) });
    });
    model.form = Object.fromEntries(f.fields.map((x) => [x.name, x.default ?? ""]));
    const submit = button("submit", localize(f.label, L, D), w.action(A2UI_ACTIONS.submit, { artifact: o.artifactId, values: w.bind("/form") }));
    body.push(column("form", [...fields, submit]));
  } else {
    // Tables, and charts the basic catalog cannot draw: a header and one row of text per data row.
    const cols = shownColumns(spec, result.columns, L, D);
    const custom = spec.component !== "table" && spec.component !== "grid" && spec.component !== "actionTable" && o.charts && o.charts !== "table" ? o.charts : null;
    model.columns = cols.map((c) => c.label);
    model.rows = rows.map((r) => Object.fromEntries(cols.map((c, j) => [`c${j}`, formatCell(r[c.key], c.fmt, L)])));
    if (custom) {
      // Your catalog's chart: the raw numbers and the encoding, so it can draw what Bisque would.
      model.chart = { kind: spec.component, encode: spec.encode, rows: rows.map((r) => Object.fromEntries(cols.map((c) => [c.key, r[c.key] ?? null]))) };
      body.push(add({ id: "chart", component: custom.component, ...(custom.catalogId ? { "@catalogId": custom.catalogId } : {}), data: w.bind("/chart") }));
    } else {
      const head = row(
        "head",
        cols.map((_, j) => text(`head_${j}`, ptr("columns", j), "label")),
      );
      const act = spec.component === "actionTable" ? spec.encode : null;
      if (act) model.inputs = rows.map(() => Object.fromEntries((act.inputs ?? []).map((x) => [x.name, x.default ?? ""])));
      const lines = rows.map((r, i) => {
        const cells = cols.map((_, j) => text(`cell_${i}_${j}`, ptr("rows", i, `c${j}`)));
        if (act) {
          for (const x of act.inputs ?? [])
            cells.push(add({ id: `input_${i}_${x.name}`, component: "TextField", [P.label]: localize(x.label, L, D), [P.value]: w.bind(ptr("inputs", i, x.name)) }));
          const key = r[act.rowKey];
          cells.push(
            button(
              `act_${i}`,
              localize(act.action.label, L, D),
              w.action(A2UI_ACTIONS.act, { artifact: o.artifactId, row: key == null ? null : String(key), inputs: w.bind(ptr("inputs", i)) }),
            ),
          );
        }
        return row(`row_${i}`, cells);
      });
      body.push(add({ id: "table", component: "List", [P.children]: [head, ...lines] }));
    }
  }

  const total = result.total ?? result.rows.length;
  if (total > rows.length) {
    model.more = `Showing ${rows.length} of ${total} rows.`;
    body.push(text("more", "/more", "caption"));
  }
  // How it is computed, and what to check: the same words the host's own card shows, written by code.
  model.about = [...desc.lines, ...desc.checks.map((x) => `Worth checking: ${x}`)].join(" ");
  body.push(text("about", "/about", "caption"));

  const content = column("body", body);
  add({ id: "root", component: "Card", [P.child]: content });
  // Root first: some renderers start from the first component.
  components.unshift(components.pop()!);
  const v = w.version ? { version: w.version } : {};
  const messages: A2UIMessage[] = [
    { ...v, createSurface: { surfaceId, catalogId: w.catalogId, dataModel: model } },
    { ...v, updateComponents: { surfaceId, components } },
  ];
  return { messages, components, dataModel: model };
}

export type A2UIExport = { ok: true; messages: A2UIMessage[]; components: A2UIComponent[]; dataModel: Record<string, unknown>; rows: Row[] } | { ok: false; problems: Problem[] };

/**
 * Validates a saved view with the user's role, runs its query (and the
 * previous period's, for a comparison) inside the host, and returns the
 * surface. `rows` is what the surface showed: keep it to answer presses.
 */
export async function exportA2UI(draft: unknown, o: A2UIOptions & { role: Role; executor: Executor; params?: Record<string, unknown>; today?: string }): Promise<A2UIExport> {
  const v = validateDraft(draft, o.manifest, { role: o.role });
  if (!v.ok || !v.draft) return { ok: false, problems: v.problems };
  const spec = v.draft.body;
  const run = (ir: IR) => o.executor.run(ir, { manifest: o.manifest, params: o.params, today: o.today });
  const r = await run(spec.data);
  const cmp = spec.component === "kpi" || spec.component === "stats" ? spec.encode.compare : undefined;
  const earlier = cmp ? previousPeriod(spec.data, cmp.field, cmp.by, { params: o.params, today: o.today }) : null;
  const previous = earlier ? (await run(earlier).catch(() => null))?.rows : undefined;
  const out = toA2UI(v.draft, { rows: r.rows, total: r.total, previous, columns: v.columns }, o);
  return { ok: true, ...out, rows: r.rows.slice(0, Math.max(1, Math.min(o.maxRows ?? 50, 200))) };
}

export type A2UIAction = { name: string; context?: Record<string, unknown> };
export type A2UICalls = { ok: true; intent: string; calls: Record<string, unknown>[]; acts: string[] } | { ok: false; problems: Problem[] };

const fail = (path: string, message: string): A2UICalls => ({ ok: false, problems: [problem(path, "schema", message)] });

/**
 * A press from an A2UI surface, as the intent calls the host would make for
 * the same press in its own UI. Nothing the renderer sends is trusted:
 * the artifact must match, the row must be one of the host's own rows, and
 * the arguments come from those rows and the view's own args. Typed values
 * (row inputs, form fields) are coerced to the view's declared fields and
 * bounds. Pass the result to your intent runner, which checks the intent's
 * schema, the role, the batch limit and confirm.
 */
export function a2uiActionToCalls(action: A2UIAction, o: { draft: Draft; artifactId: string; rows: Row[]; params?: Record<string, unknown>; today?: string }): A2UICalls {
  const ctx = action.context ?? {};
  if (ctx.artifact !== o.artifactId) return fail("context.artifact", "this press is for another view");
  const spec = o.draft.body;
  const scope = { params: o.params, today: o.today };

  if (action.name === A2UI_ACTIONS.act) {
    if (spec.component !== "actionTable") return fail("name", "this view has no row action");
    const a = spec.encode;
    const row = o.rows.find((r) => r[a.rowKey] != null && String(r[a.rowKey]) === String(ctx.row));
    if (!row) return fail("context.row", "that row is not in this view any more");
    const given = (ctx.inputs && typeof ctx.inputs === "object" ? ctx.inputs : {}) as Record<string, unknown>;
    const inputs: Record<string, unknown> = {};
    for (const x of a.inputs ?? []) {
      const raw = own(given, x.name) ?? x.default;
      if (x.type === "number") {
        const n = Number(raw);
        if (!Number.isFinite(n)) return fail(`context.inputs.${x.name}`, `${x.name} must be a number`);
        if ((x.min !== undefined && n < x.min) || (x.max !== undefined && n > x.max)) return fail(`context.inputs.${x.name}`, `${x.name} is out of range`);
        inputs[x.name] = n;
      } else inputs[x.name] = String(raw ?? "").slice(0, 200);
    }
    return { ok: true, intent: a.action.intent, calls: [evalArgs(a.action.args, { ...scope, row, inputs })], acts: o.draft.manifest.acts };
  }

  if (action.name === A2UI_ACTIONS.submit) {
    if (spec.component !== "form") return fail("name", "this view is not a form");
    const f = spec.encode;
    const given = (ctx.values && typeof ctx.values === "object" ? ctx.values : {}) as Record<string, unknown>;
    const inputs: Record<string, unknown> = {};
    for (const x of f.fields) {
      const raw = own(given, x.name);
      const empty = raw == null || raw === "";
      if (empty && x.required) return fail(`context.values.${x.name}`, `${x.name} is required`);
      if (empty) {
        inputs[x.name] = x.default ?? null;
        continue;
      }
      if (x.type === "number") {
        const n = Number(raw);
        if (!Number.isFinite(n) || (x.min !== undefined && n < x.min) || (x.max !== undefined && n > x.max))
          return fail(`context.values.${x.name}`, `${x.name} must be a number in range`);
        inputs[x.name] = n;
      } else if (x.type === "date") {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(raw))) return fail(`context.values.${x.name}`, `${x.name} must be a date`);
        inputs[x.name] = String(raw);
      } else if (x.type === "select") {
        // Only a value the view itself offered.
        const offered = new Set(o.rows.map((r) => String(r[x.options?.value ?? ""])));
        if (!offered.has(String(raw))) return fail(`context.values.${x.name}`, `${x.name} is not one of the choices`);
        inputs[x.name] = String(raw);
      } else inputs[x.name] = String(raw).slice(0, 200);
    }
    return { ok: true, intent: f.intent, calls: [evalArgs(f.args, { ...scope, inputs })], acts: o.draft.manifest.acts };
  }
  return fail("name", `unknown action ${action.name}`);
}
