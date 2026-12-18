import type { APIRoute } from 'astro';
import { GET as handleGet } from '@/server/routes/auth/login-status';

export const GET: APIRoute = ({ request }) => handleGet(request);
