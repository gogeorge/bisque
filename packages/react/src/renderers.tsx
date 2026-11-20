import type { ReactNode } from "react";
import type { Spec } from "@bisque/spec";
import { SankeyChart } from "./charts/sankey";
import type { RendererProps } from "./charts/shared";
import { ActionTable, Grid, Kpi, Table } from "./charts/tables";
import { XYChart } from "./charts/xy";
import { Heatmap, PieChart, ScatterChart, Stats } from "./charts/more";
import { EntryForm } from "./charts/form";

/**
 * The vetted L1 catalog (§4.3). Plain SVG and tables rendered by React, so
 * every artifact string is text (P6) and no generated code runs. Hosts that
 * want their own chart library can replace a component through
 * `renderers` on <BisqueSlot> (issue I4).
 */
export type { RendererProps } from "./charts/shared";
export { SankeyChart, XYChart, Kpi, Table, Grid, ActionTable, PieChart, ScatterChart, Heatmap, Stats, EntryForm };

export type RendererMap = { [K in Spec["component"]]?: (p: RendererProps<Extract<Spec, { component: K }>>) => ReactNode };

export const DEFAULT_RENDERERS: Required<RendererMap> = {
  sankey: SankeyChart,
  bar: XYChart,
  line: XYChart,
  area: XYChart,
  table: Table,
  kpi: Kpi,
  grid: Grid,
  actionTable: ActionTable,
  pie: PieChart,
  scatter: ScatterChart,
  heatmap: Heatmap,
  stats: Stats,
  form: EntryForm,
};
