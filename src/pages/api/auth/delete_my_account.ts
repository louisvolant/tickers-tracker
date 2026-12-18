import type { APIRoute } from 'astro';
import { DELETE as handleDelete, POST as handlePost } from '@/server/routes/auth/delete_my_account';

export const DELETE: APIRoute = ({ request }) => handleDelete(request);
export const POST: APIRoute = ({ request }) => handlePost(request);
