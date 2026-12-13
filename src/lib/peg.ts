/**
 * PEG (Price / Earnings-to-Growth) helpers shared by the watchlist and the
 * ticker details view.
 *
 * Pure logic only: no network calls and no storage access here, so this module
 * can be imported by both client components and server route handlers.
 */

/** Which valuation metric the watchlist currently displays. */
export type MetricMode = 'pe' | 'peg';

/** localStorage key for the metric switch (kept separate from display mode). */
export const METRIC_MODE_STORAGE_KEY = 'ticker_tracker_metric_mode';

/** KV cache prefix for computed PEG ratios. */
export const PEG_CACHE_PREFIX = 'peg:';

/** Growth estimates change quarterly, so a 12h cache is plenty. */
export const PEG_CACHE_TTL_SEC = 12 * 60 * 60;

export function isMetricMode(value: unknown): value is MetricMode {
  return value === 'pe' || value === 'peg';
}

type GrowthEstimate = { period?: string | null; growth?: number | null };

/**
 * Pick the forward-looking EPS growth estimate from a consensus estimate list.
 *
 * FY+1 is preferred because it matches the forward P/E we divide by; FY0 and
 * then any positive period are used as fallbacks. Negative growth makes PEG
 * meaningless, hence the `> 0` guard here.
 *
 * The two callers store growth in different units: raw `quoteSummary` gives a
 * fraction (`0.25` = +25%), while our own `ForwardConsensusData` already stores
 * a percentage (25). `toPercent` makes that difference explicit so the details
 * view cannot accidentally divide by a 100×-inflated growth figure.
 */
function pickForwardGrowth(
  estimates: GrowthEstimate[] | null | undefined,
  toPercent: (growth: number) => number
): number | null {
  if (!Array.isArray(estimates) || estimates.length === 0) return null;

  const hasGrowth = (e: GrowthEstimate) =>
    typeof e.growth === 'number' && Number.isFinite(e.growth) && e.growth > 0;

  const preferred =
    estimates.find((e) => e.period === '+1y' && hasGrowth(e)) ||
    estimates.find((e) => e.period === '0y' && hasGrowth(e)) ||
    estimates.find(hasGrowth);

  if (!preferred || preferred.growth === null || preferred.growth === undefined) return null;

  const percent = Number(toPercent(preferred.growth).toFixed(1));
  return Number.isFinite(percent) && percent > 0 ? percent : null;
}

/** Growth from raw `earningsTrend` values, expressed as fractions. */
export function pickForwardGrowthPercent(
  estimates: GrowthEstimate[] | null | undefined
): number | null {
  return pickForwardGrowth(estimates, (growth) => growth * 100);
}

/** Growth from `ForwardConsensusData.estimates`, already expressed in percent. */
export function pickForwardGrowthFromPercent(
  estimates: GrowthEstimate[] | null | undefined
): number | null {
  return pickForwardGrowth(estimates, (growth) => growth);
}

/**
 * PEG = Forward P/E ÷ expected EPS growth (in percent).
 *
 * Examples: a 24x forward P/E with 30% growth gives PEG 0.80 (cheap), while a
 * 24x P/E with 8% growth gives PEG 3.00 (expensive). Both inputs must be
 * positive: a negative growth rate would produce a negative "cheap-looking"
 * ratio, which is why it is reported as missing instead.
 *
 * `fallbackPeg` is Yahoo's own `defaultKeyStatistics.pegRatio`, used only when
 * growth is absent. It must never rescue an explicitly negative growth: the UI
 * promises no PEG in that case, and Yahoo's ratio uses a different horizon.
 */
export function computePeg(
  forwardPE: number | null | undefined,
  growthPercent: number | null | undefined,
  fallbackPeg?: number | null
): number | null {
  const hasPe =
    typeof forwardPE === 'number' && Number.isFinite(forwardPE) && forwardPE > 0;
  const growthIsNumber =
    typeof growthPercent === 'number' && Number.isFinite(growthPercent);
  const hasGrowth = growthIsNumber && growthPercent! > 0;

  if (hasPe && hasGrowth) {
    const peg = forwardPE! / growthPercent!;
    if (Number.isFinite(peg) && peg > 0) return Number(peg.toFixed(2));
  }

  // An explicit 0% or negative growth is not a missing value: never display a
  // PEG for it, even when Yahoo's ratio is available.
  if (growthIsNumber) return null;

  if (typeof fallbackPeg === 'number' && Number.isFinite(fallbackPeg) && fallbackPeg > 0) {
    return Number(fallbackPeg.toFixed(2));
  }

  return null;
}

/** PEG display uses two decimals (1.20x), unlike P/E's one decimal. */
export function formatPeg(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) return '—';
  return `${value.toFixed(2)}x`;
}
