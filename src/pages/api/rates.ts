import type { APIRoute } from 'astro';
import { GET as handleGet } from '@/server/routes/rates';

export const GET: APIRoute = ({ request }) => handleGet(request);
