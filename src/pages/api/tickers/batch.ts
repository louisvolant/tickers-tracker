import type { APIRoute } from 'astro';
import { POST as handlePost } from '@/server/routes/tickers/batch';

export const POST: APIRoute = ({ request }) => handlePost(request);
