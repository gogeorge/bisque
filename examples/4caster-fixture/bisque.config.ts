import { contract } from "./src/contract";
import { derivedResources, monthTableSalesTotal } from "./src/calc";
import { seedStore } from "./src/store";

/**
 * What 4caster's `src/bisque.config.ts` would export: the contract, plus the
 * fixture checks `bisque review` and `bisque check` run. The derived `sales`
 * total for a fixture month must equal the month table's own total (H7).
 */
export default contract;

const store = seedStore();

export const fixtures = {
  derived: [
    {
      label: "fixture 2026-09",
      resource: "sales",
      field: "value_ron",
      rows: () => derivedResources.sales(store),
      where: (r: Record<string, unknown>) => r.month === "2026-09-01",
      expected: () => monthTableSalesTotal(store, "2026-09-01"),
    },
  ],
};
