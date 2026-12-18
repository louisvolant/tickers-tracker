import type { APIRoute } from 'astro';
import { PATCH as handlePatch } from '@/server/routes/auth/preferences';

export const PATCH: APIRoute = ({ request }) => handlePatch(request);
