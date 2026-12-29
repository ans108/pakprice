import { NextResponse } from 'next/server';
import {
  fetchSitemapChunkIds,
  getSiteUrl,
  renderSitemapIndexXml,
  SitemapUnavailableError,
} from '@/lib/sitemapData';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const siteUrl = getSiteUrl();
    const chunkIds = await fetchSitemapChunkIds();

    if (chunkIds.length === 0) {
      throw new SitemapUnavailableError('Sitemap index resolved to 0 shards');
    }

    const xml = renderSitemapIndexXml(siteUrl, chunkIds);
    return new NextResponse(xml, {
      status: 200,
      headers: {
        'Content-Type': 'application/xml; charset=utf-8',
        'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400',
      },
    });
  } catch (err) {
    console.error('[sitemap.xml] Failed to build sitemap index:', err);
    return new NextResponse('Sitemap temporarily unavailable', {
      status: 503,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'Retry-After': '60',
      },
    });
  }
}
