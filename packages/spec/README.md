# @bisquejs/spec

L1 spec schema, catalog, validator, describer, Adjust panel.

Part of [Bisque](https://github.com/gogeorge/bisque): contract-bounded, end-user generative customization for embedded web apps. A host declares a contract; its users ask for views and tools in plain language; a propose-only conductor returns a declarative spec that runs on the user's data in the browser. The model never sees a record.

```bash
npm i @bisquejs/spec
```

```ts
import { validateDraft, describeDraft, runAutomation } from "@bisquejs/spec";

const result = validateDraft(draft, manifest, { role: "member" }); // the host is the authority, not the model
const text = describeDraft(draft, manifest); // descriptions come from code
```

The L1 catalog (sankey, bar, line, area, table, kpi, grid, actionTable, pie, scatter, heatmap, funnel, waterfall, gauge, params with filter controls, and tabbed boards with `metrics` and `series` calculators), formulas (`expr`, `evalExpr`), `derive` (formulas, window columns, case labels), `steps` (`runPipeline`), `combine` and `highlight` on views, bucketed diagnostics, theme-token
validation, templates, and the automation schema and runner.

Every Bisque package shares one version; see the [changelog](https://github.com/gogeorge/bisque/blob/main/CHANGELOG.md). Documentation lives in the
[repository](https://github.com/gogeorge/bisque#readme).

MIT © Crasi
