import { test, describe } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { applyRouteSecurityHeaders, TICKER_CACHE_CONTROL } from '../src/lib/securityHeaders';

function parseHeadersFile(content: string): Map<string, Record<string, string>> {
  const sections = new Map<string, Record<string, string>>();
  let currentPath: string | null = null;

  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (!/^\s/.test(rawLine)) {
      currentPath = trimmed;
      if (!sections.has(currentPath)) sections.set(currentPath, {});
    } else if (currentPath) {
      const idx = trimmed.indexOf(':');
      if (idx > 0) {
        const key = trimmed.slice(0, idx).trim().toLowerCase();
        const value = trimmed.slice(idx + 1).trim();
        sections.get(currentPath)![key] = value;
      }
    }
  }

  return sections;
}

/**
 * /ticker/[symbol] renders per-user data (reference target, personal notes),
 * so its cache policy is enforced in Astro middleware and asserted here.
 */
describe('Ticker page cache policy', () => {
  test('forbids storage in every cache (private + no-store)', () => {
    const headers = new Headers();
    applyRouteSecurityHeaders('/ticker/AAPL', headers);

    const value = headers.get('cache-control') || '';
    assert.strictEqual(value, TICKER_CACHE_CONTROL);
    assert.ok(value.includes('no-store'), `expected no-store, got "${value}"`);
    assert.ok(value.includes('private'), `expected private, got "${value}"`);
    assert.ok(
      value.includes('must-revalidate'),
      `expected must-revalidate, got "${value}"`
    );
  });

  test('does not advertise a max-age that would allow reuse', () => {
    const headers = new Headers();
    applyRouteSecurityHeaders('/ticker/AAPL', headers);

    const value = headers.get('cache-control') || '';
    assert.ok(value.includes('max-age=0'));
    assert.strictEqual(
      value.match(/s-maxage=(\d+)/),
      null,
      's-maxage must not be set: it would let a shared CDN serve one user\'s page to another'
    );
  });

  test('keeps static PWA assets configured cleanly in public/_headers', () => {
    const content = fs.readFileSync(path.join(process.cwd(), 'public', '_headers'), 'utf8');
    const sections = parseHeadersFile(content);

    const manifest = sections.get('/manifest.json');
    assert.ok(manifest, 'manifest.json header rule must remain in public/_headers');
    assert.ok((manifest['cache-control'] || '').includes('public'));

    const sw = sections.get('/sw.js');
    assert.ok(sw, 'sw.js header rule must remain in public/_headers');
    assert.ok((sw['cache-control'] || '').includes('no-store'));
    assert.strictEqual(sw['service-worker-allowed'], '/');
  });
});
