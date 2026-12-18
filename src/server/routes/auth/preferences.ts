import { getRequestOrigin } from '@/lib/env';
import { appendCookie, jsonResponse } from '@/lib/http';
import { buildRefreshedSessionCookie, getSessionUser } from '@/lib/session';
import { ISO_FIAT_CURRENCIES } from '@/lib/currencies';
import { getUserRepository } from '@/lib/users';
import { assertSameOrigin } from '@/lib/sameOrigin';

export const runtime = 'nodejs';

/**
 * PATCH /api/auth/preferences - Update the user's preferred reference currency.
 */
export async function PATCH(request: Request) {
  const originError = assertSameOrigin(request);
  if (originError) return originError;

  const sessionUser = await getSessionUser(request);
  if (!sessionUser) {
    return jsonResponse({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    let preferredCurrency: unknown;
    try {
      ({ preferredCurrency } = await request.json());
    } catch {
      return jsonResponse({ error: 'Invalid request body' }, { status: 400 });
    }

    if (typeof preferredCurrency !== 'string' || !ISO_FIAT_CURRENCIES.has(preferredCurrency.toUpperCase())) {
      return jsonResponse({ error: 'Invalid currency code' }, { status: 400 });
    }

    const code = preferredCurrency.toUpperCase();

    const repo = getUserRepository();
    const user = await repo.findById(sessionUser.id);
    if (!user) {
      return jsonResponse({ error: 'User not found' }, { status: 404 });
    }

    await repo.updatePreferredCurrency(user.id, code);

    const updated = { ...sessionUser, preferredCurrency: code };
    const session = await buildRefreshedSessionCookie(
      updated,
      getRequestOrigin(request).startsWith('https://')
    );

    const response = jsonResponse({ user: updated });
    appendCookie(response, session.name, session.value, session.options);
    return response;
  } catch (err) {
    console.error('Error updating preferences:', err);
    return jsonResponse({ error: 'Failed to update preferences' }, { status: 500 });
  }
}
