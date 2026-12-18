import type { APIRoute } from 'astro';
import {
  DELETE as handleDelete,
  GET as handleGet,
  PATCH as handlePatch,
  POST as handlePost,
} from '@/server/routes/tickers/index';

export const GET: APIRoute = ({ request }) => handleGet(request);
export const POST: APIRoute = ({ request }) => handlePost(request);
export const PATCH: APIRoute = ({ request }) => handlePatch(request);
export const DELETE: APIRoute = ({ request }) => handleDelete(request);
