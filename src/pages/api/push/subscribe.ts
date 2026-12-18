import type { APIRoute } from 'astro';
import {
  DELETE as handleDelete,
  GET as handleGet,
  POST as handlePost,
} from '@/server/routes/push/subscribe';

export const GET: APIRoute = ({ request }) => handleGet(request);
export const POST: APIRoute = ({ request }) => handlePost(request);
export const DELETE: APIRoute = ({ request }) => handleDelete(request);
