/** Prices in US dollars per million tokens, as Anthropic lists them for its own API. */
export type ModelPrice = { input: number; output: number; cacheRead: number; cacheWrite: number };

export type ModelOption = {
  /** Short name accepted wherever a model id is, e.g. `BISQUE_MODEL=sonnet`. */
  alias: string;
  id: string;
  label: string;
  describe: string;
  price: ModelPrice;
  /** Some models charge more for a request whose whole prompt is longer than `over` tokens. */
  longPrompt?: { over: number; price: ModelPrice };
};

/** When the prices below were last read from https://platform.claude.com/docs/en/about-claude/pricing. */
export const PRICES_CHECKED = "2026-12-23";

/**
 * The models a host chooses between: one per price, because a choice between
 * two models that cost the same is not a cost choice. When a newer model
 * takes over a price, it replaces the entry; the older id still works
 * anywhere a model id is accepted.
 */
export const MODEL_OPTIONS = [
  {
    alias: "haiku",
    id: "claude-haiku-5-5",
    label: "Claude Haiku 5.5",
    describe: "The cheapest. Suits short requests on small contracts.",
    price: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
    longPrompt: { over: 100_000, price: { input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 } },
  },
  {
    alias: "sonnet",
    id: "claude-sonnet-5-6",
    label: "Claude Sonnet 5.6",
    describe: "Half the price of the default.",
    price: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  },
  {
    alias: "opus",
    id: "claude-opus-5-6",
    label: "Claude Opus 5.6",
    describe: "The default.",
    price: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  },
  {
    alias: "fable",
    id: "claude-fable-5-2",
    label: "Claude Fable 5.2",
    describe: "The most capable, at twice the price of the default.",
    price: { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
  },
] as const satisfies readonly ModelOption[];

export const DEFAULT_MODEL = "claude-opus-5-6";

/** Models that are not offered but can still answer: an older id a host pinned, or a refusal fallback. */
const OTHER_PRICES: Record<string, ModelPrice> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
};

/** `sonnet` → `claude-sonnet-5-6`. Anything that is not an alias is taken as a model id and kept as it is. */
export function resolveModel(name: string | undefined): string {
  const n = name?.trim();
  if (!n) return DEFAULT_MODEL;
  return MODEL_OPTIONS.find((o) => o.alias === n.toLowerCase())?.id ?? n;
}

/**
 * What one call cost at list price, in US dollars, or null for a model whose
 * price is not known here. Null is not zero: callers must not bill or budget
 * an unknown model as free.
 */
export function modelCost(model: string, u: { input: number; output: number; cacheRead: number; cacheWrite: number }): number | null {
  const o: ModelOption | undefined = MODEL_OPTIONS.find((x) => x.id === model);
  const long = o?.longPrompt && u.input + u.cacheRead + u.cacheWrite > o.longPrompt.over;
  const p = long ? o.longPrompt!.price : (o?.price ?? OTHER_PRICES[model]);
  if (!p) return null;
  return (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite) / 1_000_000;
}
