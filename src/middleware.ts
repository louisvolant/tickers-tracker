import { defineMiddleware } from 'astro:middleware';
import { env } from 'cloudflare:workers';
import { runWithWorkerEnv } from './lib/env';
import { getCanonicalRedirectUrl } from './lib/canonicalRequest';
import { applyRouteSecurityHeaders } from './lib/securityHeaders';

/**
 * Global Astro middleware:
 * - Enforces canonical HTTPS www origin redirect.
 * - Binds Cloudflare Worker env per request via AsyncLocalStorage.
 * - Applies non-cacheable / non-indexable headers on sensitive routes.
 */
export const onRequest = defineMiddleware(async (context, next) => {
  const redirect = getCanonicalRedirectUrl(context.request.url);
  if (redirect) {
    return Response.redirect(redirect, 301);
  }

  const response = await runWithWorkerEnv(env as Record<string, any>, () => next());
  applyRouteSecurityHeaders(context.url.pathname, response.headers);
  return response;
});
