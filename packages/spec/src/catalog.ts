/**
 * The L1 catalog as the model sees it. Kept next to the schema it documents
 * so the two change together; the conductor puts it in the cached system
 * prompt.
 */
export const CATALOG_LINE =
  "catalog: sankey(source,target,value,otherBucket) bar(x,y,series,stacked) line(x,y,series) area(x,y,series) pie(label,value,donut,otherBucket) scatter(x,y,label,series) heatmap(x,y,value) table(columns[highlight,bar],totals) kpi(value,target,compare) stats(items,compare) grid(rowKey,columns[edit→intent]) actionTable(rowKey,columns,inputs,action→intent) form(fields,args→intent) params(bind host.context.*|slider|select|toggle) caption";

export const SPEC_GUIDE = `## Spec format (propose_spec.draft)

{
  "kind": "spec",
  "body": {
    "component": "sankey" | "bar" | "line" | "area" | "pie" | "scatter" | "heatmap" | "table" | "kpi" | "stats" | "grid" | "actionTable" | "form",
    "title": { "<locale>": "≤80 chars", ... one entry per host locale },
    "caption": { "<locale>": "≤200 chars" },   // optional: a short plain-text note under the title, only when the user asks for one
    "data": <query>,
    "encode": <per component, below>,
    "params": { "<name>": { "bind": "host.context.<key>" } | { "control": "slider", "label": {..}, "min": n, "max": n, "step": n, "default": n } | { "control": "select", "label": {..}, "options": [{ "value": v, "label": {..} }], "default": v } | { "control": "toggle", "label": {..}, "default": bool } },
    "onClick": { "navigate": "<navigation name>", "args": { "<arg>": <argExpr> } },
    "otherBucket": { "maxTargets": n }   // sankey; bar uses { "maxCategories": n }, pie { "maxSlices": 2-12 }
  },
  "manifest": { "reads": [exactly the resources the query touches], "acts": [exactly the intents the spec invokes] },
  "placement": { "slot": "<slot id>", "label": { "<locale>": "≤40 chars" } }   // label only for page slots such as nav.primary
}

<query>:
{
  "scan": "<resource>",
  "join": [{ "on": "<field of scan, or resource.field of an already joined resource>", "to": "<the resource that field references>" }],
  "bucket": [{ "field": "<date field>", "by": "day" | "week" | "month" | "quarter" | "year", "as": "<new column name>" }],   // optional, ≤3: e.g. "per month" from a date; use "as" in groupBy/select/where/orderBy
  "where": [["<field>", "=" | "!=" | "<" | "<=" | ">" | ">=", <one value>], ["<field>", "in" | "notIn", [<value>, ...]], ["<field>", "match", ["Name", ...]], ["<field>", "isNull" | "notNull"]],
  "groupBy": ["<field>", ...],
  "measures": [{ "sum" | "avg" | "min" | "max" | "count" | "countDistinct": "<field>" | "*" (count only), "as": "<name>", "where": [<filter>, ...]? } | { "metric": "<metric name>", "as": "<name>" }],
                                       // a listed metric is the host's own definition of a number: use it whenever the user asks for that number
                                       // "where" on a measure counts only matching rows ("returned pieces" next to all pieces); use it rarely, exact values only
  "select": ["<field>", ...],          // instead of groupBy/measures, for plain row lists
  "orderBy": [["<output column>", "asc" | "desc"]],
  "compute": [{ "ratio": [num col, num col], "as": name, "percent": bool? } | { "share" | "running" | "change" | "pctChange": num col, "as": name }],   // optional, ≤6: worked out over the rows shown, in order; never order by them
  "limit": <integer, required, ≤ the resource's row cap>
}
Field names: unqualified = field of scan; fields of joined resources are qualified ("products.name").
Joins may only follow declared references (fields shown as "-> resource"). Each resource joins once.
<value>: a literal, a list of literals, { "param": "<name>" } (declared in params), or { "today": <days offset> } for dates.
"match" filters take the user's own words for names (e.g. ["Alder", "Brightway"]); the host resolves them to its real values and asks the user if a name is ambiguous. Use match for any name the user mentions; never guess ids.
Output columns are named exactly as written in groupBy/select, plus each measure's "as".

encode by component (every referenced name must be an output column):
- sankey: { "source": col, "target": col, "value": number col, "label": "value" | "share-of-source" | "share-of-total" }
- bar: { "x": col, "y": number col | [number cols], "series": col?, "stacked": bool?, "horizontal": bool?, "target": { "value": n, "label": {..}? }? }   // target: a dashed goal line, only when the user names a goal
- line, area: { "x": col, "y": number col | [number cols], "series": col?, "target": { "value": n }? }
- pie: { "label": col, "value": number col, "donut": bool? } — shares of a whole; one groupBy, one measure; add otherBucket for many labels
- scatter: { "x": number col, "y": number col, "label": col?, "series": col? } — two measures per group
- heatmap: { "x": col, "y": col, "value": number col } — two groupBy columns, one measure
- table: { "columns": [{ "field": col, "label": {..}?, "format": "number"|"money"|"percent"|"date"|"month"|"text"?, "highlight": [{ "op": "<"|"<="|">"|">="|"="|"!=", "value": v, "tone": "good"|"bad"|"warn" }]?, "bar": bool? }], "totals": bool? }
  highlight marks cells (first matching rule wins; at most 3); bar draws an in-cell bar for a number column; totals adds a sum row. Use them only when the user asks.
- kpi: { "value": number col, "target": { "value": n }?, "compare": <compare>? } — query has measures and no groupBy; target shows progress toward the user's goal
- stats: { "items": [{ "value": number col, "label": {..}?, "format"?, "target": { "value": n }? }], "compare": <compare>? } — 1-6 headline numbers from measures, no groupBy
  <compare>: { "field": "<date field the query filters on>", "by": "day" | "week" | "month" | "quarter" | "year", "better": "up" | "down"? } — "vs last month": the host reruns the query with that field's filter values moved back one "by" and shows the change. Only when the user asks for a comparison; the query must filter on the field (e.g. ["month", "=", { "param": "month" }] or ["date", ">=", { "today": -30 }]). better "down" when a fall is good news (costs, returns).
- grid: { "rowKey": col, "columns": [{ "field": col, "label"?, "format"?, "edit": { "intent": "<intent>", "value": "<arg that receives the edited value>", "args": { "<arg>": <argExpr> } }? }] }
- actionTable: { "rowKey": col, "columns": [...], "inputs": [{ "name": id, "label": {..}, "type": "number"|"text", "default"?, "min"?, "max"? }], "action": { "intent": "<intent>", "label": {..}, "args": { "<arg>": <argExpr> } } }
  One intent call per selected row; the host shows one confirmation for the whole batch.

- form: { "intent": "<intent>", "label": {..} (the submit button), "fields": [{ "name": id, "label": {..}, "type": "text"|"number"|"date"|"select", "options": { "value": col, "label": col? }? (select only: choices from the query's rows), "default"?, "min"?, "max"?, "required"? }], "args": { "<arg>": <argExpr> } }
  An entry form: one call to the intent on submit. Args use { "input": "<field name>" }, params, literals or today, never { "field" } (a form has no row). The query lists the choices for select fields.

<argExpr>: { "field": col } | { "input": "<row input name>" } | { "param": "<name>" } | { "literal": v | [v] } | { "today": days } | { "template": "text with {col} placeholders" } | { "list": [<argExpr>, ...] }

Never put HTML, CSS, URLs or scripts in any string. Do not write descriptions: the host generates the card text from the spec.`;
