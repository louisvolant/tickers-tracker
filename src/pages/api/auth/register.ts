import type { APIRoute } from 'astro';
import { POST as handlePost } from '@/server/routes/auth/register';

export const POST: APIRoute = ({ request }) => handlePost(request);
