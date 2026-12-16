import { z } from "zod";
import { COMPARE_OPS, IRSchema, Literal, Scalar } from "@bisquejs/ir";
import { ExprSchema } from "./expr";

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

const OnClick = z.object({ navigate: z.string(), args: Args }).strict();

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

/** `{ field: "days_overdue", op: ">", value: 0, tone: "bad" }`: rows (or a KPI value, or bars) that match get the tone. */
export const HighlightRule = z.object({ field: z.string(), op: z.enum(COMPARE_OPS), value: Scalar, tone: z.enum(TONES) }).strict();
export type HighlightRule = z.infer<typeof HighlightRule>;

/** A column computed in the browser from the query's own output columns. */
export const DeriveSchema = z.object({ as: Ident, value: ExprSchema, label: Label.optional(), format: Format.optional() }).strict();
export type Derive = z.infer<typeof DeriveSchema>;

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

/** One view: a component over a query. */
export const SpecBody = z.discriminatedUnion("component", [SankeySpec, BarSpec, LineSpec, AreaSpec, TableSpec, KpiSpec, GridSpec, ActionTableSpec]);
export type Spec = z.infer<typeof SpecBody>;
export type ComponentName = Spec["component"];

const MetricItem = z
  .object({
    id: Ident,
    label: Label,
    value: ExprSchema,
    format: Format.optional(),
    highlight: z
      .array(z.object({ op: z.enum(COMPARE_OPS), value: z.number(), tone: z.enum(TONES) }).strict())
      .max(3)
      .optional(),
  })
  .strict();

/**
 * KPI cards computed from the board's inputs (a calculator), never from
 * records. Each item can use the inputs and the items before it.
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

export const BlockSpec = z.discriminatedUnion("component", [SankeySpec, BarSpec, LineSpec, AreaSpec, TableSpec, KpiSpec, GridSpec, ActionTableSpec, MetricsSpec, SeriesSpec]);
export type BlockSpec = z.infer<typeof BlockSpec>;

export const BLOCK_WIDTHS = ["full", "half", "third"] as const;
export const BoardBlock = z.object({ width: z.enum(BLOCK_WIDTHS).optional(), spec: BlockSpec }).strict();
export type BoardBlock = z.infer<typeof BoardBlock>;

/**
 * Why part of a request is not on the board. The host words each reason
 * itself; the model only names what is missing.
 */
export const GAP_REASONS = ["not_in_app", "not_allowed", "needs_change", "outside_data", "not_supported"] as const;
export type GapReason = (typeof GAP_REASONS)[number];
export const GapSchema = z.object({ what: Title, reason: z.enum(GAP_REASONS) }).strict();
export type Gap = z.infer<typeof GapSchema>;

export const BOARD_MAX_BLOCKS = 8;
/** Queries one board may run at once, merges included. */
export const BOARD_MAX_QUERIES = 12;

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
    blocks: z.array(BoardBlock).min(1).max(BOARD_MAX_BLOCKS),
    gaps: z.array(GapSchema).max(6).optional(),
  })
  .strict();
export type BoardSpec = z.infer<typeof BoardSpec>;

/** What a draft holds: one view, or a board of several. */
export const BodySchema = z.discriminatedUnion("component", [SankeySpec, BarSpec, LineSpec, AreaSpec, TableSpec, KpiSpec, GridSpec, ActionTableSpec, BoardSpec]);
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
