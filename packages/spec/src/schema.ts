import { z } from "zod";
import { BUCKETS, IRSchema, Literal } from "@bisque/ir";

/** Display strings, per locale. Length caps are part of P6 (chrome integrity). */
export const Title = z.record(z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/), z.string().min(1).max(80));
export const Label = z.record(z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/), z.string().min(1).max(40));

export const FORMATS = ["number", "money", "percent", "date", "month", "text"] as const;
export const Format = z.enum(FORMATS);

/**
 * How an action or navigation argument is computed from the row the user
 * acts on. Pure data: no expressions, no code.
 */
export type ArgExpr =
  | { field: string }
  | { input: string }
  | { param: string }
  | { literal: z.infer<typeof Literal> | z.infer<typeof Literal>[] }
  | { today: number }
  | { template: string }
  | { list: ArgExpr[] };

export const ArgExprSchema: z.ZodType<ArgExpr> = z.lazy(() =>
  z.union([
    z.object({ field: z.string() }).strict(),
    z.object({ input: z.string() }).strict(),
    z.object({ param: z.string() }).strict(),
    z.object({ literal: z.union([Literal, z.array(Literal).max(50)]) }).strict(),
    z.object({ today: z.number().int().min(-3660).max(3660) }).strict(),
    /** `"Clearance {products.name}"`: row columns interpolated as text. */
    z.object({ template: z.string().max(120) }).strict(),
    z.object({ list: z.array(ArgExprSchema).max(50) }).strict(),
  ]),
);

export const Args = z.record(z.string(), ArgExprSchema);

export const ParamSchema = z.union([
  /** Follow the page: `host.context.month`. */
  z.object({ bind: z.string().regex(/^host\.context\.[A-Za-z_]\w*$/) }).strict(),
  z.object({ control: z.literal("slider"), label: Label, min: z.number(), max: z.number(), step: z.number().positive().optional(), default: z.number() }).strict(),
  z
    .object({
      control: z.literal("select"),
      label: Label,
      options: z
        .array(z.object({ value: Literal, label: Label }).strict())
        .min(1)
        .max(30),
      default: Literal,
    })
    .strict(),
  z.object({ control: z.literal("toggle"), label: Label, default: z.boolean() }).strict(),
]);
export type Param = z.infer<typeof ParamSchema>;

/**
 * A rule that marks a cell: when the column's value compares true, the cell
 * takes one of three tones. Tones are words the renderer maps to its own
 * colours, never CSS (Invariant 7).
 */
export const TONES = ["good", "bad", "warn"] as const;
export const Highlight = z.object({ op: z.enum(["<", "<=", ">", ">=", "=", "!="]), value: z.union([z.number(), z.string().max(80)]), tone: z.enum(TONES) }).strict();
export type Highlight = z.infer<typeof Highlight>;

const Column = z
  .object({
    field: z.string(),
    label: Label.optional(),
    format: Format.optional(),
    /** Up to three rules; the first that matches wins. */
    highlight: z.array(Highlight).max(3).optional(),
    /** A bar in the cell, as long as the value's share of the column's largest. Number columns only. */
    bar: z.boolean().optional(),
  })
  .strict();

const OnClick = z.object({ navigate: z.string(), args: Args }).strict();

/** A short note shown under the title: the author's own words, plain text. */
export const Caption = z.record(z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/), z.string().min(1).max(200));

const common = {
  title: Title,
  caption: Caption.optional(),
  data: IRSchema,
  params: z.record(z.string().regex(/^[A-Za-z_]\w*$/), ParamSchema).optional(),
  onClick: OnClick.optional(),
};

export const SankeySpec = z
  .object({
    component: z.literal("sankey"),
    ...common,
    encode: z.object({ source: z.string(), target: z.string(), value: z.string(), label: z.enum(["value", "share-of-source", "share-of-total"]).optional() }).strict(),
    otherBucket: z
      .object({ maxTargets: z.number().int().min(2).max(50) })
      .strict()
      .optional(),
  })
  .strict();

/** A goal the user set: a number saved in the view, never host data. */
export const Target = z.object({ value: z.number().finite(), label: Label.optional() }).strict();

/**
 * "Vs last month" under a headline number: the same query one period
 * earlier, found by moving the query's filter on `field` back one `by`.
 * `better: "down"` when a fall is good news (costs, returns, days late).
 */
export const Compare = z
  .object({
    field: z.string(),
    by: z.enum(BUCKETS),
    label: Label.optional(),
    better: z.enum(["up", "down"]).optional(),
  })
  .strict();
export type Compare = z.infer<typeof Compare>;

const XY = z
  .object({
    /** A dashed line across the chart at this value. */
    target: Target.optional(),
    x: z.string(),
    y: z.union([z.string(), z.array(z.string()).min(1).max(4)]),
    series: z.string().optional(),
    stacked: z.boolean().optional(),
    horizontal: z.boolean().optional(),
    format: Format.optional(),
  })
  .strict();

export const BarSpec = z
  .object({
    component: z.literal("bar"),
    ...common,
    encode: XY,
    otherBucket: z
      .object({ maxCategories: z.number().int().min(2).max(50) })
      .strict()
      .optional(),
  })
  .strict();
export const LineSpec = z.object({ component: z.literal("line"), ...common, encode: XY }).strict();
export const AreaSpec = z.object({ component: z.literal("area"), ...common, encode: XY }).strict();
export const TableSpec = z
  .object({
    component: z.literal("table"),
    ...common,
    /** `totals`: a last row summing each number column, over the rows shown. */
    encode: z.object({ columns: z.array(Column).min(1).max(12), totals: z.boolean().optional() }).strict(),
  })
  .strict();
export const KpiSpec = z
  .object({
    component: z.literal("kpi"),
    ...common,
    encode: z.object({ value: z.string(), format: Format.optional(), label: Label.optional(), target: Target.optional(), compare: Compare.optional() }).strict(),
  })
  .strict();

/** Share of a whole: one slice per label. `donut` leaves the middle open. */
export const PieSpec = z
  .object({
    component: z.literal("pie"),
    ...common,
    encode: z.object({ label: z.string(), value: z.string(), donut: z.boolean().optional(), format: Format.optional() }).strict(),
    otherBucket: z
      .object({ maxSlices: z.number().int().min(2).max(12) })
      .strict()
      .optional(),
  })
  .strict();

/** Two numbers against each other, one point per row. */
export const ScatterSpec = z
  .object({
    component: z.literal("scatter"),
    ...common,
    encode: z.object({ x: z.string(), y: z.string(), label: z.string().optional(), series: z.string().optional() }).strict(),
  })
  .strict();

/** A grid of two groupings, each cell shaded by a number. */
export const HeatmapSpec = z
  .object({
    component: z.literal("heatmap"),
    ...common,
    encode: z.object({ x: z.string(), y: z.string(), value: z.string(), format: Format.optional() }).strict(),
  })
  .strict();

/** Several headline numbers side by side, from one row of measures. */
export const StatsSpec = z
  .object({
    component: z.literal("stats"),
    ...common,
    encode: z
      .object({
        items: z
          .array(z.object({ value: z.string(), label: Label.optional(), format: Format.optional(), target: Target.optional() }).strict())
          .min(1)
          .max(6),
        /** One previous-period query for every number in the row. */
        compare: Compare.optional(),
      })
      .strict(),
  })
  .strict();

const EditableColumn = Column.extend({
  /** Editing this cell invokes the intent; `value` names the arg that receives the new value. */
  edit: z.object({ intent: z.string(), value: z.string(), args: Args }).strict().optional(),
}).strict();

export const GridSpec = z
  .object({
    component: z.literal("grid"),
    ...common,
    encode: z.object({ rowKey: z.string(), columns: z.array(EditableColumn).min(1).max(12) }).strict(),
  })
  .strict();

export const RowInput = z
  .object({
    name: z.string().regex(/^[A-Za-z_]\w*$/),
    label: Label,
    type: z.enum(["number", "text"]),
    default: z.union([z.number(), z.string()]).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
  })
  .strict();

export const ActionTableSpec = z
  .object({
    component: z.literal("actionTable"),
    ...common,
    encode: z
      .object({
        rowKey: z.string(),
        columns: z.array(Column).min(1).max(10),
        inputs: z.array(RowInput).max(4).optional(),
        /** One intent call per selected row; one host confirm covers the batch (I12). */
        action: z.object({ intent: z.string(), label: Label, args: Args }).strict(),
      })
      .strict(),
  })
  .strict();

/**
 * An entry form: a few fields, one submit, one call to a declared intent.
 * The query supplies the choices for select fields (products, accounts);
 * arguments are built from the fields, params, literals and today, never
 * from rows, and the intent's own schema, role and confirm policy apply.
 */
export const FormField = z
  .object({
    name: z.string().regex(/^[A-Za-z_]\w*$/),
    label: Label,
    type: z.enum(["text", "number", "date", "select"]),
    /** For select: the query column whose values are offered, and the one shown, if another. */
    options: z.object({ value: z.string(), label: z.string().optional() }).strict().optional(),
    default: z.union([z.string().max(200), z.number()]).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    required: z.boolean().optional(),
  })
  .strict();

export const FormSpec = z
  .object({
    component: z.literal("form"),
    ...common,
    encode: z.object({ intent: z.string(), label: Label, fields: z.array(FormField).min(1).max(8), args: Args }).strict(),
  })
  .strict();

export const SpecBody = z.discriminatedUnion("component", [
  SankeySpec,
  BarSpec,
  LineSpec,
  AreaSpec,
  TableSpec,
  KpiSpec,
  GridSpec,
  ActionTableSpec,
  PieSpec,
  ScatterSpec,
  HeatmapSpec,
  StatsSpec,
  FormSpec,
]);
export type Spec = z.infer<typeof SpecBody>;
export type ComponentName = Spec["component"];

export const Placement = z
  .object({
    slot: z.string(),
    /** Required when the slot holds pages (a nav entry): the entry's label. */
    label: Label.optional(),
  })
  .strict();
export type Placement = z.infer<typeof Placement>;

export const ArtifactManifestSchema = z
  .object({
    reads: z.array(z.string()).max(12),
    acts: z.array(z.string()).max(12),
    /** Contribution points are an L3 feature (after v1); specs contribute nothing beyond their placement. */
    contributes: z.object({}).strict().optional(),
  })
  .strict();
export type ArtifactManifest = z.infer<typeof ArtifactManifestSchema>;

/** What the conductor proposes and what Apply saves (Definition 2 minus id and revision). */
export const DraftSchema = z
  .object({
    kind: z.literal("spec"),
    body: SpecBody,
    manifest: ArtifactManifestSchema,
    placement: Placement,
  })
  .strict();
export type Draft = z.infer<typeof DraftSchema>;
