import type { APIRoute } from 'astro';
import { GET as handleGet, POST as handlePost } from '@/server/routes/cron/alerts';

export const GET: APIRoute = ({ request }) => handleGet(request);
export const POST: APIRoute = ({ request }) => handlePost(request);
