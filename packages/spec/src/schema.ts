import { z } from "zod";
import { IRSchema, Literal } from "@crasi/bisque-ir";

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

const Column = z.object({ field: z.string(), label: Label.optional(), format: Format.optional() }).strict();

const OnClick = z.object({ navigate: z.string(), args: Args }).strict();

const common = {
  title: Title,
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

export const SpecBody = z.discriminatedUnion("component", [SankeySpec, BarSpec, LineSpec, AreaSpec, TableSpec, KpiSpec, GridSpec, ActionTableSpec]);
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
