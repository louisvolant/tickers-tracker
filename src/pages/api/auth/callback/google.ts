import type { APIRoute } from 'astro';
import { GET as handleGet } from '@/server/routes/auth/callback/google';

export const GET: APIRoute = ({ request }) => handleGet(request);
