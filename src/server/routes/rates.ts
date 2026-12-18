import { getExchangeRates } from '@/lib/exchangeRates';
import { jsonResponse } from '@/lib/http';
import { assertSameOrigin } from '@/lib/sameOrigin';

export const runtime = 'nodejs';

/**
 * GET /api/rates - EUR-based exchange rates, cached server-side (KV).
 */
export async function GET(request: Request) {
  const originError = assertSameOrigin(request);
  if (originError) return originError;

  try {
    const data = await getExchangeRates();
    return jsonResponse(data, {
      headers: { 'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400' },
    });
  } catch (err) {
    console.error('Error in /api/rates:', err);
    return jsonResponse({ error: 'Failed to fetch exchange rates' }, { status: 502 });
  }
}
