import { getRequestOrigin } from '@/lib/env';
import { appendCookie, jsonResponse } from '@/lib/http';
import { clearedSessionCookieOptions, getSessionUser, SESSION_COOKIE_NAME } from '@/lib/session';
import { kvDelete } from '@/lib/kv';
import { getUserRepository } from '@/lib/users';
import { assertSameOrigin } from '@/lib/sameOrigin';
import { getWatchlistRepository } from '@/lib/tickerStore';

export const runtime = 'nodejs';

async function handleDeleteAccount(request: Request) {
  const originError = assertSameOrigin(request);
  if (originError) return originError;

  const sessionUser = await getSessionUser(request);
  if (!sessionUser) {
    return jsonResponse({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const repo = getUserRepository();
    const user = await repo.findById(sessionUser.id);

    // Delete watchlist rows through the repository (D1 cascade or KV delete),
    // then the per-user side data that still lives in KV. The explicit KV
    // delete also removes a legacy mirror left behind after the D1 cutover.
    await getWatchlistRepository().deleteAll(sessionUser.id);
    await kvDelete(`user:tickers:${sessionUser.id}`);
    await kvDelete(`alert:state:${sessionUser.id}`);
    await kvDelete(`push:subs:${sessionUser.id}`);

    // Delete the account through the repository: D1 row in d1/dual mode, both
    // KV keys in kv/dual mode.
    await repo.delete(sessionUser.id);

    // Transition cleanup: in pure D1 mode the legacy KV keys are no longer
    // written by the repository, so remove them explicitly if they still exist.
    if (user?.email) {
      await kvDelete(`user:by-email:${user.email.toLowerCase()}`);
    }
    await kvDelete(`user:by-id:${sessionUser.id}`);

    const response = jsonResponse({ success: true, message: 'Account deleted successfully' });
    appendCookie(
      response,
      SESSION_COOKIE_NAME,
      '',
      clearedSessionCookieOptions(getRequestOrigin(request).startsWith('https://'))
    );
    return response;
  } catch (err) {
    console.error('Delete account error:', err);
    return jsonResponse({ error: 'Failed to delete account' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  return handleDeleteAccount(request);
}

export async function POST(request: Request) {
  return handleDeleteAccount(request);
}
