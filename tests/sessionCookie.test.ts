import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  clearedSessionCookieOptions,
  createSessionCookie,
  getSessionSecret,
  SessionPayload,
} from '../src/lib/session';
import {
  appendCookie,
  getCookieFromRequest,
  parseCookies,
  redirectResponse,
  serializeCookie,
} from '../src/lib/http';
import { verifySession } from '../src/lib/authCrypto';
import { SessionUser } from '../src/lib/types';

const user: SessionUser = {
  id: 'usr_test',
  email: 'test@example.com',
  username: 'Tester',
};

describe('Session cookie', () => {
  test('builds a 30-day HttpOnly SameSite=Lax session cookie', async () => {
    const before = Date.now();
    const cookie = await createSessionCookie(user, true);

    assert.equal(cookie.name, 'tt_session');
    assert.equal(cookie.options.httpOnly, true);
    assert.equal(cookie.options.secure, true);
    assert.equal(cookie.options.sameSite, 'lax');
    assert.equal(cookie.options.path, '/');
    assert.equal(cookie.options.maxAge, 30 * 24 * 60 * 60);
    assert.ok(cookie.options.expires.getTime() >= before + 29 * 24 * 60 * 60 * 1000);

    const payload = await verifySession<SessionPayload>(cookie.value, getSessionSecret());
    assert.ok(payload);
    assert.deepEqual(payload.user, user);
  });

  test('does not force Secure on plain HTTP development origins', async () => {
    const cookie = await createSessionCookie(user, false);
    assert.equal(cookie.options.secure, false);
  });

  test('embeds the password marker so rotation can invalidate old tokens', async () => {
    const cookie = await createSessionCookie(user, true, 'salt-marker-01');
    const payload = await verifySession<SessionPayload>(cookie.value, getSessionSecret());
    assert.equal(payload?.pwd, 'salt-marker-01');
  });

  test('parses cookies from standard Request headers and serializes Set-Cookie', () => {
    const req = new Request('http://localhost:3000/api/auth/me', {
      headers: { cookie: 'foo=bar; tt_session=abc%20123; empty=' },
    });

    assert.deepEqual(parseCookies(req.headers.get('cookie')), {
      foo: 'bar',
      tt_session: 'abc 123',
      empty: '',
    });
    assert.equal(getCookieFromRequest(req, 'tt_session'), 'abc 123');
    assert.equal(getCookieFromRequest(req, 'missing'), undefined);

    const header = serializeCookie('tt_session', 'tok', {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 60,
    });
    assert.ok(header.includes('tt_session=tok'));
    assert.ok(header.includes('HttpOnly'));
    assert.ok(header.includes('Secure'));
    assert.ok(header.includes('SameSite=Lax'));
    assert.ok(header.includes('Path=/'));
    assert.ok(header.includes('Max-Age=60'));
  });

  test('redirectResponse allows appending Set-Cookie and Cache-Control headers', () => {
    const res = redirectResponse('https://www.tickertracker.net/?auth_success=true', 303, {
      'Cache-Control': 'private, no-store',
    });
    appendCookie(res, 'tt_session', '', clearedSessionCookieOptions(true));

    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), 'https://www.tickertracker.net/?auth_success=true');
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.ok((res.headers.get('set-cookie') || '').includes('Max-Age=0'));
  });
});
