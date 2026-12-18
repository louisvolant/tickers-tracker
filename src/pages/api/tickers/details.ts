import type { APIRoute } from 'astro';
import { GET as handleGet } from '@/server/routes/tickers/details';

export const GET: APIRoute = ({ request }) => handleGet(request);
