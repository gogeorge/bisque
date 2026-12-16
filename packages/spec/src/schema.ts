import { z } from "zod";
import { COMPARE_OPS, Condition, IRSchema, Literal, Scalar, TodayRef } from "@bisquejs/ir";
import { ExprSchema } from "./expr";
import { DeriveSchema, StepSchema, STEPS_MAX } from "./pipeline";

import { Format, Label, Title } from "./labels";

export { Format, FORMATS, Label, Title } from "./labels";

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

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** A date input's value: a fixed date or one relative to today. */
export const DateValue = z.union([IsoDate, TodayRef]);

export const ParamSchema = z.union([
  /** Follow the page: `host.context.month`. */
  z.object({ bind: z.string().regex(/^host\.context\.[A-Za-z_]\w*$/) }).strict(),
  z.object({ control: z.literal("slider"), label: Label, min: z.number(), max: z.number(), step: z.number().positive().optional(), default: z.number() }).strict(),
  /**
   * A choice: fixed `options`, or options read from a query (`from`: the
   * distinct values of one column, e.g. every customer's name). `optional`
   * adds "All", which leaves conditions that read the param out.
   */
  z
    .object({
      control: z.literal("select"),
      label: Label,
      options: z
        .array(z.object({ value: Literal, label: Label }).strict())
        .min(1)
        .max(30)
        .optional(),
      from: z.object({ data: IRSchema, value: z.string(), label: z.string().optional() }).strict().optional(),
      optional: z.boolean().optional(),
      default: Literal,
    })
    .strict(),
  /** One date; conditions compare date fields with it. */
  z.object({ control: z.literal("date"), label: Label, default: DateValue.nullable(), min: DateValue.optional(), max: DateValue.optional() }).strict(),
  /** A from–to range; conditions read either end with `{ "param": …, "part": "from" | "to" }`. Either end may be left open. */
  z
    .object({
      control: z.literal("dateRange"),
      label: Label,
      default: z.object({ from: DateValue.nullable(), to: DateValue.nullable() }).strict(),
    })
    .strict(),
  /** Free text, for search: `["customers.name", "contains", { "param": "q", "optional": true }]`. */
  z.object({ control: z.literal("text"), label: Label, default: z.string().max(100).optional() }).strict(),
  /** Set by clicking a row, bar or slice (`onClick.set`); shown as a removable chip. Empty until then. */
  z.object({ control: z.literal("pick"), label: Label }).strict(),
  z.object({ control: z.literal("toggle"), label: Label, default: z.boolean() }).strict(),
  /** A typed number, for what-if inputs such as fixed costs or a price. Stays in the browser. */
  z
    .object({
      control: z.literal("number"),
      label: Label,
      min: z.number().optional(),
      max: z.number().optional(),
      step: z.number().positive().optional(),
      default: z.number(),
      format: Format.optional(),
    })
    .strict(),
]);
export type Param = z.infer<typeof ParamSchema>;

const Column = z.object({ field: z.string(), label: Label.optional(), format: Format.optional() }).strict();

/** A click opens a host page (`navigate`), or sets a param to a value from the clicked row (`set`), filtering every card that reads it. Clicking the same value again clears it. */
const OnClick = z.union([z.object({ navigate: z.string(), args: Args }).strict(), z.object({ set: z.string(), value: ArgExprSchema }).strict()]);

const Ident = z
  .string()
  .regex(/^[A-Za-z_]\w*$/)
  .max(40);
export const Params = z.record(z.string().regex(/^[A-Za-z_]\w*$/), ParamSchema);

/**
 * Highlight tones. The host maps each to its own styling; a spec can only
 * pick one of these names, never a colour or a class.
 */
export const TONES = ["bad", "warn", "good"] as const;
export type Tone = (typeof TONES)[number];

/**
 * `{ field: "days_overdue", op: ">", value: 0, tone: "bad" }`, or conditions
 * (`{ when: [...], tone }`, with any/all groups): rows, a KPI's value, bars or
 * slices that match get the tone.
 */
export const HighlightRule = z.union([
  z.object({ field: z.string(), op: z.enum(COMPARE_OPS), value: Scalar, tone: z.enum(TONES) }).strict(),
  z.object({ when: z.array(Condition).min(1).max(6), tone: z.enum(TONES) }).strict(),
]);
export type HighlightRule = z.infer<typeof HighlightRule>;

export { DeriveSchema, StepSchema, type Derive, type Step } from "./pipeline";

/**
 * Another query whose rows are merged into the main one by key columns
 * (`on`), e.g. revenue by month from invoices with expenses by month from
 * bills. Every key in either query appears once.
 */
export const CombineSchema = z.object({ data: IRSchema, on: z.array(z.string()).min(1).max(3) }).strict();
export type Combine = z.infer<typeof CombineSchema>;

const common = {
  title: Title,
  data: IRSchema,
  params: Params.optional(),
  onClick: OnClick.optional(),
  combine: z.array(CombineSchema).max(2).optional(),
  derive: z.array(DeriveSchema).max(8).optional(),
  /** Row steps after derive: filter, group, sort, top, forecast, derive again. */
  steps: z.array(StepSchema).max(STEPS_MAX).optional(),
  highlight: z.array(HighlightRule).max(6).optional(),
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

const XY = z
  .object({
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
export const TableSpec = z.object({ component: z.literal("table"), ...common, encode: z.object({ columns: z.array(Column).min(1).max(12) }).strict() }).strict();
export const KpiSpec = z
  .object({
    component: z.literal("kpi"),
    ...common,
    encode: z.object({ value: z.string(), format: Format.optional(), label: Label.optional() }).strict(),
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

/** Parts of a whole: one slice per row (a ring with `donut`). Long tails belong in a `top` step with `rest`. */
export const PieSpec = z
  .object({
    component: z.literal("pie"),
    ...common,
    encode: z.object({ label: z.string(), value: z.string(), donut: z.boolean().optional(), format: Format.optional() }).strict(),
  })
  .strict();
/** Two numbers per row as a point; optional size, label and colour group. */
export const ScatterSpec = z
  .object({
    component: z.literal("scatter"),
    ...common,
    encode: z
      .object({
        x: z.string(),
        y: z.string(),
        size: z.string().optional(),
        label: z.string().optional(),
        series: z.string().optional(),
        format: Format.optional(),
        xFormat: Format.optional(),
      })
      .strict(),
  })
  .strict();
/** A grid of two categories (or periods) shaded by a number. */
export const HeatmapSpec = z
  .object({
    component: z.literal("heatmap"),
    ...common,
    encode: z.object({ x: z.string(), y: z.string(), value: z.string(), format: Format.optional() }).strict(),
  })
  .strict();
/** Stages in order with what is left at each, and the share kept from the first. */
export const FunnelSpec = z
  .object({
    component: z.literal("funnel"),
    ...common,
    encode: z.object({ stage: z.string(), value: z.string(), format: Format.optional() }).strict(),
  })
  .strict();
/** Changes that add up, bar by bar, from zero to a total (cash in and out, profit bridges). */
export const WaterfallSpec = z
  .object({
    component: z.literal("waterfall"),
    ...common,
    encode: z.object({ x: z.string(), value: z.string(), total: Label.optional(), format: Format.optional() }).strict(),
  })
  .strict();
/** One number against a scale, with an optional target. Bounds are formulas over the row and params. */
export const GaugeSpec = z
  .object({
    component: z.literal("gauge"),
    ...common,
    encode: z
      .object({ value: z.string(), min: ExprSchema.optional(), max: ExprSchema, target: ExprSchema.optional(), format: Format.optional(), label: Label.optional() })
      .strict(),
  })
  .strict();

const VIEWS = [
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
  FunnelSpec,
  WaterfallSpec,
  GaugeSpec,
] as const;

/** One view: a component over a query. */
export const SpecBody = z.discriminatedUnion("component", [...VIEWS]);
export type Spec = z.infer<typeof SpecBody>;
export type ComponentName = Spec["component"];

/** Reductions of a column to one number: the first or last row, totals, or `slope`, the straight-line change per row. */
export const REDUCERS = ["first", "last", "sum", "avg", "min", "max", "count", "slope"] as const;

/**
 * A number read from the host's data for a calculator: a query (with the
 * same merges, computed columns and steps as a view) reduced to one value,
 * e.g. today's cash, or the average monthly net over the last six months.
 */
export const MetricFrom = z
  .object({
    data: IRSchema,
    combine: z.array(CombineSchema).max(2).optional(),
    derive: z.array(DeriveSchema).max(8).optional(),
    steps: z.array(StepSchema).max(STEPS_MAX).optional(),
    col: z.string(),
    reduce: z.enum(REDUCERS).optional(),
  })
  .strict();
export type MetricFrom = z.infer<typeof MetricFrom>;

const MetricItem = z
  .object({
    id: Ident,
    label: Label,
    /** A formula over the board's inputs and earlier metrics… */
    value: ExprSchema.optional(),
    /** …or a number from the data. */
    from: MetricFrom.optional(),
    format: Format.optional(),
    highlight: z
      .array(z.object({ op: z.enum(COMPARE_OPS), value: z.number(), tone: z.enum(TONES) }).strict())
      .max(3)
      .optional(),
  })
  .strict();

/**
 * KPI cards computed in the browser: from the board's inputs (a calculator),
 * from the data (`from`), or both. Each item can use the inputs and the
 * items before it.
 */
export const MetricsSpec = z
  .object({
    component: z.literal("metrics"),
    title: Title.optional(),
    items: z.array(MetricItem).min(1).max(8),
  })
  .strict();
export type MetricsSpec = z.infer<typeof MetricsSpec>;

/**
 * A what-if chart: lines computed over a generated range of x (units sold,
 * for instance), from the board's inputs and metrics. No query.
 */
export const SeriesSpec = z
  .object({
    component: z.literal("series"),
    title: Title,
    x: z.object({ label: Label, from: ExprSchema, to: ExprSchema, steps: z.number().int().min(2).max(200), format: Format.optional() }).strict(),
    lines: z
      .array(z.object({ id: Ident, label: Label, value: ExprSchema }).strict())
      .min(1)
      .max(4),
    format: Format.optional(),
    /** A marked point on x, such as the break-even volume. */
    mark: z.object({ at: ExprSchema, label: Label }).strict().optional(),
  })
  .strict();
export type SeriesSpec = z.infer<typeof SeriesSpec>;

export const BlockSpec = z.discriminatedUnion("component", [...VIEWS, MetricsSpec, SeriesSpec]);
export type BlockSpec = z.infer<typeof BlockSpec>;

export const BLOCK_WIDTHS = ["full", "half", "third"] as const;
export const BoardBlock = z
  .object({
    width: z.enum(BLOCK_WIDTHS).optional(),
    /** Which of the board's tabs the card is on (0 when absent). */
    tab: z.number().int().min(0).max(5).optional(),
    spec: BlockSpec,
  })
  .strict();
export type BoardBlock = z.infer<typeof BoardBlock>;

/**
 * Why part of a request is not on the board. The host words each reason
 * itself; the model only names what is missing.
 */
export const GAP_REASONS = ["not_in_app", "not_allowed", "needs_change", "outside_data", "not_supported"] as const;
export type GapReason = (typeof GAP_REASONS)[number];
export const GapSchema = z.object({ what: Title, reason: z.enum(GAP_REASONS) }).strict();
export type Gap = z.infer<typeof GapSchema>;

/** Cards on one page (one tab). */
export const BOARD_MAX_BLOCKS = 8;
/** Queries one page (one tab) may run at once, merges, metrics and select options included. */
export const BOARD_MAX_QUERIES = 12;
export const BOARD_MAX_TABS = 6;

/**
 * Several cards on one page with shared inputs: views over the host's data,
 * calculator metrics and what-if series, plus the parts of the request that
 * could not be built and why.
 */
export const BoardSpec = z
  .object({
    component: z.literal("board"),
    title: Title,
    params: Params.optional(),
    /** Tabs, each a page of up to BOARD_MAX_BLOCKS cards; only the open tab's queries run. */
    tabs: z.array(Label).min(2).max(BOARD_MAX_TABS).optional(),
    blocks: z
      .array(BoardBlock)
      .min(1)
      .max(BOARD_MAX_BLOCKS * BOARD_MAX_TABS),
    gaps: z.array(GapSchema).max(6).optional(),
  })
  .strict();
export type BoardSpec = z.infer<typeof BoardSpec>;

/** What a draft holds: one view, or a board of several. */
export const BodySchema = z.discriminatedUnion("component", [...VIEWS, BoardSpec]);
export type Body = z.infer<typeof BodySchema>;

export const isBoard = (b: Body | BlockSpec): b is BoardSpec => b.component === "board";
/** True for blocks that run a query (everything but metrics and series). */
export const isView = (b: Body | BlockSpec): b is Spec => b.component !== "board" && b.component !== "metrics" && b.component !== "series";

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
    body: BodySchema,
    manifest: ArtifactManifestSchema,
    placement: Placement,
  })
  .strict();
export type Draft = z.infer<typeof DraftSchema>;
