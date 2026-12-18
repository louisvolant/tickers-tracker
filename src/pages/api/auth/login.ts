import type { APIRoute } from 'astro';
import { POST as handlePost } from '@/server/routes/auth/login';

export const POST: APIRoute = ({ request }) => handlePost(request);
