/**
 * Render diagnostics cross the custody boundary (§3.4, P1 exception b), so
 * counts are coarsened before they leave the host: row and distinct counts
 * become one of five buckets, and null shares are rounded to 10%.
 */
export const COUNT_BUCKETS = ["0", "1", "2-12", "13-50", ">50"] as const;
export type CountBucket = (typeof COUNT_BUCKETS)[number];

export function bucketCount(n: number): CountBucket {
  if (n <= 0) return "0";
  if (n === 1) return "1";
  if (n <= 12) return "2-12";
  if (n <= 50) return "13-50";
  return ">50";
}

/** Share in [0, 1] rounded to the nearest 0.1. */
export function bucketShare(share: number): number {
  if (!Number.isFinite(share)) return 0;
  return Math.round(Math.min(1, Math.max(0, share)) * 10) / 10;
}
