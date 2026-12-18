import type { APIRoute } from 'astro';
import { GET as handleGet } from '@/server/routes/tickers/peg';

export const GET: APIRoute = ({ request }) => handleGet(request);
