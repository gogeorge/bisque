/**
 * The L1 catalog as the model sees it. Kept next to the schema it documents
 * so the two change together; the conductor puts it in the cached system
 * prompt.
 */
export const CATALOG_LINE =
  "catalog: sankey(source,target,value,otherBucket) bar(x,y,series,stacked) line(x,y,series) area(x,y,series) table(columns) kpi(value) grid(rowKey,columns[edit→intent]) actionTable(rowKey,columns,inputs,action→intent) params(bind host.context.*|slider|select|toggle)";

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
  "where": [["<field>", "=" | "!=" | "<" | "<=" | ">" | ">=", <one value>], ["<field>", "in" | "notIn", [<value>, ...]], ["<field>", "match", ["Name", ...]], ["<field>", "isNull" | "notNull"]],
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

<argExpr>: { "field": col } | { "input": "<row input name>" } | { "param": "<name>" } | { "literal": v | [v] } | { "today": days } | { "template": "text with {col} placeholders" } | { "list": [<argExpr>, ...] }

Never put HTML, CSS, URLs or scripts in any string. Do not write descriptions: the host generates the card text from the spec.`;
