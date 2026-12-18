import { getRequestOrigin } from '@/lib/env';
import { appendCookie, jsonResponse } from '@/lib/http';
import { clearedSessionCookieOptions, SESSION_COOKIE_NAME } from '@/lib/session';
import { assertSameOrigin } from '@/lib/sameOrigin';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  const originError = assertSameOrigin(request);
  if (originError) return originError;

  try {
    const response = jsonResponse({ success: true });
    appendCookie(
      response,
      SESSION_COOKIE_NAME,
      '',
      clearedSessionCookieOptions(getRequestOrigin(request).startsWith('https://'))
    );
    return response;
  } catch (err) {
    console.error('Logout error:', err);
    return jsonResponse({ error: 'Failed to log out' }, { status: 500 });
  }
}
