/**
 * The L1 catalog as the model sees it. Kept next to the schema it documents
 * so the two change together; the conductor puts it in the cached system
 * prompt.
 */
export const CATALOG_LINE =
  "catalog: sankey(source,target,value,otherBucket) bar(x,y,series,stacked) line(x,y,series) area(x,y,series) table(columns) kpi(value) grid(rowKey,columns[edit→intent]) actionTable(rowKey,columns,inputs,action→intent) params(bind host.context.*|slider|select|toggle|number) view+(combine,derive,highlight) query+(bucket,measure.where) board(params,blocks[view|metrics|series],gaps)";

export const SPEC_GUIDE = `## Spec format (propose_spec.draft)

{
  "kind": "spec",
  "body": {
    "component": "sankey" | "bar" | "line" | "area" | "table" | "kpi" | "grid" | "actionTable",
    "title": { "<locale>": "≤80 chars", ... one entry per host locale },
    "data": <query>,
    "encode": <per component, below>,
    "params": { "<name>": { "bind": "host.context.<key>" } | { "control": "slider", "label": {..}, "min": n, "max": n, "step": n, "default": n } | { "control": "select", "label": {..}, "options": [{ "value": v, "label": {..} }], "default": v } | { "control": "toggle", "label": {..}, "default": bool } },
    "onClick": { "navigate": "<navigation name>", "args": { "<arg>": <argExpr> } },
    "otherBucket": { "maxTargets": n }   // sankey only; bar uses { "maxCategories": n }
  },
  "manifest": { "reads": [exactly the resources the query touches], "acts": [exactly the intents the spec invokes] },
  "placement": { "slot": "<slot id>", "label": { "<locale>": "≤40 chars" } }   // label only for page slots such as nav.primary
}

<query>:
{
  "scan": "<resource>",
  "join": [{ "on": "<field of scan, or resource.field of an already joined resource>", "to": "<the resource that field references>" }],
  "where": [["<field>", "=" | "!=" | "<" | "<=" | ">" | ">=" | "in" | "notIn", <value>], ["<field>", "match", ["Name", ...]], ["<field>", "isNull" | "notNull"]],
  "groupBy": ["<field>", ...],
  "measures": [{ "sum" | "avg" | "min" | "max" | "count" | "countDistinct": "<field>" | "*" (count only), "as": "<name>" }],
  "select": ["<field>", ...],          // instead of groupBy/measures, for plain row lists
  "orderBy": [["<output column>", "asc" | "desc"]],
  "limit": <integer, required, ≤ the resource's row cap>
}
Field names: unqualified = field of scan; fields of joined resources are qualified ("products.name").
Joins may only follow declared references (fields shown as "-> resource"). Each resource joins once.
<value>: a literal, a list of literals, { "param": "<name>" } (declared in params), or { "today": <days offset> } for dates.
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

Optional on every view (all names are output columns):
- "combine": [{ "data": <query>, "on": [key cols] }] (≤2) — merge another query's rows by key columns both queries output, e.g. revenue by month from invoices with expenses by month from bills. Name measures differently ("revenue", "expenses"); a sum or count a side lacks reads 0.
- "derive": [{ "as": name, "value": <formula>, "label": {..}?, "format"? }] (≤8) — a computed column, in order, from earlier columns: net = revenue − expenses, margin = net as % of revenue, days overdue.
- "highlight": [{ "field": col, "op": "=" | "!=" | "<" | "<=" | ">" | ">=", "value": literal | { "today": n } | { "param": p }, "tone": "bad" | "warn" | "good" }] (≤6) — table/grid/actionTable rows, a kpi's value or single-series bars that match get the tone (first match wins). Use "bad" for overdue items and negative results.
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
  "blocks": [ { "width": "full" | "half" | "third", "spec": <card> }, ... ],   // 1–8 cards, at most 12 queries in all (combine counts)
  "gaps": [ { "what": { "<locale>": "≤80 chars" }, "reason": "not_in_app" | "not_allowed" | "needs_change" | "outside_data" | "not_supported" } ]
}
<card> is any view above without its own "params" (it uses the board's), or:
- metrics: { "component": "metrics", "title"?: {..}, "items": [{ "id": name, "label": {..}, "value": <formula over params and earlier metric ids>, "format"?, "highlight"?: [{ "op", "value": number, "tone" }] }] } — KPI cards computed from inputs, not from records.
- series: { "component": "series", "title": {..}, "x": { "label": {..}, "from": <formula>, "to": <formula>, "steps": 2–200, "format"? }, "lines": [{ "id": name, "label": {..}, "value": <formula using { "col": "x" }, params, metric ids and earlier lines> }], "format"?, "mark"?: { "at": <formula>, "label": {..} } } — a what-if chart such as revenue vs total cost by units sold, with the break-even point marked.
A calculator board reads nothing: manifest.reads and acts are empty and it never changes records.
"gaps": when part of a request cannot be built (the data is not in the reference, the role cannot read it, it would need a write, outside data such as bank feeds, or a kind of view the catalog lacks), build the rest and list each missing part in "gaps" with the closest reason. The host words the reason; do not explain it in the title. Use explain_limit only when nothing useful can be built.

<argExpr>: { "field": col } | { "input": "<row input name>" } | { "param": "<name>" } | { "literal": v | [v] } | { "today": days } | { "template": "text with {col} placeholders" } | { "list": [<argExpr>, ...] }

Never put HTML, CSS, URLs or scripts in any string. Do not write descriptions: the host generates the card text from the spec.`;
