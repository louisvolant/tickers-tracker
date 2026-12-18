import { jsonResponse } from '@/lib/http';
import { getTickerDetails } from '@/lib/yahooFinance';
import { assertSameOrigin } from '@/lib/sameOrigin';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  const originError = assertSameOrigin(request);
  if (originError) return originError;

  const { searchParams } = new URL(request.url);
  const symbol = searchParams.get('symbol');
  const range = (searchParams.get('range') || '1mo') as '1d' | '5d' | '1mo' | '6mo' | '1y' | '5y';

  if (!symbol) {
    return jsonResponse({ error: 'Missing symbol parameter' }, { status: 400 });
  }

  try {
    const details = await getTickerDetails(symbol, range);
    if (!details) {
      return jsonResponse({ error: 'Ticker details not found' }, { status: 404 });
    }
    return jsonResponse(details);
  } catch (error) {
    console.error(`Error in /api/tickers/details for ${symbol}:`, error);
    return jsonResponse({ error: 'Failed to fetch ticker details' }, { status: 500 });
  }
}
