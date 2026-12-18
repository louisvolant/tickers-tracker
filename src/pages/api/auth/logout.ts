import type { APIRoute } from 'astro';
import { POST as handlePost } from '@/server/routes/auth/logout';

export const POST: APIRoute = ({ request }) => handlePost(request);
