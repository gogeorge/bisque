/**
 * Forecasts for a `forecast` step, computed in the browser from the rows a
 * view already has. Three models, all deterministic and bounded:
 *
 *   linear    a straight line through the points (least squares)
 *   trend     Holt's damped trend: a level and a slope that adapt to recent
 *             periods, the slope fading out over the horizon
 *   seasonal  Holt-Winters (additive, damped): level, slope and a repeating
 *             pattern of `season` periods (12 for months, 4 for quarters…)
 *
 * `auto` picks the one that best predicts the most recent periods when they
 * are held back, then refits it on everything. Smoothing parameters are
 * chosen by a fixed grid search on one-step-ahead errors. Each forecast comes
 * with a range: where the value is expected to fall with the given
 * probability, assuming errors like the model's past ones.
 */

export const FORECAST_METHODS = ["auto", "linear", "trend", "seasonal"] as const;
export type ForecastMethod = (typeof FORECAST_METHODS)[number];
export type FittedMethod = Exclude<ForecastMethod, "auto">;

export type ForecastPoint = { value: number; low: number | null; high: number | null };
export type ForecastFit = {
  method: FittedMethod;
  /** Periods in the repeating pattern, for the seasonal model. */
  season: number | null;
  points: ForecastPoint[];
  /** Mean absolute % error on the held-back periods, as the model predicted them from the ones before; null when there were too few. */
  error: number | null;
  /** How many recent periods were held back to choose and score the model. */
  heldOut: number;
};

/** Longest series a forecast reads; older periods are dropped. */
export const FORECAST_MAX_POINTS = 600;

type Model = { kind: FittedMethod; forecast: (h: number) => number[]; sd: (k: number) => number | null; sse: number };

const clean = (n: number) => Math.round(n * 1e6) / 1e6;
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

function linear(y: number[]): Model {
  const n = y.length;
  const ts = y.map((_, i) => i);
  const tbar = mean(ts);
  const ybar = mean(y);
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (ts[i] - tbar) * (y[i] - ybar);
    sxx += (ts[i] - tbar) ** 2;
  }
  const b = sxx ? sxy / sxx : 0;
  const a = ybar - b * tbar;
  const sse = y.reduce((acc, v, i) => acc + (v - (a + b * i)) ** 2, 0);
  const s = n > 2 ? Math.sqrt(sse / (n - 2)) : null;
  return {
    kind: "linear",
    sse,
    forecast: (h) => Array.from({ length: h }, (_, k) => a + b * (n + k)),
    sd: (k) => (s === null ? null : s * Math.sqrt(1 + 1 / n + (sxx ? (n - 1 + k - tbar) ** 2 / sxx : 0))),
  };
}

type Params = { alpha: number; beta: number; gamma: number; phi: number };

/** Runs additive damped exponential smoothing; `m` = 0 for no seasonal pattern. */
function smooth(y: number[], m: number, p: Params): { sse: number; count: number; level: number; trend: number; seasons: number[] } {
  const { alpha, beta, gamma, phi } = p;
  let level: number;
  let trend: number;
  const seasons = new Array(m).fill(0);
  let start: number;
  if (m) {
    const first = mean(y.slice(0, m));
    level = first;
    trend = (mean(y.slice(m, 2 * m)) - first) / m;
    for (let i = 0; i < m; i++) seasons[i] = y[i] - first;
    start = 0;
  } else {
    level = y[0];
    trend = y[1] - y[0];
    start = 1;
  }
  let sse = 0;
  let count = 0;
  for (let t = start; t < y.length; t++) {
    const si = m ? t % m : 0;
    const s = m ? seasons[si] : 0;
    const e = y[t] - (level + phi * trend + s);
    // The first season only sets the pattern up; its errors would flatter the fit.
    if (!m || t >= m) {
      sse += e * e;
      count++;
    }
    const next = alpha * (y[t] - s) + (1 - alpha) * (level + phi * trend);
    trend = beta * (next - level) + (1 - beta) * phi * trend;
    if (m) seasons[si] = gamma * (y[t] - next) + (1 - gamma) * s;
    level = next;
  }
  return { sse, count, level, trend, seasons };
}

const ALPHAS = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];
const BETAS = [0.02, 0.05, 0.1, 0.2, 0.3];
const GAMMAS = [0.05, 0.1, 0.2, 0.3, 0.5];
const PHIS = [0.8, 0.9, 0.95, 0.98, 1];

function exponential(y: number[], m: number): Model {
  let best: { p: Params; r: ReturnType<typeof smooth> } | null = null;
  for (const alpha of ALPHAS)
    for (const beta of BETAS)
      for (const phi of PHIS)
        for (const gamma of m ? GAMMAS : [0]) {
          const p = { alpha, beta, gamma, phi };
          const r = smooth(y, m, p);
          if (!best || r.sse < best.r.sse - 1e-9) best = { p, r };
        }
  const { p, r } = best!;
  const n = y.length;
  const params = m ? 4 + m : 3;
  const s = r.count > params ? Math.sqrt(r.sse / (r.count - params)) : r.count ? Math.sqrt(r.sse / r.count) : null;
  const damp = (h: number) => {
    let acc = 0;
    for (let i = 1; i <= h; i++) acc += p.phi ** i;
    return acc;
  };
  return {
    kind: m ? "seasonal" : "trend",
    sse: r.sse,
    forecast: (h) => Array.from({ length: h }, (_, k) => r.level + damp(k + 1) * r.trend + (m ? r.seasons[(n + k) % m] : 0)),
    // Var(k) = s² (1 + Σ_{j<k} c_j²), c_j = α(1 + β Σ_{i≤j} φ^i) + γ when j is a whole number of seasons.
    sd: (k) => {
      if (s === null) return null;
      let v = 1;
      for (let j = 1; j < k; j++) {
        const c = p.alpha * (1 + p.beta * damp(j)) + (m && j % m === 0 ? p.gamma : 0);
        v += c * c;
      }
      return s * Math.sqrt(v);
    },
  };
}

function build(kind: FittedMethod, y: number[], m: number): Model {
  return kind === "linear" ? linear(y) : exponential(y, kind === "seasonal" ? m : 0);
}

/** Shortest series each model is fitted on. */
const minLength = (kind: FittedMethod, m: number) => (kind === "linear" ? 2 : kind === "trend" ? 4 : 2 * m + 2);

/** The standard normal quantile (Acklam's approximation, |error| < 1.2e-9). */
export function normalQuantile(p: number): number {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  if (p < lo) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - lo) return -normalQuantile(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/** Fills gaps inside the series by straight lines between the values around them, and trims empty ends. */
function filled(values: (number | null)[]): { y: number[]; lead: number } {
  const first = values.findIndex((v) => v !== null && Number.isFinite(v));
  if (first < 0) return { y: [], lead: 0 };
  let last = values.length - 1;
  while (last > first && (values[last] === null || !Number.isFinite(values[last]!))) last--;
  const y: number[] = [];
  for (let i = first; i <= last; i++) {
    const v = values[i];
    if (v !== null && Number.isFinite(v)) y.push(v);
    else {
      let j = i + 1;
      while (values[j] === null || !Number.isFinite(values[j]!)) j++;
      const before = y[y.length - 1];
      const after = values[j]!;
      y.push(before + (after - before) / (j - i + 1));
    }
  }
  // Periods after the last value still count toward the horizon.
  return { y: y.slice(-FORECAST_MAX_POINTS), lead: values.length - 1 - last };
}

/**
 * Forecasts the next `periods` values of a series with one value per period
 * (empty for periods with no data). `season` is the length of the repeating
 * pattern, if the periods have one. `range` is the probability, in percent,
 * that each future value falls between low and high (0 for none).
 */
export function forecastSeries(values: readonly (number | null)[], opts: { periods: number; method?: ForecastMethod; season?: number | null; range?: number }): ForecastFit | null {
  const { y, lead } = filled([...values]);
  const n = y.length;
  if (!n) return null;
  const periods = opts.periods + lead;
  const m = opts.season && opts.season >= 2 ? opts.season : 0;
  const nonNegative = y.every((v) => v >= 0);
  const finish = (model: Model | null, kind: FittedMethod, error: number | null, heldOut: number): ForecastFit => {
    const z = opts.range ? normalQuantile(0.5 + opts.range / 200) : 0;
    const values = model ? model.forecast(periods) : new Array(periods).fill(y[0]);
    const floor = (v: number) => (nonNegative ? Math.max(0, v) : v);
    const points = values.slice(lead).map((v, i) => {
      const sd = model && opts.range ? model.sd(lead + i + 1) : null;
      return {
        value: clean(floor(v)),
        low: sd === null ? null : clean(floor(v - z * sd)),
        high: sd === null ? null : clean(floor(v + z * sd)),
      };
    });
    return { method: kind, season: kind === "seasonal" ? m : null, points, error, heldOut };
  };
  if (n < 2) return finish(null, "linear", null, 0);

  const kinds: FittedMethod[] = (["linear", "trend", "seasonal"] as const).filter((k) => (k !== "seasonal" || m) && n >= minLength(k, m));
  const wanted = opts.method && opts.method !== "auto" ? opts.method : null;
  const candidates = wanted && kinds.includes(wanted) ? [wanted] : kinds;

  // Hold back the latest periods, predict them from the rest, and keep the model that came closest.
  const h = Math.max(1, Math.min(opts.periods, m || 6, Math.floor(n / 4)));
  const scored = candidates.map((k) => {
    if (n - h < minLength(k, m)) return { k, mae: Number.POSITIVE_INFINITY, mape: null as number | null };
    const pred = build(k, y.slice(0, n - h), m).forecast(h);
    const actual = y.slice(n - h);
    const mae = mean(actual.map((v, i) => Math.abs(v - pred[i])));
    const pct = actual.flatMap((v, i) => (v ? [Math.abs((v - pred[i]) / v)] : []));
    return { k, mae, mape: pct.length ? clean(mean(pct) * 100) : null };
  });
  const tested = scored.filter((s) => Number.isFinite(s.mae));
  // A more complex model has to do clearly better (by 5%) to be chosen over a simpler one.
  let pick = tested[0] ?? scored[0];
  for (const s of tested.slice(1)) if (s.mae < pick.mae * 0.95) pick = s;
  return finish(build(pick.k, y, m), pick.k, tested.length ? pick.mape : null, tested.length ? h : 0);
}

/** Periods in a repeating pattern for data grouped by this period. */
export function seasonOf(bucket: string | undefined): number | null {
  return bucket === "month" ? 12 : bucket === "quarter" ? 4 : bucket === "week" ? 52 : bucket === "day" ? 7 : null;
}
