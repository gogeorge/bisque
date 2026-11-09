import type { ContractModel, FieldModel, ResourceModel } from "./model";
import { options } from "./model";

/**
 * Made-up rows for whatever contract the form describes, standing in for
 * the records a host already holds in the browser. Deterministic, so the
 * page reads the same on every visit and in tests.
 */

const NAMES = ["Alder", "Birch", "Cedar", "Dunmore", "Elm", "Fir", "Gorse", "Hazel", "Ivy", "Juniper", "Larch", "Maple", "Nettle", "Oak", "Poplar", "Quince"];

export type Rows = Record<string, Record<string, unknown>[]>;

/** Today, and the first of this month and the two before it, as the sample sees them. */
export function sampleDates(now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const months = [2, 1, 0].map((back) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
    return d.toISOString().slice(0, 10);
  });
  return { today, months, month: months[2] };
}

const singular = (s: string) => s.replace(/ies$/, "y").replace(/s$/, "");
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** How many rows a resource gets: ones that link to others are the busy ones, like orders. */
function countFor(r: ResourceModel) {
  const links = r.fields.filter((f) => f.type === "link").length;
  return Math.min(r.cap, links ? 40 * links : 8);
}

function value(f: FieldModel, r: ResourceModel, i: number, counts: Record<string, number>, dates: ReturnType<typeof sampleDates>, span: number): unknown {
  const n = (i + 3) * (f.name.length + 7);
  switch (f.type) {
    case "number":
      return 10 + ((n * 37) % 490);
    case "date":
    case "datetime": {
      const d = new Date(`${dates.today}T08:00:00Z`);
      d.setUTCDate(d.getUTCDate() - ((i * 5) % 75));
      return f.type === "date" ? d.toISOString().slice(0, 10) : d.toISOString();
    }
    case "month":
      return dates.months[i % dates.months.length];
    case "choice": {
      const opts = options(f.options);
      return opts[(i * 7 + f.name.length) % opts.length];
    }
    case "yesno":
      return i % 3 === 0;
    case "link": {
      // Each link walks its targets at a different pace (the first one every
      // row, the next once the first has gone round), so an order's account
      // and product cross every way instead of moving in step.
      const total = counts[f.to] ?? 0;
      return total ? `${f.to}-${(Math.floor(i / span) + span - 1) % total}` : null;
    }
    default: {
      const word = cap(singular(r.label.trim() || r.name).replace(/_/g, " "));
      return /name|title/.test(f.name)
        ? `${NAMES[i % NAMES.length]} ${word}${i >= NAMES.length ? ` ${Math.floor(i / NAMES.length) + 1}` : ""}`
        : `${cap(f.name.replace(/_/g, " "))} ${i + 1}`;
    }
  }
}

export function sampleRows(m: ContractModel, now = new Date()): Rows {
  const dates = sampleDates(now);
  const counts = Object.fromEntries(m.resources.map((r) => [r.name, countFor(r)]));
  return Object.fromEntries(
    m.resources.map((r) => [
      r.name,
      Array.from({ length: counts[r.name] }, (_, i) => {
        let span = 1;
        const row: Record<string, unknown> = { id: `${r.name}-${i}` };
        for (const f of r.fields) {
          row[f.name] = value(f, r, i, counts, dates, span);
          if (f.type === "link") span *= Math.max(1, counts[f.to] ?? 1);
        }
        return row;
      }),
    ]),
  );
}
