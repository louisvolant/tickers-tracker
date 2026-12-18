export const TICKER_CACHE_CONTROL = 'private, no-store, max-age=0, must-revalidate';
export const API_ROBOTS_TAG = 'noindex, nofollow';

/**
 * Apply privacy and indexing response headers for sensitive / machine routes.
 */
export function applyRouteSecurityHeaders(pathname: string, headers: Headers): void {
  if (pathname.startsWith('/api/')) {
    headers.set('X-Robots-Tag', API_ROBOTS_TAG);
  }

  if (pathname.startsWith('/ticker/')) {
    headers.set('Cache-Control', TICKER_CACHE_CONTROL);
  }
}
