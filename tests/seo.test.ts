import { test, describe } from 'node:test';
import assert from 'node:assert';
import { getRobotsConfig, renderRobotsTxt } from '../src/lib/seo';
import { getSiteUrl } from '../src/lib/site';
import { getCanonicalRedirectUrl } from '../src/lib/canonicalRequest';
import { applyRouteSecurityHeaders } from '../src/lib/securityHeaders';

describe('Canonical origin redirect', () => {
  test('upgrades an http request on the www host', () => {
    assert.equal(
      getCanonicalRedirectUrl('http://www.tickertracker.net/ticker/NVDA?range=1mo'),
      'https://www.tickertracker.net/ticker/NVDA?range=1mo'
    );
  });

  test('moves the apex host onto the www host', () => {
    assert.equal(
      getCanonicalRedirectUrl('https://tickertracker.net/privacy'),
      'https://www.tickertracker.net/privacy'
    );
  });

  test('leaves the canonical URL untouched', () => {
    assert.equal(getCanonicalRedirectUrl('https://www.tickertracker.net/'), null);
  });

  test('ignores local and preview hosts', () => {
    assert.equal(getCanonicalRedirectUrl('http://localhost:3000/ticker/NVDA'), null);
    assert.equal(
      getCanonicalRedirectUrl('https://tickers-tracker.example.workers.dev/'),
      null
    );
  });
});

describe('robots.txt', () => {
  test('allows the public pages and blocks the API', () => {
    const config = getRobotsConfig();
    assert.deepEqual(config.rules.allow, ['/', '/ticker/', '/privacy', '/terms']);
    assert.deepEqual(config.rules.disallow, ['/api/']);

    const rendered = renderRobotsTxt();
    assert.ok(rendered.includes('Allow: /ticker/'));
    assert.ok(rendered.includes('Disallow: /api/'));
  });

  test('references the sitemap on the canonical origin', () => {
    assert.equal(getRobotsConfig().sitemap, `${getSiteUrl()}/sitemap.xml`);
  });
});

describe('Machine-only routes', () => {
  test('API responses carry an explicit noindex directive', () => {
    const headers = new Headers();
    applyRouteSecurityHeaders('/api/rates', headers);

    const noindex = headers.get('x-robots-tag') || '';
    assert.ok(noindex, 'API routes must send X-Robots-Tag');
    assert.ok(noindex.includes('noindex'));
    assert.ok(noindex.includes('nofollow'));
  });
});
