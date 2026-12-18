import type { APIRoute } from 'astro';
import { renderSitemapXml } from '@/lib/seo';

export const GET: APIRoute = () => {
  return new Response(renderSitemapXml(), {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  });
};
