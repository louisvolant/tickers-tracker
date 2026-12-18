import type { APIRoute } from 'astro';
import { GET as handleGet } from '@/server/routes/tickers/search';

export const GET: APIRoute = ({ request }) => handleGet(request);
