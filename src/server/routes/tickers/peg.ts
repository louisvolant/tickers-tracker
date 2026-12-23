import { jsonResponse } from '@/lib/http';
import { getPegRatios } from '@/lib/yahooFinance';
import { assertSameOrigin } from '@/lib/sameOrigin';
import { parseTickerSymbols } from '@/lib/batchTickers';

export const runtime = 'nodejs';

/** A watchlist can outgrow the 25-symbol add limit; PEG calls are cached. */
const PEG_MAX_SYMBOLS = 50;

/**
 * `quoteSummary` is a separate Yahoo request per symbol, unlike the batched
 * quote endpoint. This in-isolate speed bump keeps one public caller from
 * burning the app's Yahoo quota; it is not a distributed quota (Workers
 * isolates do not share module state), but the 12h KV cache does the rest.
 */
const RATE_WINDOW_MS = 60_000;
// Allows a 50-symbol watchlist to be loaded in small chunks (e.g. 8 per request)
// to stay under Cloudflare Workers' per-invocation subrequest limit.
const RATE_LIMIT = 24;
const rateHits = new Map<string, number[]>();

function clientKey(request: Request): string {
  return (
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

function isRateLimited(key: string): boolean {
  const now = Date.now();
  const hits = (rateHits.get(key) || []).filter((time) => now - time < RATE_WINDOW_MS);
  if (hits.length >= RATE_LIMIT) {
    rateHits.set(key, hits);
    return true;
  }
  hits.push(now);
  rateHits.set(key, hits);

  // Bound memory when a caller rotates IPs.
  if (rateHits.size > 500) {
    for (const [ip, times] of rateHits) {
      if (times.every((time) => now - time >= RATE_WINDOW_MS)) rateHits.delete(ip);
      if (rateHits.size <= 500) break;
    }
  }
  return false;
}

/**
 * GET /api/tickers/peg?symbols=AAPL,MSFT
 *
 * PEG values for the watchlist's PEG display mode. Growth estimates come from
 * Yahoo's per-symbol `quoteSummary`, so results are cached server-side for 12h
 * and this route is only called when the user switches to that mode.
 *
 * Guest users keep their watchlist in IndexedDB, hence no session check: the
 * route is a read-only enrichment of symbols the caller already has.
 */
export async function GET(request: Request) {
  const originError = assertSameOrigin(request);
  if (originError) return originError;

  if (isRateLimited(clientKey(request))) {
    return jsonResponse({ error: 'Too many PEG requests' }, { status: 429 });
  }

  const { searchParams } = new URL(request.url);
  const symbols = parseTickerSymbols(
    searchParams.get('symbols') || searchParams.get('symbol')
  );

  if (symbols.length === 0) {
    return jsonResponse({ error: 'Missing symbols query parameter' }, { status: 400 });
  }

  if (symbols.length > PEG_MAX_SYMBOLS) {
    return jsonResponse(
      { error: `Too many symbols. Maximum: ${PEG_MAX_SYMBOLS}` },
      { status: 400 }
    );
  }

  try {
    const pegs = await getPegRatios(symbols);
    // The 12h cache lives server-side (KV); the browser must not pin a stale
    // map across mode switches or manual refreshes.
    return jsonResponse(
      { pegs },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (error) {
    console.error('Error in /api/tickers/peg:', error);
    return jsonResponse({ error: 'Failed to fetch PEG ratios' }, { status: 500 });
  }
}
