import { getEnvVar } from './env';
import { getSiteUrl } from './site';

/**
 * Server-side origin helper that checks Cloudflare Worker runtime bindings
 * (`NEXT_PUBLIC_APP_URL` / `APP_URL`) before falling back to `getSiteUrl()`.
 */
export function getServerSiteUrl(): string {
  const fromRuntime = getEnvVar('NEXT_PUBLIC_APP_URL') || getEnvVar('APP_URL');
  return fromRuntime ? fromRuntime.replace(/\/+$/, '') : getSiteUrl();
}

export interface RobotsConfig {
  rules: {
    userAgent: string;
    allow: string[];
    disallow: string[];
  };
  sitemap: string;
}

export function getRobotsConfig(baseUrl: string = getServerSiteUrl()): RobotsConfig {
  return {
    rules: {
      userAgent: '*',
      allow: ['/', '/ticker/', '/privacy', '/terms'],
      // API routes are machine-only. Blocking them keeps OAuth redirects and
      // personalized JSON out of the crawl.
      disallow: ['/api/'],
    },
    sitemap: `${baseUrl}/sitemap.xml`,
  };
}

export function renderRobotsTxt(baseUrl: string = getServerSiteUrl()): string {
  const config = getRobotsConfig(baseUrl);
  const lines = [
    `User-Agent: ${config.rules.userAgent}`,
    ...config.rules.allow.map((path) => `Allow: ${path}`),
    ...config.rules.disallow.map((path) => `Disallow: ${path}`),
    '',
    `Sitemap: ${config.sitemap}`,
    '',
  ];
  return lines.join('\n');
}

export function renderSitemapXml(baseUrl: string = getServerSiteUrl()): string {
  const lastmod = new Date().toISOString();
  const entries = [
    { loc: baseUrl, changefreq: 'daily', priority: '1.0' },
    { loc: `${baseUrl}/privacy`, changefreq: 'monthly', priority: '0.6' },
    { loc: `${baseUrl}/terms`, changefreq: 'monthly', priority: '0.6' },
  ];

  const urls = entries
    .map(
      (entry) => `  <url>
    <loc>${entry.loc}</loc>
    <lastmod>${lastmod}</lastmod>
    <changefreq>${entry.changefreq}</changefreq>
    <priority>${entry.priority}</priority>
  </url>`
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;
}
