import { jsonResponse } from '@/lib/http';
import { getSessionUser } from '@/lib/session';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  try {
    const user = await getSessionUser(request);
    return jsonResponse({ user });
  } catch (err) {
    console.error('Check auth error:', err);
    return jsonResponse({ user: null });
  }
}
