/**
 * Standard Web Fetch API helpers so route handlers and tests stay completely
 * framework-agnostic (no NextRequest / NextResponse coupling).
 */

export interface CookieOptions {
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: 'lax' | 'strict' | 'none';
  path?: string;
  maxAge?: number;
  expires?: Date;
}

/**
 * Parse a `Cookie` request header into a decoded key/value map.
 */
export function parseCookies(cookieHeader: string | null | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;

  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    if (!key) continue;
    const rawValue = part.slice(eqIndex + 1).trim();
    try {
      result[key] = decodeURIComponent(rawValue);
    } catch {
      result[key] = rawValue;
    }
  }

  return result;
}

/**
 * Read a single cookie value from a standard Web `Request`.
 */
export function getCookieFromRequest(request: Request, name: string): string | undefined {
  return parseCookies(request.headers.get('cookie'))[name];
}

/**
 * Serialize a cookie name/value/attributes into a valid `Set-Cookie` header string.
 */
export function serializeCookie(
  name: string,
  value: string,
  options: CookieOptions = {}
): string {
  const parts = [`${name}=${encodeURIComponent(value)}`];

  if (options.maxAge !== undefined) {
    parts.push(`Max-Age=${Math.floor(options.maxAge)}`);
  }
  if (options.expires) {
    parts.push(`Expires=${options.expires.toUTCString()}`);
  }
  if (options.path) {
    parts.push(`Path=${options.path}`);
  }
  if (options.sameSite) {
    const capitalized =
      options.sameSite === 'lax'
        ? 'Lax'
        : options.sameSite === 'strict'
          ? 'Strict'
          : 'None';
    parts.push(`SameSite=${capitalized}`);
  }
  if (options.httpOnly) {
    parts.push('HttpOnly');
  }
  if (options.secure) {
    parts.push('Secure');
  }

  return parts.join('; ');
}

/**
 * Append a `Set-Cookie` header onto an existing `Response`.
 */
export function appendCookie(
  response: Response,
  name: string,
  value: string,
  options: CookieOptions = {}
): Response {
  response.headers.append('Set-Cookie', serializeCookie(name, value, options));
  return response;
}

/**
 * Build a JSON `Response` with mutable headers.
 */
export function jsonResponse(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {}
): Response {
  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers,
  });
}

/**
 * Build a redirect `Response` with mutable headers (unlike `Response.redirect`,
 * which freezes headers and breaks subsequent `Set-Cookie` / `Cache-Control` calls).
 */
export function redirectResponse(
  url: string,
  status: 301 | 302 | 303 | 307 | 308 = 302,
  headersInit: Record<string, string> = {}
): Response {
  const headers = new Headers(headersInit);
  headers.set('Location', url);
  return new Response(null, { status, headers });
}
