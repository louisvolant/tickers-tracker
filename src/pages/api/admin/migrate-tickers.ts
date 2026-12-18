import type { APIRoute } from 'astro';
import { POST as handlePost } from '@/server/routes/admin/migrate-tickers';

export const POST: APIRoute = ({ request }) => handlePost(request);
