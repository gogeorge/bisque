/**
 * The L1 catalog as the model sees it. Kept next to the schema it documents
 * so the two change together; the conductor puts it in the cached system
 * prompt.
 */
export const CATALOG_LINE =
  "catalog: sankey(source,target,value,otherBucket) bar(x,y,series,stacked) line(x,y,series) area(x,y,series) table(columns) kpi(value) grid(rowKey,columns[edit→intent]) actionTable(rowKey,columns,inputs,action→intent) pie(label,value,donut) scatter(x,y,size,label,series) heatmap(x,y,value) funnel(stage,value) waterfall(x,value,total) gauge(value,min,max,target) params(bind host.context.*|slider|select[options|from]|toggle|number|date|dateRange|text|pick) view+(combine,derive[formula|window|cases],steps[derive|filter|group|sort|top+rest|forecast],highlight[field|when],onClick[navigate|set]) query+(where[any|all|contains],having,bucket,measure.where,percentile,stddev) board(params,tabs,blocks[view|metrics(value|from)|series],gaps)";

export const SPEC_GUIDE = `## Spec format (propose_spec.draft)

{
  "kind": "spec",
  "body": {
    "component": "sankey" | "bar" | "line" | "area" | "table" | "kpi" | "grid" | "actionTable" | "pie" | "scatter" | "heatmap" | "funnel" | "waterfall" | "gauge",
    "title": { "<locale>": "≤80 chars", ... one entry per host locale },
    "data": <query>,
    "encode": <per component, below>,
    "params": { "<name>": { "bind": "host.context.<key>" } | { "control": "slider", "label": {..}, "min": n, "max": n, "step": n, "default": n } | { "control": "select", "label": {..}, "options": [{ "value": v, "label": {..} }], "default": v } | { "control": "toggle", "label": {..}, "default": bool } | <filter control, below> },
    "onClick": { "navigate": "<navigation name>", "args": { "<arg>": <argExpr> } } | { "set": "<select, pick, text or date param>", "value": { "field": col } },
    "otherBucket": { "maxTargets": n }   // sankey only; bar uses { "maxCategories": n }
  },
  "manifest": { "reads": [exactly the resources the query touches], "acts": [exactly the intents the spec invokes] },
  "placement": { "slot": "<slot id>", "label": { "<locale>": "≤40 chars" } }   // label only for page slots such as nav.primary
}

<query>:
{
  "scan": "<resource>",
  "join": [{ "on": "<field of scan, or resource.field of an already joined resource>", "to": "<the resource that field references>" }],
  "where": [<condition>, ...],         // all must hold
  "groupBy": ["<field>", ...],
  "measures": [{ "sum" | "avg" | "min" | "max" | "count" | "countDistinct" | "stddev": "<field>" | "*" (count only), "as": "<name>" } | { "percentile": "<number field>", "p": 0–1, "as": "<name>" }],   // p 0.5 is the median
  "having": [<condition on output columns>, ...],   // filter grouped totals: customers billed over 10,000; on a query with measures and no groupBy, a threshold that leaves one row or none
  "select": ["<field>", ...],          // instead of groupBy/measures, for plain row lists
  "orderBy": [["<output column>", "asc" | "desc"]],
  "limit": <integer, required, ≤ the resource's row cap>
}
<condition>: ["<field>", "=" | "!=" | "<" | "<=" | ">" | ">=" | "in" | "notIn", <value>] | ["<text field>", "contains" | "notContains", <value>] (case-insensitive) | ["<field>", "match", ["Name", ...]] (top level of where only) | ["<field>", "isNull" | "notNull"] | { "any": [<condition>, ...] } (OR) | { "all": [<condition>, ...] } — groups nest 3 deep, ≤40 comparisons.
Field names: unqualified = field of scan; fields of joined resources are qualified ("products.name").
Joins may only follow declared references (fields shown as "-> resource"). Each resource joins once.
<value>: a literal, a list of literals, { "param": "<name>" } (declared in params), or { "today": <days offset> } for dates.
  { "param": p, "optional": true } leaves the comparison out while the param is empty (an "All" select, empty search, unpicked click); { "param": range, "part": "from" | "to" } reads one end of a dateRange.
"match" filters take the user's own words for names (e.g. ["Metro", "TABAC"]); the host resolves them to its real values and asks the user if a name is ambiguous. Use match for any name the user mentions; never guess ids.
Output columns are named exactly as written in groupBy/select, plus each measure's "as".

encode by component (every referenced name must be an output column):
- sankey: { "source": col, "target": col, "value": number col, "label": "value" | "share-of-source" | "share-of-total" }
- bar: { "x": col, "y": number col | [number cols], "series": col?, "stacked": bool?, "horizontal": bool? }
- line, area: { "x": col, "y": number col | [number cols], "series": col? }
- table: { "columns": [{ "field": col, "label": {..}?, "format": "number"|"money"|"percent"|"date"|"month"|"text"? }] }
- kpi: { "value": number col } — query has measures and no groupBy
- grid: { "rowKey": col, "columns": [{ "field": col, "label"?, "format"?, "edit": { "intent": "<intent>", "value": "<arg that receives the edited value>", "args": { "<arg>": <argExpr> } }? }] }
- actionTable: { "rowKey": col, "columns": [...], "inputs": [{ "name": id, "label": {..}, "type": "number"|"text", "default"?, "min"?, "max"? }], "action": { "intent": "<intent>", "label": {..}, "args": { "<arg>": <argExpr> } } }
  One intent call per selected row; the host shows one confirmation for the whole batch.
- pie: { "label": col, "value": number col, "donut": bool?, "format"? } — parts of a whole; fold a long tail with a "top" step and "rest".
- scatter: { "x": number col, "y": number col, "size": number col?, "label": col?, "series": col?, "format"?, "xFormat"? }
- heatmap: { "x": col, "y": col, "value": number col, "format"? } — two groupBy columns shaded by a number.
- funnel: { "stage": col, "value": number col, "format"? } — rows in stage order.
- waterfall: { "x": col, "value": number col, "total": {..}?, "format"? } — changes that add up (a cash or profit bridge).
- gauge: { "value": number col, "min": <formula>?, "max": <formula>, "target": <formula>?, "format"?, "label"? } — one number on a scale.

<filter control> (params a viewer sets; each value stays in the browser):
  { "control": "select", "label", "from": { "data": <query>, "value": col, "label": col? }, "optional": true, "default": v | null } — options read from the data (every customer's name); "optional" adds "All"
  { "control": "date", "label", "default": "YYYY-MM-DD" | { "today": n } | null, "min"?, "max"? }
  { "control": "dateRange", "label", "default": { "from": date | null, "to": date | null } }
  { "control": "text", "label", "default"?: "" } — search: { "any": [["name", "contains", { "param": "q", "optional": true }], ...] }
  { "control": "pick", "label" } — set by clicking a row, bar or slice of a card whose onClick is { "set": "<pick>", "value": { "field": col } }; every card that reads it filters, and clicking again clears it

Optional on every view (all names are output columns):
- "combine": [{ "data": <query>, "on": [key cols] }] (≤2) — merge another query's rows by key columns both queries output, e.g. revenue by month from invoices with expenses by month from bills. Name measures differently ("revenue", "expenses"); a sum or count a side lacks reads 0.
- "derive": [<computed column>] (≤8), in order, each from earlier columns:
    { "as": name, "value": <formula>, "label"?, "format"? } — net = revenue − expenses, margin = net as % of revenue, days overdue
    { "as": name, "window": { "fn": "prev" | "next" | "shift" | "running" | "moving" | "rank" | "share" | "trend", "of": col, "order"?: col, "desc"?: bool, "partition"?: [col | { "col": date col, "bucket": "year" }], "n"?: 1–60, "agg"?: "sum"|"avg"|"min"|"max"|"count", "by"?: { "along": date col, "days"? | "months"? | "years"? } }, "label"?, "format"? }
      prev/next: n rows before/after in order (month over month); shift: the row whose "along" date is moved by "by" (same month last year: years −1); running: running total (year to date: partition by { col, bucket: "year" }); moving: avg (or agg) of the last n rows; rank: 1 = largest; share: % of the partition's total; trend: straight-line fit
    { "as": name, "cases": [{ "when": [<condition on columns>], "then": {..} }], "else"?: {..}, "label"? } — a text label from the first case that holds (aging bands 0–30, 31–60, 60+; size tiers)
- "steps": [<step>] (≤6) — after derive, on the rows in the browser, in order:
    { "derive": [...] } | { "filter": [<condition on columns>] } (filter on computed columns) | { "group": { "by": [cols], "bucket"?: {..}, "measures": [<measure>] } } (regroup) | { "sort": [[col, "asc"|"desc"]] } (sort by computed columns)
    { "top": { "n": n, "rest"?: { "into": col, "label": {..} } } } — keep n rows; with rest, the others are added up into one "Other" row (sort first)
    { "forecast": { "along": date col grouped by period, "periods": 1–24, "cols": [number cols], "flag": name, "method"?: "auto" | "linear" | "trend" | "seasonal", "season"?: 2–52, "range"?: 0–99 } } — forecasts cols; the flag column is 1 on projected rows. "auto" (default) picks a straight line, a damped trend or a trend with a repeating pattern (12 for months, 4 for quarters) by how well each predicted the latest periods held back. With "range" (default 80; 0 for none) each col also gets <col>_low and <col>_high. Line and area charts draw the forecast dashed with the range shaded and say how it was made. Say it is a projection in the title.
- "highlight": [{ "field": col, "op": "=" | "!=" | "<" | "<=" | ">" | ">=", "value": literal | { "today": n } | { "param": p }, "tone": "bad" | "warn" | "good" } | { "when": [<condition on columns>], "tone" }] (≤6) — rows of tables, a kpi's or gauge's value, bars, slices, points and stages that match get the tone (first match wins). Use "bad" for overdue items and negative results.
Query extras:
- "bucket": { "<date field in groupBy or select>": "day" | "week" | "month" | "quarter" | "year" } — group a date by calendar period (the value becomes the period's first day). Use it for monthly comparisons instead of asking for a month field.
- a measure may carry its own filter: { "sum": "amount", "as": "income", "where": [["type", "=", "income"]] } (no "match" there).

<formula>: a number | { "col": col } | { "param": p } | { "add" | "mul" | "min" | "max": [f, f, ...] } | { "sub" | "div" | "pct": [f, f] } | { "abs" | "round" | "ceil" | "floor" | "positive": f } | { "daysSince": date col } | { "daysUntil": date col }
"pct" is a ÷ b × 100 (pair it with format "percent"). "positive" keeps a value above zero and empties the rest (break-even units = ceil(fixed ÷ positive(price − variable cost))). Division by zero and missing values give an empty cell, never a guess; min and max skip empty inputs. At most 8 levels and 64 parts.

## Boards (several cards on one page, and calculators)

When the user asks for a page, dashboard or tool with several parts (KPI cards plus tables plus charts), or a calculator over numbers they type, propose one draft whose body is a board:
{
  "component": "board",
  "title": {..},
  "params": { ... },          // shared by every card; "number" inputs for what-if values: { "control": "number", "label": {..}, "default": n, "min"?: n, "max"?: n, "step"?: n, "format"?: "money"|"number"|"percent" }
  "tabs"?: [{..}, ...],      // 2–6 tab names; each block then takes "tab": index. Use tabs for more than 8 cards.
  "blocks": [ { "width": "full" | "half" | "third", "tab"?: n, "spec": <card> }, ... ],   // ≤8 cards and ≤12 queries per tab (combine, metric "from" and select "from" count)
  "gaps": [ { "what": { "<locale>": "≤80 chars" }, "reason": "not_in_app" | "not_allowed" | "needs_change" | "outside_data" | "not_supported" } ]
}
<card> is any view above without its own "params" (it uses the board's), or:
- metrics: { "component": "metrics", "title"?: {..}, "items": [{ "id": name, "label": {..}, "value": <formula over params and earlier metric ids as { "col": id }> | "from": { "data": <query>, "combine"?, "derive"?, "steps"?, "col": col, "reduce"?: "first"|"last"|"sum"|"avg"|"min"|"max"|"count"|"slope" }, "format"?, "highlight"?: [{ "op", "value": number, "tone" }] }] } — KPI cards computed from inputs, or from the data with "from" (cash runway: cash from bank accounts ÷ average monthly bills).
- series: { "component": "series", "title": {..}, "x": { "label": {..}, "from": <formula>, "to": <formula>, "steps": 2–200, "format"? }, "lines": [{ "id": name, "label": {..}, "value": <formula using { "col": "x" }, params, metric ids and earlier lines> }], "format"?, "mark"?: { "at": <formula>, "label": {..} } } — a what-if chart such as revenue vs total cost by units sold, with the break-even point marked.
A calculator board with no "from" reads nothing: manifest.reads and acts are empty and it never changes records.
"gaps": when part of a request cannot be built (the data is not in the reference, the role cannot read it, it would need a write, outside data such as bank feeds, or a kind of view the catalog lacks), build the rest and list each missing part in "gaps" with the closest reason. The host words the reason; do not explain it in the title. Use explain_limit only when nothing useful can be built.

<argExpr>: { "field": col } | { "input": "<row input name>" } | { "param": "<name>" } | { "literal": v | [v] } | { "today": days } | { "template": "text with {col} placeholders" } | { "list": [<argExpr>, ...] }

Never put HTML, CSS, URLs or scripts in any string. Do not write descriptions: the host generates the card text from the spec.`;
