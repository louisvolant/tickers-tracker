import { passwordMarker, verifyPassword } from '@/lib/authCrypto';
import { createSessionCookie } from '@/lib/session';
import { getRequestOrigin } from '@/lib/env';
import { appendCookie, jsonResponse } from '@/lib/http';
import { getUserRepository } from '@/lib/users';
import { assertSameOrigin } from '@/lib/sameOrigin';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  const originError = assertSameOrigin(request);
  if (originError) return originError;

  try {
    const { email, password } = await request.json();

    if (!email || !password) {
      return jsonResponse({ error: 'Email and password are required' }, { status: 400 });
    }

    const cleanEmail = email.trim().toLowerCase();
    const repo = getUserRepository();
    const user = await repo.findByEmail(cleanEmail);

    if (!user || !user.hashedPassword) {
      return jsonResponse({ error: 'Invalid email or password' }, { status: 401 });
    }

    const isValid = await verifyPassword(password, user.hashedPassword);
    if (!isValid) {
      return jsonResponse({ error: 'Invalid email or password' }, { status: 401 });
    }

    // Best-effort: a local database that has not applied migration 0003 must
    // never turn a valid credential check into a failed sign-in.
    try {
      await repo.updateLastLogin(user.id, Date.now());
    } catch (err) {
      console.warn('Could not update last_login_at:', err);
    }

    const sessionUser = {
      id: user.id,
      email: user.email,
      username: user.username,
      preferredCurrency: user.preferredCurrency,
    };

    const session = await createSessionCookie(
      sessionUser,
      getRequestOrigin(request).startsWith('https://'),
      // Bind the token to the current password hash so a later password
      // change invalidates it.
      passwordMarker(user.hashedPassword)
    );

    const response = jsonResponse(
      { user: sessionUser },
      { headers: { 'Cache-Control': 'private, no-store, max-age=0, must-revalidate' } }
    );
    appendCookie(response, session.name, session.value, session.options);
    return response;
  } catch (err) {
    console.error('Login error:', err);
    return jsonResponse({ error: 'Failed to sign in' }, { status: 500 });
  }
}
