import type { APIRoute } from 'astro';
import { POST as handlePost } from '@/server/routes/tickers/reorder';

export const POST: APIRoute = ({ request }) => handlePost(request);
